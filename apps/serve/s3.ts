/**
 * The few calls to S3-compatible object storage that shared files need,
 * signed with AWS Signature Version 4. Written here instead of taken from an
 * SDK: it is some two hundred lines against a dependency of several
 * megabytes, and nothing but `fetch` and Web Crypto is used.
 *
 * Buckets are addressed by path (`https://host/bucket/key`), which is what
 * self-hosted storage expects.
 */
export interface S3Config {
  /** Where the storage answers, such as https://s3.example.com */
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
}

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
export async function sha256(data: Uint8Array | string): Promise<string> {
  return hex(
    await crypto.subtle.digest(
      "SHA-256",
      (typeof data === "string" ? encoder.encode(data) : data) as BufferSource,
    ),
  );
}
async function hmac(
  key: ArrayBuffer | Uint8Array,
  text: string,
): Promise<ArrayBuffer> {
  const imported = await crypto.subtle.importKey(
    "raw",
    key as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", imported, encoder.encode(text));
}
/** Percent-encodes the way the signature wants: everything but letters, digits and -._~ */
const encode = (text: string) =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
/** The SHA-256 of nothing, for requests without a body. */
export const EMPTY_HASH =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export interface SignInput {
  method: string;
  /** The whole address. Its path must already be percent-encoded. */
  url: URL;
  /** Headers to send. All of them are signed. */
  headers?: Record<string, string>;
  /** SHA-256 of the body in hex. */
  payloadHash?: string;
  now?: Date;
}
/**
 * The headers a request must carry to be accepted: the ones given, the
 * time, the body's hash and the Authorization that signs them all.
 */
export async function signedHeaders(
  config: Pick<S3Config, "region" | "accessKey" | "secretKey">,
  input: SignInput,
): Promise<Record<string, string>> {
  const stamp = (input.now ?? new Date()).toISOString().replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const day = stamp.slice(0, 8);
  const payloadHash = input.payloadHash ?? EMPTY_HASH;
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    headers[name.toLowerCase()] = value.trim().replace(/\s+/g, " ");
  }
  headers.host = input.url.host;
  headers["x-amz-content-sha256"] = payloadHash;
  headers["x-amz-date"] = stamp;
  const names = Object.keys(headers).sort();
  const query = [...input.url.searchParams.entries()]
    .map(([name, value]) => [encode(name), encode(value)] as const)
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)
    .map(([name, value]) => `${name}=${value}`).join("&");
  const canonical = [
    input.method,
    input.url.pathname,
    query,
    ...names.map((name) => `${name}:${headers[name]}`),
    "",
    names.join(";"),
    payloadHash,
  ].join("\n");
  const scope = `${day}/${config.region}/s3/aws4_request`;
  const toSign = [
    "AWS4-HMAC-SHA256",
    stamp,
    scope,
    await sha256(canonical),
  ].join("\n");
  let key = await hmac(encoder.encode(`AWS4${config.secretKey}`), day);
  for (const part of [config.region, "s3", "aws4_request"]) {
    key = await hmac(key, part);
  }
  const { host: _host, ...sent } = headers;
  return {
    ...sent,
    Authorization:
      `AWS4-HMAC-SHA256 Credential=${config.accessKey}/${scope}, SignedHeaders=${
        names.join(";")
      }, Signature=${hex(await hmac(key, toSign))}`,
  };
}

