import { pageSelection } from "./pdfPages";
import { outputName } from "./image";
import { deviceLimits, deviceMessage, LimitError, uniqueNames, type LocalResult } from "./tools";
import { openPdf } from "./pdfOpen";
import type { JobUpdate } from "./localFiles";

/** A page that takes this long to read or draw has stopped. Nothing bounds the whole job. */
const PAGE_WAIT = 120_000;
/** Text is joined into one string, and a string can only be so long. */
const TEXT_BYTES = 256 * 1024 * 1024;

export async function readPdf(
  file: File,
  options: {
    mode: "render" | "text";
    pages: string;
    format: "image/png" | "image/jpeg";
    dpi: number;
  },
  signal: AbortSignal,
  report: (update: JobUpdate) => void,
): Promise<LocalResult[]> {
  report({ step: "read", message: "Opening PDF on your device…" });
  if (
    ![72, 144, 216].includes(options.dpi) ||
    !["image/png", "image/jpeg"].includes(options.format)
  )
    throw new Error("Choose valid PDF image settings.");
  const data = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const task = await openPdf(data);
  let timedOut = false;
  const abort = () => {
    void task.destroy().catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  const stop = () => {
    timedOut = true;
    abort();
  };
  let timer = setTimeout(stop, PAGE_WAIT);
  const results: LocalResult[] = [];
  let totalBytes = 0;
  const text: string[] = [];
  try {
    const document = await task.promise;
    const indices = pageSelection(options.pages, document.numPages, deviceLimits.pages);
    // Each drawn page becomes a result of its own in the page.
    if (options.mode === "render" && indices.length > deviceLimits.entries)
      throw new LimitError("", "entries");
    for (const [position, index] of indices.entries()) {
      signal.throwIfAborted();
      if (timedOut) throw new Error("PDF processing timed out.");
      clearTimeout(timer);
      timer = setTimeout(stop, PAGE_WAIT);
      report({
        step: "work",
        message: `${options.mode === "render" ? "Drawing" : "Reading"} page ${position + 1} of ${indices.length}…`,
        fraction: position / indices.length,
      });
      const page = await document.getPage(index + 1);
      if (options.mode === "text") {
        const content = await page.getTextContent();
        const body = content.items
          .map((item) =>
            "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "",
          )
          .join("")
          .trim();
        const section = `Page ${index + 1}\n${body}`;
        totalBytes += new TextEncoder().encode(section).length;
        if (totalBytes > TEXT_BYTES)
          throw new Error(
            "The text is too long to hold in this browser. Select fewer pages.",
          );
        text.push(section);
      } else {
        const viewport = page.getViewport({ scale: options.dpi / 72 });
        const width = Math.ceil(viewport.width),
          height = Math.ceil(viewport.height);
        // One canvas at a time, kept under the area every browser can draw.
        if (
          !Number.isFinite(width * height) ||
          width < 1 ||
          height < 1 ||
          width > 8192 ||
          height > 8192 ||
          width * height > 12_000_000
        )
          throw new Error(
            `Page ${index + 1} is too large to draw in this browser at this resolution. Choose a lower DPI.`,
          );
        const canvas = window.document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        try {
          const render = page.render({
            canvas,
            viewport,
            background: "rgb(255,255,255)",
          });
          const cancelRender = () => render.cancel();
          signal.addEventListener("abort", cancelRender, { once: true });
          try {
            await render.promise;
          } finally {
            signal.removeEventListener("abort", cancelRender);
          }
          signal.throwIfAborted();
          const blob = await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob(
              (value) =>
                value
                  ? resolve(value)
                  : reject(new Error("Could not save this page.")),
              options.format,
              0.9,
            ),
          );
          totalBytes += blob.size;
          if (totalBytes > deviceLimits.totalBytes)
            throw new Error(
              "The images are too large to hold in this browser's memory. Lower the resolution or select fewer pages.",
            );
          results.push({
            name: outputName(
              file.name,
              `page-${index + 1}.${options.format === "image/png" ? "png" : "jpg"}`,
            ),
            blob,
            detail: `${width} × ${height} · Page ${index + 1}`,
          });
        } finally {
          canvas.width = canvas.height = 0;
        }
      }
      page.cleanup();
    }
    if (options.mode === "text")
      results.push({
        name: outputName(file.name, "txt"),
        blob: new Blob([text.join("\n\n") + "\n"], { type: "text/plain" }),
        detail: `${indices.length} pages · Embedded text only`,
      });
    const names = uniqueNames(results.map((result) => result.name));
    return results.map((result, index) => ({ ...result, name: names[index]! }));
  } catch (error) {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    if (timedOut)
      throw new Error(
        "This PDF stopped responding. Try other pages or a lower resolution.",
      );
    if (error instanceof LimitError)
      throw new Error(deviceMessage(error.limit, error.file, "pdf", error.message));
    if (
      error instanceof Error &&
      /too large|too long|Page numbers|page numbers|Use page/.test(
        error.message,
      )
    )
      throw error;
    throw new Error(
      "This PDF could not be read. Use an unencrypted, undamaged PDF.",
    );
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    await task.destroy().catch(() => {});
  }
}
