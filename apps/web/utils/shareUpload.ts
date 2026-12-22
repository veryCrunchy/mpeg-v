/**
 * Sends a large file from the browser in pieces, one after another. A piece
 * that fails is sent again; nothing else is. Used by the upload page for
 * /share and /request, and by anything else that needs to hand a file over.
 */
import { leftText } from "./estimate";
import {
  shareSize,
  shareText,
  type UploadOffer,
  type UploadResult,
} from "./core/share";

/** A refusal, with the code the server gave so a page can tell them apart. */
export class ShareFailure extends Error {
  constructor(message: string, readonly code = "", readonly status = 0) {
    super(message);
  }
}
const lost = () =>
  new ShareFailure("The connection was lost. Check it and try again.");
const cancelled = () => new ShareFailure("Upload cancelled.", "cancelled");

/** How requests leave the browser. Tests put their own in its place. */
export interface ShareTransport {
  json<T = any>(
    path: string,
    method?: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T>;
  /** Sends one piece. `sent` hears how many of its bytes have left so far. */
  piece(
    path: string,
    body: Blob,
    sent: (bytes: number) => void,
    signal: AbortSignal,
  ): Promise<void>;
}
/** An upload link from /share, or a request someone made. */
export type UploadTarget = { t: string } | { r: string };

/** Why this file cannot be sent, checked before a byte leaves the device. */
export function fileProblem(
  file: { size: number },
  offer: Pick<UploadOffer, "maxFileBytes">,
): string | undefined {
  if (file.size < 1) return shareText.empty;
  if (file.size > offer.maxFileBytes) {
    return shareText.tooLarge(offer.maxFileBytes);
  }
}

/** The speed over the last few seconds, and the time left at that speed. */
export class Meter {
  private marks: [time: number, sent: number][] = [];
  constructor(private size: number, private windowMs = 8000) {}
  add(sent: number, now: number) {
    // A piece sent again moves the count back; older marks no longer say anything.
    if (sent < (this.marks.at(-1)?.[1] ?? 0)) this.marks = [];
    this.marks.push([now, sent]);
    while (
      this.marks.length > 2 && now - this.marks[0]![0] > this.windowMs
    ) this.marks.shift();
  }
  /** Bytes a second, once there is a second of sending to go by. */
  get speed(): number | undefined {
    const first = this.marks[0], last = this.marks.at(-1);
    if (!first || !last || last[0] - first[0] < 1000) return;
    return (last[1] - first[1]) * 1000 / (last[0] - first[0]);
  }
  get secondsLeft(): number | undefined {
    const speed = this.speed, sent = this.marks.at(-1)?.[1] ?? 0;
    if (!speed || speed <= 0) return;
    return Math.max(0, (this.size - sent) / speed);
  }
}

export interface UploadProgress {
  sent: number;
  size: number;
  speed?: number;
  secondsLeft?: number;
  /** A piece failed and is being sent again. */
  retrying: boolean;
}
/** "312 MiB of 1.4 GiB", "12.3 MiB/s", "About 2 minutes left". */
export function progressParts(state: UploadProgress): string[] {
  return [
    `${shareSize(state.sent)} of ${shareSize(state.size)}`,
    ...(state.retrying
      ? ["Connection lost. Trying again…"]
      : [
        ...(state.speed ? [`${shareSize(state.speed)}/s`] : []),
        ...(state.secondsLeft !== undefined
          ? [leftText(state.secondsLeft)]
          : []),
      ]),
  ];
}

/** Worth sending the same thing again: the network, a busy server, never a refusal. */
export function retryable(cause: unknown): boolean {
  if (!(cause instanceof ShareFailure)) return true;
  if (cause.code === "cancelled") return false;
  return cause.status === 0 || cause.status >= 500 || cause.status === 408 ||
    cause.code === "retry" || cause.code === "busy" ||
    cause.code === "slow_down";
}

export interface UploadOptions {
  signal?: AbortSignal;
  progress?: (state: UploadProgress) => void;
  /** How often one piece is tried before the upload gives up. */
  attempts?: number;
  wait?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}
const pause = (milliseconds: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(cancelled());
    }, { once: true });
  });

