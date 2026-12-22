/** How much of a file is shown in the page. The whole of it is still in the download. */
export const SHOWN_BYTES = 256 * 1024;

const textNames =
  /\.(txt|json|csv|tsv|md|log|xml|ya?ml|ini|toml|html?|css|js|ts|srt|vtt|conf|base64|b64|sha(1|256|384|512)?)$/i;

/** Whether a file is text that can be read in the page, going by its name and type. */
export const showsAsText = (name: string, type = "") =>
  type.startsWith("text/") || /json|xml|csv|yaml/.test(type) || textNames.test(name);

export function lineCount(text: string) {
  let count = 1;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) count++;
  return count;
}

/** True when a line is too long to read without wrapping it. */
export function hasLongLine(text: string, most = 400) {
  let start = 0;
  while (start <= text.length) {
    const end = text.indexOf("\n", start);
    if ((end === -1 ? text.length : end) - start > most) return true;
    if (end === -1) break;
    start = end + 1;
  }
  return false;
}

/** The line and column of a position in the text, both counted from one. */
export function placeOf(text: string, at: number) {
  const upTo = Math.max(0, Math.min(at, text.length));
  let line = 1, start = 0;
  for (let next = text.indexOf("\n"); next !== -1 && next < upTo; next = text.indexOf("\n", next + 1)) {
    line++;
    start = next + 1;
  }
  return { line, column: upTo - start + 1 };
}

/**
 * The start of a file as text. `whole` is false when there is more than was read.
 * Gives nothing for a file that is not text.
 */
export async function opening(blob: Blob, most = SHOWN_BYTES) {
  const whole = blob.size <= most;
  const bytes = new Uint8Array(await blob.slice(0, most).arrayBuffer());
  let text = new TextDecoder().decode(bytes);
  if (text.includes("\0")) return undefined;
  // A cut can land inside a character; what is left of it is dropped.
  if (!whole) text = text.replace(/\uFFFD+$/, "");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return { text, whole };
}
