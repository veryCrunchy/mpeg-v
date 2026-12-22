import { convertImage, outputName, type ImageFormat } from "./image";
import {
  checkFiles,
  deviceLimits,
  deviceMessage,
  uniqueNames,
  type LimitKind,
  type LocalResult,
  type PdfMode,
  type ArchiveMode,
  type TextMode,
  type ToolId,
} from "./tools";
import type { DocumentJob, DocumentFile } from "./documents";
import type { MediaOptions } from "./mediaPlan";
import type { ImageEdit } from "./imageEdit";
export interface LocalOptions {
  tool: ToolId;
  imageFormat: ImageFormat;
  imageEdge: number;
  imageQuality: number;
  pdfMode: PdfMode;
  pages: string;
  media: MediaOptions;
  /** Crops, turns, adjustments and drawings, one entry per image in file order. */
  imageEdits?: (ImageEdit | undefined)[];
  archiveMode: ArchiveMode;
  pdfFormat: "image/png" | "image/jpeg";
  pdfDpi: number;
  pdfRotation: number;
  textMode: TextMode;
  spreadsheetSafe: boolean;
  hashAlgorithm: "SHA-256" | "SHA-384" | "SHA-512";
  expectedHash: string;
}

/** Where a running job stands, as the page shows it. */
export interface JobUpdate {
  /**
   * "load" while the converter itself is fetched and started, "read" while the
   * file is opened, "work" for the job proper. Only "work" is timed as work.
   */
  step: "load" | "read" | "work";
  /** What is happening, in a few words. */
  message: string;
  /** How far the work is, from 0 to 1, where that can be known. */
  fraction?: number;
  /** The file being worked on, when there are several. */
  item?: string;
  /** A line of explanation under the progress bar. */
  note?: string;
}

const MIB = 1024 * 1024;

export function runDocumentWorker(
  job: DocumentJob,
  signal: AbortSignal,
  progress?: (done: number, total: number) => void,
): Promise<DocumentFile[]> {
  signal.throwIfAborted();
  const worker = new Worker(
    new URL("../workers/files.worker.ts", import.meta.url),
    { type: "module" },
  );
  // Nothing bounds how long a job may take, but one that manages less than a
  // megabyte a second after a minute's grace has stopped. Each sign of
  // progress starts the wait again.
  const bytes = job.files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
  const patience = 60_000 + (bytes / MIB) * 1000;
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const clean = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      worker.terminate();
    };
    const abort = () => {
      clean();
      reject(new DOMException("Cancelled", "AbortError"));
    };
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        clean();
        reject(new Error("This stopped responding. Try fewer or smaller files."));
      }, patience);
    };
    wait();
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = () => {
      clean();
      reject(
        new Error(
          "This could not be finished on this device. It may have run out of memory. Try fewer or smaller files.",
        ),
      );
    };
    worker.onmessage = ({ data }) => {
      if (data.progress) {
        wait();
        progress?.(data.progress.done, data.progress.total);
        return;
      }
      clean();
      if (data.error)
        reject(
          new Error(
            data.limit
              ? deviceMessage(
                  data.limit as LimitKind,
                  data.file,
                  job.kind === "text" ? "text" : "zip",
                  data.error,
                )
              : data.error,
          ),
        );
      else resolve(data.result);
    };
    worker.postMessage(
      job,
      job.files.map((file) => file.bytes.buffer as ArrayBuffer),
    );
  });
}

