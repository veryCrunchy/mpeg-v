import { pageSelection } from "./pdfPages.ts";
import { degrees, PDFDocument } from "pdf-lib";
import { zipSync } from "fflate";
import {
  type FileLimits,
  LimitError,
  type PdfMode,
  serviceLimits,
  type TextMode,
  uniqueNames,
} from "./tools.ts";
import { outputName } from "./filenames.ts";
import { extractZip, gzipFile } from "./archives.ts";
import { processText } from "./textTools.ts";
export interface DocumentFile {
  name: string;
  bytes: Uint8Array;
  type: string;
  detail?: string;
  preview?: string;
}
export interface DocumentJob {
  kind: "pdf" | "zip" | "unzip" | "gzip" | "gunzip" | "text" | "hash";
  mode: PdfMode;
  pages: string;
  files: DocumentFile[];
  rotation?: number;
  textMode?: TextMode;
  spreadsheetSafe?: boolean;
  hashAlgorithm?: "SHA-256" | "SHA-384" | "SHA-512";
  expectedHash?: string;
}
/** Hears how many steps of a job are done, out of how many. */
export type JobProgress = (done: number, total: number) => void;
const mib = (bytes: number) => Math.floor(bytes / 1024 / 1024);

export async function processDocuments(
  job: DocumentJob,
  limits: FileLimits = serviceLimits,
  progress?: JobProgress,
) {
  const bytes = job.files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
  if (
    !job.files.length ||
    job.files.length > limits.files ||
    bytes > limits.totalBytes
  ) {
    throw new LimitError(
      `Choose up to ${limits.files} files totaling no more than ${
        mib(limits.totalBytes)
      } MiB.`,
      bytes > limits.totalBytes ? "totalBytes" : "files",
    );
  }
  if (job.kind === "zip") {
    const entries = Object.create(null) as Record<string, Uint8Array>;
    const names = uniqueNames(job.files.map((file) => file.name));
    job.files.forEach((file, index) => {
      entries[names[index]!] = file.bytes;
    });
    return {
      bytes: zipSync(entries, { level: 6 }),
      type: "application/zip",
      detail: `${job.files.length} ${
        job.files.length === 1 ? "file" : "files"
      }`,
    };
  }
  if (!["merge", "images"].includes(job.mode) && job.files.length !== 1) {
    throw new Error("Choose one PDF to select pages.");
  }
  const output = await PDFDocument.create();
  for (const [position, file] of job.files.entries()) {
    if (job.mode === "images") {
      const image = file.type === "image/jpeg"
        ? await output.embedJpg(file.bytes)
        : await output.embedPng(file.bytes);
      // 96 pixels per inch, with sensible page sizes for larger images.
      const scale = Math.min(0.75, 1440 / Math.max(image.width, image.height));
      const width = image.width * scale,
        height = image.height * scale;
      output
        .addPage([width, height])
        .drawImage(image, { x: 0, y: 0, width, height });
    } else {
      let source: PDFDocument;
      try {
        source = await PDFDocument.load(file.bytes, { updateMetadata: false });
      } catch {
        throw new Error(
          "This PDF could not be opened. Use an unencrypted, undamaged PDF.",
        );
      }
      const count = source.getPageCount();
      if (
        !count ||
        count > limits.pages ||
        (output.getPageCount() + count > limits.pages && job.mode === "merge")
      ) {
        throw new LimitError(
          `Combine no more than ${limits.pages} PDF pages at a time.`,
          "pages",
        );
      }
      const selected = pageSelection(
        ["extract", "rotate"].includes(job.mode) ? job.pages : "",
        count,
        limits.pages,
      );
      const indices = job.mode === "extract"
        ? selected
        : pageSelection("", count, limits.pages);
      const pages = await output.copyPages(source, indices);
      if (
        job.mode === "rotate" && ![90, 180, 270].includes(job.rotation ?? 0)
      ) {
        throw new Error("Choose a valid rotation.");
      }
      pages.forEach((page, index) => {
        if (job.mode === "rotate" && selected.includes(index)) {
          page.setRotation(
            degrees((page.getRotation().angle + job.rotation!) % 360),
          );
        }
        output.addPage(page);
      });
    }
    progress?.(position + 1, job.files.length);
  }
  return {
    bytes: await output.save(),
    type: "application/pdf",
    detail: `${output.getPageCount()} pages`,
  };
}

