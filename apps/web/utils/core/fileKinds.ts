/** What a file is, told from its contents. */
export type FileKind = { extension: string; type: string };

const at = (bytes: Uint8Array, offset: number, text: string) => {
  if (bytes.length < offset + text.length) return false;
  for (let index = 0; index < text.length; index++) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
};
const ascii = (bytes: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...bytes.subarray(from, Math.min(to, bytes.length)));

/** The type each known extension stands for. Several extensions can share one kind of file. */
const types: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  heic: "image/heic",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  pdf: "application/pdf",
  zip: "application/zip",
  gz: "application/gzip",
  "7z": "application/x-7z-compressed",
  rar: "application/vnd.rar",
  json: "application/json",
  txt: "text/plain",
};
/** Extensions that are the same kind of file, so a name with any of them is left as it is. */
const families = [
  ["jpg", "jpeg"],
  ["tif", "tiff"],
  ["mp4", "m4v", "m4a", "mov"],
  ["webm", "mkv"],
  ["ogg", "oga", "opus"],
  // These are ZIP files inside.
  ["zip", "docx", "xlsx", "pptx", "odt", "ods", "odp", "epub", "jar", "apk", "cbz"],
  // Text is whatever its name says it is.
  ["txt", "md", "csv", "tsv", "log", "xml", "html", "htm", "css", "js", "ts", "yml", "yaml", "ini", "toml", "srt", "vtt", "conf"],
];

function isText(bytes: Uint8Array) {
  // Only the start is read: enough to tell, and a cut may land inside a character.
  const start = bytes.subarray(0, 4096);
  if (start.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(start, { stream: true });
    return true;
  } catch {
    return false;
  }
}

/** The kind of file these bytes are, going by how they start. Nothing when it cannot be told. */
export function fileKind(bytes: Uint8Array): FileKind | undefined {
  const kind = (extension: string) => ({ extension, type: types[extension]! });
  if (!bytes.length) return undefined;
  if (at(bytes, 0, "\x89PNG\r\n\x1a\n")) return kind("png");
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return kind("jpg");
  if (at(bytes, 0, "GIF87a") || at(bytes, 0, "GIF89a")) return kind("gif");
  if (at(bytes, 0, "RIFF")) {
    if (at(bytes, 8, "WEBP")) return kind("webp");
    if (at(bytes, 8, "WAVE")) return kind("wav");
    if (at(bytes, 8, "AVI ")) return kind("avi");
  }
  if (at(bytes, 4, "ftyp")) {
    const brand = ascii(bytes, 8, 12);
    if (brand === "avif" || brand === "avis") return kind("avif");
    if (/^(heic|heix|hevc|mif1|msf1)$/.test(brand)) return kind("heic");
    if (brand.startsWith("M4A") || brand.startsWith("M4B")) return kind("m4a");
    if (brand.startsWith("qt")) return kind("mov");
    return kind("mp4");
  }
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return kind(ascii(bytes, 0, 64).includes("webm") ? "webm" : "mkv");
  }
  if (at(bytes, 0, "OggS")) return kind("ogg");
  if (at(bytes, 0, "fLaC")) return kind("flac");
  if (at(bytes, 0, "ID3") || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0 && (bytes[1]! & 0x06) !== 0)) {
    return kind("mp3");
  }
  if (at(bytes, 0, "%PDF-")) return kind("pdf");
  if (at(bytes, 0, "PK\x03\x04") || at(bytes, 0, "PK\x05\x06")) return kind("zip");
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return kind("gz");
  if (at(bytes, 0, "7z\xbc\xaf\x27\x1c")) return kind("7z");
  if (at(bytes, 0, "Rar!\x1a\x07")) return kind("rar");
  if (at(bytes, 0, "BM") && bytes.length > 26) return kind("bmp");
  if (at(bytes, 0, "II*\0") || at(bytes, 0, "MM\0*")) return kind("tif");
  if (at(bytes, 0, "\0\0\x01\0") && bytes.length > 6) return kind("ico");
  if (isText(bytes)) {
    const start = new TextDecoder().decode(bytes.subarray(0, 1024)).replace(/^\uFEFF/, "").trimStart();
    if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(start)) return kind("svg");
    if (start.startsWith("{") || start.startsWith("[")) {
      try {
        JSON.parse(new TextDecoder().decode(bytes));
        return kind("json");
      } catch {
        // Not JSON after all; it is still text.
      }
    }
    return kind("txt");
  }
  return undefined;
}

const clean = (name: string) => name.replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 120);

/**
 * A name and type for decoded bytes. The name they were encoded under is kept
 * when it fits what they are; otherwise the extension is set from the contents.
 * A file whose start is damaged keeps the kind its name gives it.
 */
export function namedKind(bytes: Uint8Array, name: string, fallback = "bin") {
  const base = clean(name) || "decoded";
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base, held = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
  const found = fileKind(bytes);
  if (!found) {
    return held && types[held]
      ? { name: base, type: types[held] }
      : { name: `${held ? base : stem}.${fallback}`, type: "application/octet-stream" };
  }
  const family = families.find((group) => group.includes(found.extension)) ?? [found.extension];
  if (family.includes(held)) return { name: base, type: types[held] ?? found.type };
  // An extension that names another kind of file is replaced; any other ending is part of the name.
  const known = Boolean(types[held]) || families.some((group) => group.includes(held));
  return { name: `${known ? stem : base}.${found.extension}`, type: found.type };
}
