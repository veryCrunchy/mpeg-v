import { openPdf } from "./pdfOpen";

export interface PdfFacts {
  /** Pages in the document. */
  count: number;
  /** Size of the first page in points. */
  width: number;
  height: number;
}

/**
 * A quick look at a PDF: how many pages, and how large the first one is.
 * Very large files are left alone, as opening one a second time only to count
 * its pages would cost as much memory as the job itself.
 */
export async function probePdf(file: File): Promise<PdfFacts | undefined> {
  if (file.size > 512 * 1024 * 1024) return;
  let task: Awaited<ReturnType<typeof openPdf>> | undefined;
  try {
    task = await openPdf(new Uint8Array(await file.arrayBuffer()));
    const document = await task.promise;
    const page = await document.getPage(1);
    const { width, height } = page.getViewport({ scale: 1 });
    return { count: document.numPages, width, height };
  } catch {
    // A file that cannot be opened is reported when the job runs.
  } finally {
    await task?.destroy().catch(() => {});
  }
}