export async function processFileJob(
  job: DocumentJob,
  limits: FileLimits = serviceLimits,
  progress?: JobProgress,
): Promise<DocumentFile[]> {
  const bytes = job.files.reduce((sum, file) => sum + file.bytes.length, 0);
  if (
    !job.files.length ||
    job.files.length > (job.kind === "zip" ? limits.entries : limits.files) ||
    bytes > limits.totalBytes
  ) {
    throw new LimitError(
      "The selected files exceed this tool's limits.",
      bytes > limits.totalBytes ? "totalBytes" : "files",
    );
  }
  const first = job.files[0]!;
  if (
    ["unzip", "gzip", "gunzip", "text"].includes(job.kind) &&
    job.files.length !== 1
  ) {
    throw new Error("Choose one input file.");
  }
  if (job.kind === "unzip") return extractZip(first.bytes, limits, progress);
  if (job.kind === "gzip" || job.kind === "gunzip") {
    return [await gzipFile(first, job.kind === "gunzip", limits)];
  }
  if (job.kind === "text") {
    return [processText(first, job.textMode!, job.spreadsheetSafe)];
  }
  if (job.kind === "hash") {
    const algorithm = job.hashAlgorithm ?? "SHA-256";
    if (!["SHA-256", "SHA-384", "SHA-512"].includes(algorithm)) {
      throw new Error("Choose a supported hash algorithm.");
    }
    const expected = job.expectedHash?.trim().toLowerCase() ?? "";
    const hexLength = { "SHA-256": 64, "SHA-384": 96, "SHA-512": 128 }[
      algorithm
    ];
    if (
      expected &&
      (!/^[a-f0-9]+$/.test(expected) ||
        expected.length !== hexLength ||
        job.files.length !== 1)
    ) {
      throw new Error(
        "Compare one file with a hexadecimal checksum of the chosen length.",
      );
    }
    const lines: string[] = [];
    for (const file of job.files) {
      const digest = await crypto.subtle.digest(
        algorithm,
        new Uint8Array(file.bytes),
      );
      const hash = Array.from(
        new Uint8Array(digest),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
      lines.push(`${hash}  ${file.name.replace(/[\r\n\x00-\x1f]/g, "_")}`);
      if (expected) {
        lines.push(
          hash === expected
            ? "MATCH: The checksum matches."
            : "MISMATCH: The checksum does not match.",
        );
      }
    }
    const preview = `${algorithm}\n\n${lines.join("\n")}`;
    return [
      {
        name: `${algorithm.toLowerCase()}-checksums.txt`,
        bytes: new TextEncoder().encode(preview + "\n"),
        type: "text/plain",
        preview,
      },
    ];
  }
  if (job.kind === "pdf" && job.mode === "split") {
    if (job.files.length !== 1) throw new Error("Choose one PDF to split.");
    let source: PDFDocument;
    try {
      source = await PDFDocument.load(first.bytes, { updateMetadata: false });
    } catch {
      throw new Error(
        "This PDF could not be opened. Use an unencrypted, undamaged PDF.",
      );
    }
    const results: DocumentFile[] = [];
    const picked = pageSelection(
      job.pages,
      source.getPageCount(),
      limits.pages,
    );
    if (picked.length > limits.entries) {
      throw new LimitError(
        `Select no more than ${limits.entries} pages.`,
        "entries",
      );
    }
    let size = 0;
    for (const index of picked) {
      const output = await PDFDocument.create();
      const [page] = await output.copyPages(source, [index]);
      output.addPage(page!);
      results.push({
        name: outputName(first.name, `page-${index + 1}.pdf`),
        bytes: await output.save(),
        type: "application/pdf",
        detail: `Page ${index + 1}`,
      });
      size += results.at(-1)!.bytes.length;
      if (size > limits.totalBytes) {
        throw new LimitError(
          `The split files exceed ${
            mib(limits.totalBytes)
          } MiB. Select fewer pages.`,
          "resultBytes",
        );
      }
      progress?.(results.length, picked.length);
    }
    return results;
  }
  // Result bundles may contain as many files as there can be pages or extracted entries.
  if (job.kind === "zip" && job.files.length > limits.files) {
    const entries = Object.create(null),
      names = uniqueNames(job.files.map((file) => file.name));
    job.files.forEach((file, index) => {
      entries[names[index]!] = file.bytes;
    });
    return [
      { name: "files.zip", bytes: zipSync(entries), type: "application/zip" },
    ];
  }
  const result = await processDocuments(job, limits, progress);
  const name = job.kind === "zip"
    ? "files.zip"
    : job.mode === "extract"
    ? outputName(first.name, "selected.pdf")
    : job.mode === "rotate"
    ? outputName(first.name, "rotated.pdf")
    : job.mode === "images"
    ? "images.pdf"
    : "merged.pdf";
  return [{ ...result, name }];
}