export async function convertLocalFiles(
  files: File[],
  options: LocalOptions,
  signal: AbortSignal,
  report: (update: JobUpdate) => void,
): Promise<LocalResult[]> {
  checkFiles(files, options.tool, options.pdfMode, options.archiveMode);
  signal.throwIfAborted();
  const several = files.length > 1;
  if (options.tool === "image") {
    const results: LocalResult[] = [];
    let total = 0;
    for (const [index, file] of files.entries()) {
      signal.throwIfAborted();
      report({
        step: "work",
        message: several
          ? `Converting image ${index + 1} of ${files.length}…`
          : "Converting on your device…",
        fraction: several ? index / files.length : undefined,
        item: several ? file.name : undefined,
      });
      const result = await convertImage(
        file,
        options.imageFormat,
        options.imageEdge,
        options.imageQuality,
        options.imageEdits?.[index],
      );
      total += result.blob.size;
      if (total > deviceLimits.totalBytes)
        throw new Error(
          "The results are too large to hold in this browser's memory. Choose smaller dimensions or fewer images.",
        );
      results.push({
        blob: result.blob,
        name: outputName(
          file.name,
          options.imageFormat === "image/jpeg"
            ? "jpg"
            : options.imageFormat.split("/")[1]!,
        ),
        detail: `${result.width} × ${result.height}`,
      });
    }
    const names = uniqueNames(results.map((result) => result.name));
    return results.map((result, index) => ({ ...result, name: names[index]! }));
  }
  if (["audio", "audio-format", "video"].includes(options.tool)) {
    report({ step: "load", message: "Loading the converter…" });
    const { convertMedia } = await import("./media");
    signal.throwIfAborted();
    return [await convertMedia(files[0]!, options.media, signal, report)];
  }
  if (
    options.tool === "pdf" &&
    (options.pdfMode === "render" || options.pdfMode === "text")
  ) {
    report({ step: "read", message: "Opening PDF on your device…" });
    const { readPdf } = await import("./pdfRead");
    signal.throwIfAborted();
    return readPdf(
      files[0]!,
      {
        mode: options.pdfMode,
        pages: options.pages,
        format: options.pdfFormat,
        dpi: options.pdfDpi,
      },
      signal,
      report,
    );
  }
  const message = "Processing on your device…";
  report({ step: "work", message });
  // Images are redrawn as PNG before they go into a PDF, which is half of that job.
  const redraw = options.tool === "pdf" && options.pdfMode === "images";
  const prepared: DocumentJob["files"] = [];
  let total = 0;
  for (const [index, file] of files.entries()) {
    signal.throwIfAborted();
    if (redraw && several)
      report({
        step: "work",
        message: `Preparing image ${index + 1} of ${files.length}…`,
        fraction: index / files.length / 2,
        item: file.name,
      });
    const blob = redraw
      ? (await convertImage(file, "image/png", 0, 100)).blob
      : file;
    total += blob.size;
    if (total > deviceLimits.totalBytes)
      throw new Error(
        "The prepared images are too large to hold in this browser's memory. Resize them first or choose fewer images.",
      );
    prepared.push({
      name: file.name,
      type: blob.type,
      bytes: new Uint8Array(await blob.arrayBuffer()),
    });
  }
  const result = await runDocumentWorker(
    {
      kind:
        options.tool === "zip"
          ? (
              {
                create: "zip",
                extract: "unzip",
                gzip: "gzip",
                gunzip: "gunzip",
              } as const
            )[options.archiveMode]
          : options.tool === "text"
            ? "text"
            : options.tool === "hash"
              ? "hash"
              : "pdf",
      mode: options.pdfMode,
      pages: options.pages,
      files: prepared,
      rotation: options.pdfRotation,
      textMode: options.textMode,
      spreadsheetSafe: options.spreadsheetSafe,
      hashAlgorithm: options.hashAlgorithm,
      expectedHash: options.expectedHash,
    },
    signal,
    // A job of one step has nothing to count.
    (done, steps) => {
      if (steps < 2) return;
      const part = done / steps;
      report({
        step: "work",
        message,
        fraction: redraw && several ? 0.5 + part / 2 : part,
      });
    },
  );
  const names = uniqueNames(result.map((file) => file.name));
  return result.map((file, index) => ({
    blob: new Blob([file.bytes as Uint8Array<ArrayBuffer>], { type: file.type }),
    name: names[index]!,
    detail: file.detail,
    preview: file.preview,
  }));
}

export async function zipResults(
  results: LocalResult[],
  signal: AbortSignal,
  progress?: (fraction: number) => void,
): Promise<LocalResult> {
  const files = [];
  for (const result of results) {
    signal.throwIfAborted();
    files.push({
      name: result.name,
      type: result.blob.type,
      bytes: new Uint8Array(await result.blob.arrayBuffer()),
    });
  }
  const [result] = await runDocumentWorker(
    { kind: "zip", mode: "merge", pages: "", files },
    signal,
    (done, steps) => {
      if (steps > 1) progress?.(done / steps);
    },
  );
  return {
    blob: new Blob([result!.bytes as Uint8Array<ArrayBuffer>], { type: result!.type }),
    name: "converted-files.zip",
    detail: result!.detail,
  };
}