/**
 * Uploads one file: asks to start, sends the pieces in order and finishes.
 * The server refuses a file that is too large, or an account that has used
 * its allowance, when asked to start, so before anything is sent. When the
 * upload fails or is cancelled, what had arrived is deleted.
 */
export async function uploadFile(
  file: Pick<File, "name" | "size" | "slice">,
  target: UploadTarget,
  transport: ShareTransport,
  options: UploadOptions = {},
): Promise<UploadResult> {
  const signal = options.signal ?? new AbortController().signal;
  const attempts = options.attempts ?? 6, wait = options.wait ?? pause;
  const now = options.now ?? (() => performance.now());
  const started = await transport.json<{
    upload: string;
    chunkBytes: number;
    chunks: number;
  }>(
    "/api/share/upload",
    "POST",
    { ...target, name: file.name, size: file.size },
    signal,
  );
  const meter = new Meter(file.size);
  const report = (sent: number, retrying = false) => {
    meter.add(sent, now());
    options.progress?.({
      sent,
      size: file.size,
      speed: meter.speed,
      secondsLeft: meter.secondsLeft,
      retrying,
    });
  };
  /** Tries one step until it works, the server refuses it or patience runs out. */
  const persist = async <T>(step: () => Promise<T>, failed: () => void) => {
    for (let attempt = 1;; attempt++) {
      try {
        return await step();
      } catch (cause) {
        if (signal.aborted) throw cancelled();
        if (!retryable(cause) || attempt >= attempts) throw cause;
        failed();
        await wait(Math.min(30_000, 1000 * 2 ** (attempt - 1)), signal);
      }
    }
  };
  try {
    report(0);
    for (let index = 0; index < started.chunks; index++) {
      const start = index * started.chunkBytes;
      const piece = file.slice(
        start,
        Math.min(file.size, start + started.chunkBytes),
      );
      await persist(
        () =>
          transport.piece(
            `/api/share/upload/chunk?u=${started.upload}&i=${index}`,
            piece,
            (bytes) => report(start + Math.min(bytes, piece.size)),
            signal,
          ),
        () => report(start, true),
      );
      report(start + piece.size);
    }
    // Finishing twice is harmless: the second answer is the same as the first.
    return await persist(
      () =>
        transport.json<UploadResult>(
          "/api/share/upload/finish",
          "POST",
          { u: started.upload },
          signal,
        ),
      () => report(file.size, true),
    );
  } catch (cause) {
    // Not waited for by the caller's signal: this must go out after a cancel.
    await transport.json(`/api/share/upload?u=${started.upload}`, "DELETE")
      .catch(() => {});
    throw signal.aborted ? cancelled() : cause;
  }
}

