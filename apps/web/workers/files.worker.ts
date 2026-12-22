import { processFileJob, type DocumentFile, type DocumentJob } from "../utils/documents";
import { packZip } from "../utils/archives";
import { deviceLimits, LimitError } from "../utils/tools";

// Told as the job goes, a few times a second at most, and always at the end.
let told = 0;
const progress = (done: number, total: number) => {
  const now = Date.now();
  if (done < total && now - told < 100) return;
  told = now;
  self.postMessage({ progress: { done, total } });
};

function pack(job: DocumentJob): DocumentFile[] {
  const bytes = job.files.reduce((sum, file) => sum + file.bytes.length, 0);
  if (!job.files.length || job.files.length > deviceLimits.entries)
    throw new LimitError("These files could not be packed.", "files");
  if (bytes > deviceLimits.totalBytes)
    throw new LimitError("These files could not be packed.", "totalBytes");
  return [packZip(job.files, progress)];
}

self.onmessage = async (event: MessageEvent<DocumentJob>) => {
  try {
    const job = event.data;
    const result = job.kind === "zip"
      ? pack(job)
      : await processFileJob(job, deviceLimits, progress);
    self.postMessage(
      { result },
      { transfer: result.map((file) => file.bytes.buffer as ArrayBuffer) },
    );
  } catch (error) {
    self.postMessage({
      error:
        error instanceof Error
          ? error.message
          : "The files could not be processed.",
      // Which bound was passed, so the page can say it in its own words.
      limit: error instanceof LimitError ? error.limit : undefined,
      file: error instanceof LimitError ? error.file : undefined,
    });
  }
};
