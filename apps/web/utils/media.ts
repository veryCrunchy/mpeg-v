import { deviceMediaLimits, devicePlan, mediaProtocols, type MediaOptions } from "./mediaPlan";
import { convertImage, outputName } from "./image";
import type { LocalResult } from "./tools";
import { mediaAssetPath } from "./mediaAssets";
import { logTime } from "./estimate";
import type { JobUpdate } from "./localFiles";

/** A converter that says nothing for this long has stopped; a working one logs several times a second. */
const SILENCE = 180_000;
/** Fetching and starting the converter, and reading a file's header, are short jobs. */
const LOAD_WAIT = 120_000, PROBE_WAIT = 60_000;

export async function convertMedia(
  file: File,
  options: MediaOptions,
  signal: AbortSignal,
  report: (update: JobUpdate) => void,
): Promise<LocalResult> {
  report({
    step: "load",
    message: "Loading the converter…",
    note: "About 31 MB the first time. Your file stays on this device.",
  });
  const { FFmpeg } = await import("@ffmpeg/ffmpeg");
  signal.throwIfAborted();
  const engine = new FFmpeg();
  const abort = () => engine.terminate();
  signal.addEventListener("abort", abort, { once: true });
  let stopped: "load" | "silence" | undefined, memory = false;
  let heard = Date.now(), watching = false;
  // Nothing bounds how long a conversion may take. This only ends one that has gone quiet.
  const watch = setInterval(() => {
    if (watching && Date.now() - heard > SILENCE) {
      stopped = "silence";
      engine.terminate();
    }
  }, 5000);
  const loading = setTimeout(() => {
    stopped = "load";
    engine.terminate();
  }, LOAD_WAIT);
  try {
    await engine.load({
      classWorkerURL: new URL(`${mediaAssetPath}worker.js`, location.origin)
        .href,
      coreURL: new URL(`${mediaAssetPath}ffmpeg-core.js`, location.origin).href,
      wasmURL: new URL(`${mediaAssetPath}ffmpeg-core.wasm`, location.origin)
        .href,
    });
    clearTimeout(loading);
    signal.throwIfAborted();
    report({ step: "read", message: "Reading the file…" });
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      throw new Error(
        "This file could not be read into memory. It may be too large for this browser.",
      );
    }
    signal.throwIfAborted();
    await engine.writeFile("input", bytes);
    const probeExit = await engine.ffprobe(
      [
        ...mediaProtocols,
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_type,width,height",
        "-of",
        "json",
        "input",
        "-o",
        "info.json",
      ],
      PROBE_WAIT,
    );
    // Core 0.12.10 can return -1 after a successful ffprobe (upstream #817).
    // Require valid metadata as well, so the workaround cannot accept a failed probe.
    if (probeExit !== 0 && probeExit !== -1)
      throw new Error(
        "This file could not be read. Try a different file or format.",
      );
    let probe;
    try {
      probe = JSON.parse(
        (await engine.readFile("info.json", "utf8")) as string,
      );
    } catch {
      throw new Error(
        "This file could not be read. Try a different file or format.",
      );
    }
    if (
      !probe ||
      !Array.isArray(probe.streams) ||
      !probe.streams.length ||
      !Number.isFinite(Number(probe.format?.duration)) ||
      Number(probe.format?.duration) <= 0
    )
      throw new Error(
        "This file could not be read. Try a different file or format.",
      );
    const video = probe.streams?.find(
      (stream: { codec_type: string }) => stream.codec_type === "video",
    );
    const plan = devicePlan(options, {
      duration: Number(probe.format?.duration),
      hasAudio: probe.streams?.some(
        (stream: { codec_type: string }) => stream.codec_type === "audio",
      ),
      hasVideo: Boolean(video),
      width: video?.width,
      height: video?.height,
    });
    const message = "Converting on your device…";
    report({ step: "work", message });
    // The converter names the output time it has reached in its log, and in an
    // event as well. Against the planned length that is how far the job is.
    // The log is plain to read, so the event only counts until a log line has.
    // A GIF is the exception: all of its work comes before its first frame is
    // written, in silence, so its output time says nothing about how far it is.
    const gif = options.kind === "video" && options.videoFormat === "gif";
    let reached = 0, told = 0, logged = false;
    const reach = (seconds: number | undefined) => {
      if (seconds === undefined) return;
      watching = true;
      if (gif || !(seconds > reached) || !(plan.length > 0)) return;
      reached = seconds;
      const now = Date.now();
      if (now - told < 200) return;
      told = now;
      report({ step: "work", message, fraction: Math.min(1, seconds / plan.length) });
    };
    engine.on("progress", ({ time }) => {
      heard = Date.now();
      if (!logged) reach(time / 1_000_000);
    });
    engine.on("log", ({ message: line }) => {
      heard = Date.now();
      if (/out of memory|cannot allocate|cannot enlarge memory|\bOOM\b/i.test(line)) memory = true;
      const seconds = logTime(line);
      if (seconds === undefined) return;
      logged = true;
      reach(seconds);
    });
    heard = Date.now();
    // The silent stretch of a GIF has no bound but Cancel; the watch starts with its first frame.
    watching = !gif;
    const exit = await engine.exec(plan.args);
    watching = false;
    if (exit !== 0)
      throw new Error(
        memory
          ? "This device ran out of memory for this conversion. Try a shorter stretch or a smaller size."
          : "Conversion could not finish. Try a shorter stretch or a smaller size.",
      );
    const data = await engine.readFile(`output.${plan.extension}`);
    if (typeof data === "string" || !data.length)
      throw new Error("No output was produced.");
    if (data.length >= deviceMediaLimits.outputBytes - 65536)
      throw new Error(
        "The result is too large to hold in this browser. Choose a shorter stretch, lower quality or a smaller size.",
      );
    // Wrapped as it is: a second copy of a large result could be the one that does not fit.
    let blob = new Blob([data as Uint8Array<ArrayBuffer>], { type: plan.type });
    let extension = plan.extension;
    if (options.kind === "video" && options.videoFormat === "jpg") {
      signal.throwIfAborted();
      blob = (
        await convertImage(new File([blob], "frame.png"), "image/jpeg", 0, 90)
      ).blob;
      extension = "jpg";
    }
    return {
      blob,
      name: outputName(file.name, extension),
      detail: ["png", "jpg"].includes(plan.extension)
        ? `Frame at ${options.start} seconds`
        : `${plan.length.toFixed(1)} seconds`,
    };
  } catch (error) {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    if (stopped === "silence")
      throw new Error(
        "The converter stopped responding. Try a shorter stretch or a smaller size.",
      );
    if (stopped === "load")
      throw new Error(
        "The converter could not be loaded. Check your connection and try again.",
      );
    if (memory)
      throw new Error(
        "This device ran out of memory for this conversion. Try a shorter stretch or a smaller size.",
      );
    if (
      error instanceof Error &&
      !/fetch|import|worker|terminated/i.test(error.message)
    )
      throw error;
    throw new Error(
      "Media tools could not start. Reload the page and try again in a browser with WebAssembly support.",
    );
  } finally {
    clearTimeout(loading);
    clearInterval(watch);
    signal.removeEventListener("abort", abort);
    engine.terminate();
  }
}
