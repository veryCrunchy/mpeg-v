export * from "./core/archives.ts";
import { Zip, ZipDeflate } from "fflate";
import { joinChunks } from "./core/archives.ts";
import type { DocumentFile } from "./core/documents.ts";
import { uniqueNames } from "./core/tools.ts";

/**
 * Packs files into a ZIP one at a time, so the caller hears after each one how
 * far the archive is. Names are made safe and unique, as everywhere else.
 */
export function packZip(
  files: DocumentFile[],
  progress?: (done: number, total: number) => void,
): DocumentFile {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk);
    length += chunk.length;
  });
  const names = uniqueNames(files.map((file) => file.name));
  files.forEach((file, index) => {
    const entry = new ZipDeflate(names[index]!, { level: 6 });
    zip.add(entry);
    entry.push(file.bytes, true);
    progress?.(index + 1, files.length);
  });
  zip.end();
  return {
    name: "files.zip",
    bytes: joinChunks(chunks, length),
    type: "application/zip",
    detail: `${files.length} ${files.length === 1 ? "file" : "files"}`,
  };
}
