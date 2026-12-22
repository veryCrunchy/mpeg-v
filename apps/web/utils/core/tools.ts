export const tools = [
  {
    id: "image",
    label: "Image converter",
    description: "Convert, resize, rotate and flip",
    icon: "image",
    formats: "PNG · JPEG · WebP · GIF · AVIF · BMP",
  },
  {
    id: "audio",
    label: "Audio to video",
    description: "Turn a sound into a waveform clip",
    icon: "audio",
    formats: "Audio → MP4",
  },
  {
    id: "audio-format",
    label: "Audio converter",
    description: "Change format or extract from video",
    icon: "audio",
    formats: "MP3 · WAV · FLAC · OGG · M4A",
  },
  {
    id: "video",
    label: "Video converter",
    description: "Convert, trim, mute or capture a frame",
    icon: "video",
    formats: "MP4 · WebM · GIF · PNG/JPEG frames",
  },
  {
    id: "pdf",
    label: "PDF tools",
    description: "Merge, split, rotate, images and text",
    icon: "file",
    formats: "PDF ↔ Images · PDF → Text",
  },
  {
    id: "zip",
    label: "Archive tools",
    description: "Create and extract ZIP or GZIP",
    icon: "archive",
    formats: "ZIP · GZIP",
  },
  {
    id: "text",
    label: "Text & data",
    description: "JSON, CSV, TSV, Base64 and text",
    icon: "file",
    formats: "JSON · CSV · TSV · TXT · Base64",
  },
  {
    id: "hash",
    label: "File checksums",
    description: "Calculate and compare SHA hashes",
    icon: "file",
    formats: "SHA-256 · SHA-384 · SHA-512",
  },
] as const;
export type ToolId = (typeof tools)[number]["id"];
export const imageExtensions = /\.(png|jpe?g|webp|gif|avif|bmp)$/i;
export const audioExtensions = /\.(mp3|wav|flac|aac|m4a|ogg|opus)$/i;
export const videoExtensions = /\.(mp4|webm|mov|mkv|avi|m4v|gif)$/i;
export const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
export type PdfMode =
  | "merge"
  | "extract"
  | "images"
  | "render"
  | "text"
  | "split"
  | "rotate";
export type ArchiveMode = "create" | "extract" | "gzip" | "gunzip";
export type TextMode =
  | "json-format"
  | "json-minify"
  | "csv-json"
  | "tsv-json"
  | "json-csv"
  | "json-tsv"
  | "base64-encode"
  | "base64-decode"
  | "lines-sort"
  | "lines-unique"
  | "lines-lf"
  | "lines-crlf";
export function allowsMultiple(
  tool: ToolId,
  pdfMode: PdfMode,
  archiveMode: ArchiveMode = "create",
) {
  return (
    tool === "image" ||
    tool === "hash" ||
    (tool === "zip" && archiveMode === "create") ||
    (tool === "pdf" && ["merge", "images"].includes(pdfMode))
  );
}
export interface LocalResult {
  blob: Blob;
  name: string;
  detail?: string;
  preview?: string;
}
/** Which bound a job passed, so each caller can explain it in its own words. */
export type LimitKind =
  | "files"
  | "empty"
  | "fileBytes"
  | "totalBytes"
  | "resultBytes"
  | "entries"
  | "pages";
export class LimitError extends Error {
  limit: LimitKind;
  /** The file that passed the bound, when it was one file. */
  file?: string;
  constructor(message: string, limit: LimitKind, file?: string) {
    super(message);
    this.limit = limit;
    this.file = file;
  }
}
export interface FileLimits {
  /** Most files in one job, for tools that take several. */
  files: number;
  /** Most files in a bundle of results, and in an archive being unpacked. */
  entries: number;
  /** Most pages in one PDF, and in one selection of pages. */
  pages: number;
  /** Largest single input in bytes. */
  fileBytes: (tool: ToolId) => number;
  /** Largest job and largest result in bytes. */
  totalBytes: number;
}
/** The bounds for jobs a server runs on someone's behalf. */
export const serviceLimits: FileLimits = {
  files: 20,
  entries: 200,
  pages: 200,
  fileBytes: (tool) =>
    tool === "text"
      ? 10 * 1024 * 1024
      : ["image", "pdf"].includes(tool)
        ? 25 * 1024 * 1024
        : MAX_TOTAL_BYTES,
  totalBytes: MAX_TOTAL_BYTES,
};
const mib = (bytes: number) => Math.floor(bytes / 1024 / 1024);
export function validateFiles(
  files: File[],
  tool: ToolId,
  pdfMode: PdfMode = "merge",
  archiveMode: ArchiveMode = "create",
  limits: FileLimits = serviceLimits,
) {
  const multiple = allowsMultiple(tool, pdfMode, archiveMode);
  if (!files.length || files.length > (multiple ? limits.files : 1))
    throw new LimitError(
      multiple
        ? `Choose between 1 and ${limits.files} files.`
        : "Choose one file for this tool.",
      "files",
    );
  let total = 0;
  for (const file of files) {
    const limit = limits.fileBytes(tool);
    if (
      (!file.size && !["zip", "text", "hash"].includes(tool)) ||
      file.size > limit
    )
      throw new LimitError(
        `Each file must be between 1 byte and ${limit / 1024 / 1024} MiB.`,
        file.size ? "fileBytes" : "empty",
        file.name,
      );
    total += file.size;
    const accepted =
      tool === "text" ||
      tool === "hash" ||
      (tool === "zip" &&
        (archiveMode === "create" ||
          archiveMode === "gzip" ||
          (archiveMode === "extract"
            ? /\.zip$/i.test(file.name)
            : /\.(gz|gzip)$/i.test(file.name)))) ||
      ((tool === "image" || (tool === "pdf" && pdfMode === "images")) &&
        imageExtensions.test(file.name)) ||
      (tool === "audio" && audioExtensions.test(file.name)) ||
      (tool === "audio-format" &&
        (audioExtensions.test(file.name) || videoExtensions.test(file.name))) ||
      (tool === "video" && videoExtensions.test(file.name)) ||
      (tool === "pdf" && pdfMode !== "images" && /\.pdf$/i.test(file.name));
    if (!accepted)
      throw new Error(`“${file.name}” is not a supported input for this tool.`);
  }
  if (total > limits.totalBytes)
    throw new LimitError(
      `Choose files totaling no more than ${mib(limits.totalBytes)} MiB.`,
      "totalBytes",
    );
}

export function uniqueNames(names: string[]) {
  const seen = new Set<string>();
  return names.map((original) => {
    let safe =
      original
        .replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, "_")
        .replace(/^\.+/, "")
        .slice(0, 140)
        .replace(/[. ]+$/, "") || "file";
    // ZIP libraries may use ordinary objects internally for their entry maps.
    if (["__proto__", "constructor", "prototype"].includes(safe))
      safe = `file-${safe}`;
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safe))
      safe = `file-${safe}`;
    const dot = safe.lastIndexOf(".");
    const stem = dot > 0 ? safe.slice(0, dot) : safe;
    const suffix = dot > 0 ? safe.slice(dot) : "";
    let name = safe,
      index = 1;
    while (seen.has(name.toLowerCase())) name = `${stem} (${++index})${suffix}`;
    seen.add(name.toLowerCase());
    return name;
  });
}