/** The signed-in account, as much of it as requests need. */
export interface ShareAccount {
  /** The Authorization header to send, or nothing when signed out. */
  authorization(): string;
  /** Fetches a new token after one was refused. False when signed out. */
  renew(): Promise<boolean>;
}
function failure(status: number, body: any): ShareFailure {
  return new ShareFailure(
    typeof body?.statusMessage === "string" && body.statusMessage
      ? body.statusMessage
      : "This did not work. Try again shortly.",
    typeof body?.data?.code === "string"
      ? body.data.code
      : status === 401
      ? "sign_in"
      : "",
    status,
  );
}
/** Requests from a page: signed in when a token is held, renewed once when refused. */
export function browserTransport(account: ShareAccount): ShareTransport {
  /** Runs a request, and once more with a new token when the first was refused. */
  async function signed<T extends { status: number }>(
    send: (authorization: string) => Promise<T>,
  ): Promise<T> {
    const used = account.authorization();
    const answer = await send(used);
    if (answer.status !== 401 || !used) return answer;
    const current = account.authorization();
    return current && current !== used || await account.renew()
      ? send(account.authorization())
      : answer;
  }
  return {
    async json(path, method = "GET", body, signal) {
      let response: Response;
      try {
        response = await signed((authorization) =>
          fetch(path, {
            method,
            headers: {
              ...(authorization ? { Authorization: authorization } : {}),
              ...(body === undefined
                ? {}
                : { "Content-Type": "application/json" }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.any([
              AbortSignal.timeout(30_000),
              ...(signal ? [signal] : []),
            ]),
          })
        );
      } catch {
        throw signal?.aborted ? cancelled() : lost();
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw failure(response.status, data);
      return data;
    },
    async piece(path, body, sent, signal) {
      const send = (authorization: string) =>
        new Promise<{ status: number; text: string }>((resolve, reject) => {
          if (signal.aborted) return reject(cancelled());
          const request = new XMLHttpRequest();
          // A connection that carries nothing for a minute is taken as lost.
          let quiet: ReturnType<typeof setTimeout>;
          const listen = () => {
            clearTimeout(quiet);
            quiet = setTimeout(() => {
              stalled = true;
              request.abort();
            }, 60_000);
          };
          let stalled = false;
          const stop = () => request.abort();
          const settle = () => {
            clearTimeout(quiet);
            signal.removeEventListener("abort", stop);
          };
          request.open("PUT", path);
          if (authorization) {
            request.setRequestHeader("Authorization", authorization);
          }
          request.setRequestHeader("Content-Type", "application/octet-stream");
          request.upload.onprogress = (event) => {
            listen();
            sent(event.loaded);
          };
          request.onload = () => {
            settle();
            resolve({ status: request.status, text: request.responseText });
          };
          request.onerror = () => {
            settle();
            reject(lost());
          };
          request.onabort = () => {
            settle();
            reject(stalled ? lost() : cancelled());
          };
          signal.addEventListener("abort", stop, { once: true });
          listen();
          request.send(body);
        });
      const answer = await signed(send);
      if (answer.status >= 200 && answer.status < 300) return;
      let data: unknown;
      try {
        data = JSON.parse(answer.text);
      } catch { /* Not this site's answer: a proxy's error page. */ }
      throw failure(answer.status, data);
    },
  };
}

/**
 * The parts of the Activity's workspace that requests go through. It holds
 * the sign-in itself and never hands the token out.
 */
export interface WorkspaceRequests {
  api(path: string, method?: string, body?: unknown): Promise<unknown>;
  request(path: string, timeout?: number): Promise<Response>;
  upload(path: string, body: Blob, signal?: AbortSignal): Promise<Response>;
}
/**
 * Requests from a page inside the Discord Activity. They are signed in by the
 * Activity, with no cookie and no redirect: a frame inside Discord can rely
 * on neither.
 */
export function workspaceTransport(
  workspace: WorkspaceRequests,
): ShareTransport {
  /** Runs one request and turns whatever goes wrong into a refusal with words. */
  async function answered(
    send: () => Promise<Response>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await send();
    } catch (cause) {
      if (signal?.aborted) throw cancelled();
      // The workspace says so itself when the Activity is not connected.
      throw cause instanceof Error && /^Connect to Discord/.test(cause.message)
        ? new ShareFailure(cause.message, "sign_in", 401)
        : lost();
    }
    const data = await response.json().catch(() => undefined);
    if (!response.ok) throw failure(response.status, data);
    return data;
  }
  return {
    async json(path, method = "GET", body, signal) {
      // Whole answers come back for these two, so a refusal keeps its code.
      if (method === "GET") {
        return await answered(() => workspace.request(path, 30_000)) as never;
      }
      if (method === "POST") {
        return await answered(
          () =>
            workspace.upload(
              path,
              new Blob([JSON.stringify(body ?? {})]),
              signal,
            ),
          signal,
        ) as never;
      }
      try {
        return await workspace.api(path, method, body) as never;
      } catch (cause) {
        throw new ShareFailure(
          cause instanceof Error && cause.message
            ? cause.message
            : "This did not work. Try again shortly.",
        );
      }
    },
    async piece(path, body, sent, signal) {
      await answered(() => workspace.upload(path, body, signal), signal);
      sent(body.size);
    },
  };
}

/**
 * Where the browser downloads a file from. A file only its requester may
 * have needs a short-lived pass first: a download the browser starts itself
 * cannot carry the sign-in.
 */
export async function downloadAddress(
  file: { id: string; restricted: boolean },
  transport: ShareTransport,
): Promise<string> {
  const address = `/api/share/file/${file.id}/download`;
  if (!file.restricted) return address;
  const { grant } = await transport.json<{ grant: string }>(
    `/api/share/file/${file.id}/grant`,
    "POST",
    {},
  );
  return `${address}?g=${grant}`;
}
