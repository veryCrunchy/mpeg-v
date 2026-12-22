export * from "./core/tools.ts";
import {
  allowsMultiple,
  type ArchiveMode,
  type FileLimits,
  LimitError,
  type LimitKind,
  type PdfMode,
  type ToolId,
  validateFiles,
} from "./core/tools.ts";

const MIB = 1024 * 1024;
/**
 * The largest block of memory every current browser will hand out is just
 * under 2 GiB, and the media converter's own files and memory stop there too.
 * A file is read into one such block, and a result is built in one.
 */
export const BROWSER_BYTES = 2 * 1024 * MIB - 1;

/**
 * What a browser tab can do, for work done on the device. These are safety
 * ceilings and are not announced up front: a job that passes one is explained
 * at that moment, and anything below is allowed to try.
 */
export const deviceLimits: FileLimits = {
  // Every picked file is a row in the page, with a thumbnail and buttons.
  files: 500,
  // Every result is a card in the page, with a preview and a menu.
  entries: 1000,
  // Guards the page against a selection that repeats a long document many times over.
  pages: 5000,
  fileBytes: (tool) =>
    // Text is shown whole in the page and redone on every change.
    tool === "text" ? 10 * MIB : BROWSER_BYTES,
  totalBytes: BROWSER_BYTES,
};

/** A passed bound, said in terms of this browser rather than of a service. */
export function deviceMessage(
  limit: LimitKind,
  file: string | undefined,
  tool: ToolId,
  fallback: string,
) {
  const named = file ? `“${file}”` : "This file";
  switch (limit) {
    case "empty":
      return `${named} is empty.`;
    case "fileBytes":
      return tool === "text"
        ? `${named} is too long to work on in the page. Text tools take up to 10 MiB.`
        : `${named} is too large to open in this browser.`;
    case "totalBytes":
      return "Together these files are too large to hold in this browser's memory. Try fewer at a time.";
    case "resultBytes":
      return "The result is too large to hold in this browser's memory. Try fewer or smaller files.";
    case "files":
      return `That is more files than this page can list at once. Add up to ${deviceLimits.files}.`;
    case "entries":
      return `That would make more than ${deviceLimits.entries.toLocaleString("en-GB")} files, more than this page can list at once. Choose a smaller selection.`;
    case "pages":
      return "This PDF has more pages than this browser can work on at once.";
    default:
      return fallback;
  }
}

/** Whether these files can be worked on in this browser with this tool. Throws with the reason. */
export function checkFiles(
  files: File[],
  tool: ToolId,
  pdfMode: PdfMode = "merge",
  archiveMode: ArchiveMode = "create",
) {
  try {
    validateFiles(files, tool, pdfMode, archiveMode, deviceLimits);
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    // Too many files for a tool that takes one is not a matter of size.
    if (
      error.limit === "files" &&
      (!files.length || !allowsMultiple(tool, pdfMode, archiveMode))
    ) throw error;
    throw new Error(deviceMessage(error.limit, error.file, tool, error.message));
  }
}