/** A refusal or failure from the storage. `status` 0 means it could not be reached. */
export class S3Error extends Error {
  constructor(readonly status: number, readonly code: string, what: string) {
    super(
      status
        ? `Object storage answered ${status}${code ? ` ${code}` : ""} to ${what}.`
        : `Object storage could not be reached for ${what}.`,
    );
  }
}
const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const unescape = (text: string) =>
  text.replace(
    /&(#x[\da-f]+|#\d+|[a-z]+);/gi,
    (whole, name: string) =>
      name[0] === "#"
        ? String.fromCodePoint(
          name[1]!.toLowerCase() === "x"
            ? parseInt(name.slice(2), 16)
            : Number(name.slice(1)),
        )
        : entities[name.toLowerCase()] ?? whole,
  );
const escape = (text: string) =>
  text.replace(/[&<>"']/g, (char) =>
    `&${
      Object.entries(entities).find(([, value]) => value === char)![0]
    };`);
/** The text of every `<name>` element. The answers read here are flat lists, so this is enough. */
function elements(xml: string, name: string): string[] {
  return [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g"))]
    .map((found) => unescape(found[1]!));
}
const element = (xml: string, name: string) => elements(xml, name)[0];

export interface S3Object {
  key: string;
  size: number;
}
export interface S3Upload {
  key: string;
  uploadId: string;
}
interface Call {
  method: string;
  key?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: Uint8Array | string;
  /** What the call is, in words, for error messages. */
  what: string;
  /** Statuses that are an answer and not a failure. */
  accept?: number[];
  /** How often it is tried when the storage fails or cannot be reached. */
  tries?: number;
  /** How long the answer's headers may take. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** One bucket of an S3-compatible storage. */
export class S3 {
  private base: string;
  constructor(
    readonly config: S3Config,
    private fetcher: typeof fetch = fetch,
    private now: () => Date = () => new Date(),
    private wait: (milliseconds: number) => Promise<void> = (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)),
  ) {
    this.base = config.endpoint.replace(/\/+$/, "");
  }
  private url(key?: string, query: Record<string, string> = {}) {
    const path = [this.config.bucket, ...(key ? key.split("/") : [])]
      .map(encode).join("/");
    const url = new URL(`${this.base}/${path}`);
    for (const [name, value] of Object.entries(query)) {
      url.searchParams.set(name, value);
    }
    return url;
  }
  private async call(call: Call): Promise<Response> {
    const url = this.url(call.key, call.query);
    const body = typeof call.body === "string"
      ? encoder.encode(call.body)
      : call.body;
    const payloadHash = body ? await sha256(body) : EMPTY_HASH;
    const tries = call.tries ?? 3;
    for (let attempt = 1;; attempt++) {
      // Signed afresh each time: a signature is only good for a few minutes.
      const headers = await signedHeaders(this.config, {
        method: call.method,
        url,
        headers: call.headers,
        payloadHash,
        now: this.now(),
      });
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), call.timeoutMs ?? 30_000);
      let response: Response | undefined;
      try {
        response = await this.fetcher(url, {
          method: call.method,
          headers,
          body: body as BodyInit | undefined,
          signal: call.signal
            ? AbortSignal.any([stop.signal, call.signal])
            : stop.signal,
        });
      } catch {
        // Tried again below.
      } finally {
        clearTimeout(timer);
      }
      if (response && (response.ok || call.accept?.includes(response.status))) {
        return response;
      }
      const status = response?.status ?? 0;
      let code = "";
      if (response) {
        try {
          code = element((await response.text()).slice(0, 4096), "Code") ?? "";
        } catch { /* The status says enough. */ }
      }
      // A refusal is an answer. Only failures of the storage itself are worth another try.
      const failed = status === 0 || status >= 500 || status === 429;
      if (!failed || attempt >= tries || call.signal?.aborted) {
        throw new S3Error(status, code, call.what);
      }
      await this.wait(300 * 2 ** (attempt - 1));
    }
  }

  /** Stores a small object whole. */
  async put(key: string, body: Uint8Array | string, type?: string) {
    const response = await this.call({
      method: "PUT",
      key,
      body,
      headers: type ? { "content-type": type } : {},
      what: "a save",
    });
    await response.body?.cancel();
  }
  /** A small object's text, or nothing when it is not there. */
  async text(key: string, limit = 4 * 1024 * 1024): Promise<string | undefined> {
    const response = await this.call({
      method: "GET",
      key,
      accept: [404],
      what: "a read",
    });
    if (response.status === 404) {
      await response.body?.cancel();
      return;
    }
    const text = await response.text();
    if (text.length > limit) throw new S3Error(200, "TooLarge", "a read");
    return text;
  }
  /** An object's size, or nothing when it is not there. */
  async size(key: string): Promise<number | undefined> {
    const response = await this.call({
      method: "HEAD",
      key,
      accept: [404],
      what: "a look",
    });
    await response.body?.cancel();
    if (response.status === 404) return;
    const size = Number(response.headers.get("content-length"));
    return Number.isSafeInteger(size) ? size : undefined;
  }
  /** Bytes `start` to `end`, both counted, as they arrive. */
  async range(
    key: string,
    start: number,
    end: number,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>> {
    const response = await this.call({
      method: "GET",
      key,
      headers: { range: `bytes=${start}-${end}` },
      what: "a download",
      signal,
    });
    // A storage that ignores the range would hand over the wrong bytes.
    if (response.status !== 206 && !(response.status === 200 && start === 0)) {
      await response.body?.cancel();
      throw new S3Error(response.status, "NoRange", "a download");
    }
    if (!response.body) throw new S3Error(response.status, "Empty", "a download");
    return response.body;
  }
  /** Deletes an object. One that is not there counts as deleted. */
  async remove(key: string) {
    const response = await this.call({
      method: "DELETE",
      key,
      accept: [404],
      what: "a delete",
    });
    await response.body?.cancel();
  }
  /** Every object under a prefix. */
  async list(prefix: string): Promise<S3Object[]> {
    const found: S3Object[] = [];
    let token: string | undefined;
    do {
      const response = await this.call({
        method: "GET",
        query: {
          "list-type": "2",
          prefix,
          ...(token ? { "continuation-token": token } : {}),
        },
        what: "a listing",
      });
      const xml = await response.text();
      for (const entry of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = element(entry[1]!, "Key");
        if (key) found.push({ key, size: Number(element(entry[1]!, "Size")) });
      }
      token = element(xml, "IsTruncated") === "true"
        ? element(xml, "NextContinuationToken")
        : undefined;
    } while (token);
    return found;
  }

  /** Starts an upload in parts and returns its id. */
  async startUpload(key: string): Promise<string> {
    const response = await this.call({
      method: "POST",
      key,
      query: { uploads: "" },
      what: "starting an upload",
    });
    const id = element(await response.text(), "UploadId");
    if (!id) throw new S3Error(response.status, "NoUploadId", "starting an upload");
    return id;
  }
  /** Stores one part, numbered from 1, and returns the tag that names it when finishing. */
  async uploadPart(
    key: string,
    uploadId: string,
    number: number,
    body: Uint8Array,
  ): Promise<string> {
    const response = await this.call({
      method: "PUT",
      key,
      query: { partNumber: String(number), uploadId },
      body,
      what: "a part of an upload",
      // A part is megabytes, and a slow storage is still a working one.
      timeoutMs: 5 * 60_000,
    });
    await response.body?.cancel();
    const tag = response.headers.get("etag");
    if (!tag) throw new S3Error(response.status, "NoETag", "a part of an upload");
    return tag;
  }
  /**
   * Puts the parts together into the object. The storage can answer 200 and
   * still report an error in the body, so the body is read.
   */
  async finishUpload(key: string, uploadId: string, tags: string[]) {
    const body = `<CompleteMultipartUpload>${
      tags.map((tag, index) =>
        `<Part><PartNumber>${index + 1}</PartNumber><ETag>${
          escape(tag)
        }</ETag></Part>`
      ).join("")
    }</CompleteMultipartUpload>`;
    const response = await this.call({
      method: "POST",
      key,
      query: { uploadId },
      body,
      headers: { "content-type": "application/xml" },
      what: "finishing an upload",
      timeoutMs: 5 * 60_000,
      // Not repeated blindly: a second try after a success would be refused.
      tries: 1,
    });
    const xml = await response.text();
    const code = /<Error>/.test(xml) ? element(xml, "Code") ?? "Error" : "";
    if (code) throw new S3Error(response.status, code, "finishing an upload");
  }
  /** Gives an upload up and frees its parts. One that is not there counts as gone. */
  async abortUpload(key: string, uploadId: string) {
    const response = await this.call({
      method: "DELETE",
      key,
      query: { uploadId },
      accept: [404],
      what: "giving up an upload",
    });
    await response.body?.cancel();
  }
  /** Uploads that were started under a prefix and neither finished nor given up. */
  async uploads(prefix: string): Promise<S3Upload[]> {
    const found: S3Upload[] = [];
    let marker: { key: string; id: string } | undefined;
    do {
      const response = await this.call({
        method: "GET",
        query: {
          uploads: "",
          prefix,
          ...(marker
            ? { "key-marker": marker.key, "upload-id-marker": marker.id }
            : {}),
        },
        what: "a listing of uploads",
      });
      const xml = await response.text();
      for (const entry of xml.matchAll(/<Upload>([\s\S]*?)<\/Upload>/g)) {
        const key = element(entry[1]!, "Key");
        const uploadId = element(entry[1]!, "UploadId");
        if (key && uploadId) found.push({ key, uploadId });
      }
      const next = element(xml, "NextKeyMarker");
      marker = element(xml, "IsTruncated") === "true" && next
        ? { key: next, id: element(xml, "NextUploadIdMarker") ?? "" }
        : undefined;
    } while (marker);
    return found;
  }
}

/**
 * The bucket named by the SHARE_S3_ variables, or nothing when none of them
 * is set. Some but not all set is a mistake and stops the worker, so a
 * half-filled setup never quietly keeps files somewhere else.
 */
export function s3Config(
  env: (name: string) => string | undefined,
): S3Config | undefined {
  const read = (name: string) => env(name)?.trim() || undefined;
  const values = {
    endpoint: read("SHARE_S3_ENDPOINT"),
    bucket: read("SHARE_S3_BUCKET"),
    accessKey: read("SHARE_S3_ACCESS_KEY"),
    secretKey: read("SHARE_S3_SECRET_KEY"),
  };
  const names: Record<keyof typeof values, string> = {
    endpoint: "SHARE_S3_ENDPOINT",
    bucket: "SHARE_S3_BUCKET",
    accessKey: "SHARE_S3_ACCESS_KEY",
    secretKey: "SHARE_S3_SECRET_KEY",
  };
  const missing = (Object.keys(values) as (keyof typeof values)[])
    .filter((key) => !values[key]);
  if (missing.length === 4 && !read("SHARE_S3_REGION")) return;
  if (missing.length) {
    throw new Error(
      `Object storage for shared files is only partly set up: ${
        missing.map((key) => names[key]).join(", ")
      } ${missing.length === 1 ? "is" : "are"} missing.`,
    );
  }
  let url: URL | undefined;
  try {
    url = new URL(values.endpoint!);
  } catch { /* Refused below. */ }
  if (!url || !/^https?:$/.test(url.protocol) || url.search || url.hash) {
    throw new Error(
      "SHARE_S3_ENDPOINT must be an address such as https://s3.example.com.",
    );
  }
  if (!/^[a-z\d][a-z\d.-]{1,61}[a-z\d]$/.test(values.bucket!)) {
    throw new Error("SHARE_S3_BUCKET must be the name of a bucket.");
  }
  return {
    endpoint: values.endpoint!,
    region: read("SHARE_S3_REGION") ?? "us-east-1",
    bucket: values.bucket!,
    accessKey: values.accessKey!,
    secretKey: values.secretKey!,
  };
}
