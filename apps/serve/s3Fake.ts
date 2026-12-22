/**
 * A bucket held in memory that answers the way S3 does, for tests. It checks
 * what a real one checks: the signature of every request, the hash of every
 * body, part numbers and tags when an upload is put together, and that every
 * part but the last is at least 5 MiB.
 */
import { type S3Config, sha256, signedHeaders } from "./s3.ts";

const MIN_PART = 5 * 1024 * 1024;
const xml = (body: string, status = 200) =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?>${body}`, {
    status,
    headers: { "content-type": "application/xml" },
  });
const refused = (status: number, code: string) =>
  xml(`<Error><Code>${code}</Code><Message>${code}</Message></Error>`, status);

export class FakeBucket {
  objects = new Map<string, Uint8Array>();
  uploads = new Map<
    string,
    { key: string; parts: Map<number, { tag: string; bytes: Uint8Array }> }
  >();
  /** Every request, as "METHOD key?query", oldest first. */
  calls: string[] = [];
  /** Answers in place of the bucket: a status to refuse with, or "down" for no answer at all. */
  fail?: (call: string) => number | "down" | undefined;
  /** Entries in one page of a listing. */
  pageSize = 1000;
  private count = 0;
  constructor(readonly config: S3Config) {}

  /** Stands in for `fetch`. */
  fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = init?.body
      ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer())
      : new Uint8Array();
    const [, bucket, ...rest] = url.pathname.split("/");
    const key = rest.map(decodeURIComponent).join("/");
    const query = url.searchParams;
    const call = `${method} ${key}${url.search}`;
    this.calls.push(call);
    const failure = this.fail?.(call);
    if (failure === "down") throw new TypeError("connection refused");
    if (failure) return refused(failure, "InternalError");
    if (!(await this.signed(method, url, headers, body))) {
      return refused(403, "SignatureDoesNotMatch");
    }
    if (bucket !== this.config.bucket) return refused(404, "NoSuchBucket");

    if (!key) {
      if (method !== "GET") return refused(405, "MethodNotAllowed");
      return query.has("uploads") ? this.listUploads(query) : this.list(query);
    }
    const uploadId = query.get("uploadId");
    if (method === "POST" && query.has("uploads")) {
      const id = `upload-${++this.count}`;
      this.uploads.set(id, { key, parts: new Map() });
      return xml(
        `<InitiateMultipartUploadResult><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
      );
    }
    if (uploadId !== null) {
      const upload = this.uploads.get(uploadId);
      if (!upload || upload.key !== key) return refused(404, "NoSuchUpload");
      if (method === "PUT") {
        const number = Number(query.get("partNumber"));
        if (!Number.isInteger(number) || number < 1 || number > 10_000) {
          return refused(400, "InvalidArgument");
        }
        const tag = `"${(await sha256(body)).slice(0, 32)}"`;
        upload.parts.set(number, { tag, bytes: body });
        return new Response(null, { status: 200, headers: { etag: tag } });
      }
      if (method === "DELETE") {
        this.uploads.delete(uploadId);
        return new Response(null, { status: 204 });
      }
      if (method === "POST") {
        const wanted = [
          ...new TextDecoder().decode(body).matchAll(
            /<Part><PartNumber>(\d+)<\/PartNumber><ETag>([^<]*)<\/ETag><\/Part>/g,
          ),
        ].map((found) => ({
          number: Number(found[1]),
          tag: found[2]!.replaceAll("&quot;", '"'),
        }));
        const pieces: Uint8Array[] = [];
        for (const [index, part] of wanted.entries()) {
          const stored = upload.parts.get(part.number);
          if (part.number !== index + 1) return refused(400, "InvalidPartOrder");
          if (!stored || stored.tag !== part.tag) return refused(400, "InvalidPart");
          if (index < wanted.length - 1 && stored.bytes.length < MIN_PART) {
            return refused(400, "EntityTooSmall");
          }
          pieces.push(stored.bytes);
        }
        if (!pieces.length) return refused(400, "MalformedXML");
        const whole = new Uint8Array(
          pieces.reduce((sum, piece) => sum + piece.length, 0),
        );
        let at = 0;
        for (const piece of pieces) {
          whole.set(piece, at);
          at += piece.length;
        }
        this.objects.set(key, whole);
        this.uploads.delete(uploadId);
        return xml(
          `<CompleteMultipartUploadResult><Key>${key}</Key></CompleteMultipartUploadResult>`,
        );
      }
      return refused(405, "MethodNotAllowed");
    }
    const stored = this.objects.get(key);
    if (method === "PUT") {
      this.objects.set(key, body);
      return new Response(null, { status: 200, headers: { etag: '"stored"' } });
    }
    if (method === "DELETE") {
      this.objects.delete(key);
      return new Response(null, { status: 204 });
    }
    if (!stored) {
      return method === "HEAD"
        ? new Response(null, { status: 404 })
        : refused(404, "NoSuchKey");
    }
    if (method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: { "content-length": String(stored.length) },
      });
    }
    if (method !== "GET") return refused(405, "MethodNotAllowed");
    const range = headers.get("range")?.match(/^bytes=(\d+)-(\d+)$/);
    if (!range) return new Response(stored.slice(), { status: 200 });
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), stored.length - 1);
    if (start > end) return refused(416, "InvalidRange");
    return new Response(stored.slice(start, end + 1), {
      status: 206,
      headers: {
        "content-range": `bytes ${start}-${end}/${stored.length}`,
      },
    });
  }) as typeof fetch;

  /** Works the signature out again from what arrived and compares. */
  private async signed(
    method: string,
    url: URL,
    headers: Headers,
    body: Uint8Array,
  ) {
    const given = headers.get("authorization") ?? "";
    const names = given.match(/SignedHeaders=([^,]+)/)?.[1]?.split(";") ?? [];
    const stamp = headers.get("x-amz-date")?.match(
      /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/,
    );
    if (!stamp || headers.get("x-amz-content-sha256") !== await sha256(body)) {
      return false;
    }
    const own = new Set(["host", "x-amz-content-sha256", "x-amz-date"]);
    const expected = await signedHeaders(this.config, {
      method,
      url,
      headers: Object.fromEntries(
        names.filter((name) => !own.has(name))
          .map((name) => [name, headers.get(name) ?? ""]),
      ),
      payloadHash: headers.get("x-amz-content-sha256")!,
      now: new Date(
        `${stamp[1]}-${stamp[2]}-${stamp[3]}T${stamp[4]}:${stamp[5]}:${stamp[6]}Z`,
      ),
    });
    return expected.Authorization === given;
  }
  private list(query: URLSearchParams) {
    const prefix = query.get("prefix") ?? "";
    const keys = [...this.objects.keys()].filter((key) => key.startsWith(prefix))
      .sort();
    const from = Number(query.get("continuation-token") ?? 0);
    const page = keys.slice(from, from + this.pageSize);
    const more = from + this.pageSize < keys.length;
    return xml(
      `<ListBucketResult><IsTruncated>${more}</IsTruncated>${
        more
          ? `<NextContinuationToken>${from + this.pageSize}</NextContinuationToken>`
          : ""
      }${
        page.map((key) =>
          `<Contents><Key>${key}</Key><Size>${
            this.objects.get(key)!.length
          }</Size></Contents>`
        ).join("")
      }</ListBucketResult>`,
    );
  }
  private listUploads(query: URLSearchParams) {
    const prefix = query.get("prefix") ?? "";
    const all = [...this.uploads.entries()]
      .filter(([, upload]) => upload.key.startsWith(prefix))
      .map(([id, upload]) => ({ id, key: upload.key }))
      .sort((a, b) => `${a.key} ${a.id}` < `${b.key} ${b.id}` ? -1 : 1);
    const marker = query.get("key-marker");
    const from = marker === null ? 0 : all.findIndex((entry) =>
      entry.key === marker && entry.id === query.get("upload-id-marker")
    ) + 1;
    const page = all.slice(from, from + this.pageSize);
    const more = from + this.pageSize < all.length;
    const last = page.at(-1);
    return xml(
      `<ListMultipartUploadsResult><IsTruncated>${more}</IsTruncated>${
        more && last
          ? `<NextKeyMarker>${last.key}</NextKeyMarker><NextUploadIdMarker>${last.id}</NextUploadIdMarker>`
          : ""
      }${
        page.map((entry) =>
          `<Upload><Key>${entry.key}</Key><UploadId>${entry.id}</UploadId></Upload>`
        ).join("")
      }</ListMultipartUploadsResult>`,
    );
  }
}
