import { pdfAssetPath } from "./pdfAssets";

/** Opens a PDF with the bundled reader, with the limits every PDF tool here shares. */
export async function openPdf(data: Uint8Array) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = `${pdfAssetPath}pdf.worker.min.mjs`;
  const task = pdfjs.getDocument({
    data,
    cMapUrl: `${pdfAssetPath}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${pdfAssetPath}standard_fonts/`,
    wasmUrl: `${pdfAssetPath}wasm/`,
    iccUrl: `${pdfAssetPath}iccs/`,
    // PDF.js omits images above maxImageSize without failing the render.
    // Keep their content and bound the rendered canvas/total pixels below.
    maxImageSize: -1,
    canvasMaxAreaInBytes: 48_000_000,
    stopAtErrors: true,
  });
  // Encrypted files are refused instead of prompting.
  task.onPassword = () => {
    void task.destroy().catch(() => {});
  };
  return task;
}
