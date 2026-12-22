<script setup lang="ts">
import { Tabs } from "@ark-ui/vue/tabs";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  Plus,
  Send,
  Shapes,
  Share2,
  Upload,
  X,
} from "lucide-vue-next";
import {
  tools,
  checkFiles,
  allowsMultiple,
  audioExtensions,
  type ToolId,
  type PdfMode,
  type ArchiveMode,
  type TextMode,
  type LocalResult,
} from "~/utils/tools";
import { convertLocalFiles, zipResults, type JobUpdate } from "~/utils/localFiles";
import { convertImage, type ImageFormat } from "~/utils/image";
import { blankEdit, isBlank, type ImageEdit } from "~/utils/imageEdit";
import { heldBitmap, releaseBitmap } from "~/utils/imageRender";
import type { AudioFormat, VideoFormat } from "~/utils/mediaPlan";
import { nextTools, workflowMode } from "~/utils/workflow";
import { resolveAudioVideo, videoSizes } from "~/utils/core/audioVideo";
import {
  advance,
  clipLength,
  clock,
  estimateSeconds,
  forecast,
  guessSeconds,
  jobFor,
  learn,
  leftText,
  readSpeeds,
  remaining,
  steady,
  strained,
  thisDevice,
  writeSpeeds,
  type Device,
  type Job,
  type Pace,
  type Speeds,
} from "~/utils/estimate";
import { fileFormat } from "~/utils/core/metrics";
import { probeMedia, type ClipFacts } from "~/utils/mediaProbe";
import { probePdf, type PdfFacts } from "~/utils/pdfProbe";
import { showsAsText } from "~/utils/textView";
import { opensInRoom, roomBoards } from "~/utils/together/files";
import { inviteLink, keepName, keptName, PUBLIC_ROOM, roomId } from "~/utils/together/entry";

type Output = LocalResult & { url: string; before?: number };
type Options<T> = [T, string][];

const props = defineProps<{ embedded?: boolean }>();
const route = useRoute();
const router = useRouter();
const audioVideo = ref(resolveAudioVideo());
const tool = ref<ToolId>(
  tools.find((item) => item.id === route.query.tool)?.id ?? "image",
);
const tabNames: Record<ToolId, string> = {
  image: "Image",
  audio: "Audio to video",
  "audio-format": "Audio",
  video: "Video",
  pdf: "PDF",
  zip: "Archive",
  text: "Text",
  hash: "Checksum",
};

const imageFormats: Options<ImageFormat> = [
  ["image/webp", "WebP"],
  ["image/jpeg", "JPEG"],
  ["image/png", "PNG"],
];
const imageEdges: Options<number> = [
  [0, "Original size"],
  [2560, "2560 px"],
  [1920, "1920 px"],
  [1280, "1280 px"],
  [800, "800 px"],
];
const quarterTurns: Options<number> = [
  [0, "0°"],
  [90, "90°"],
  [180, "180°"],
  [270, "270°"],
];
const audioFormats: Options<AudioFormat> = [
  ["mp3", "MP3"],
  ["wav", "WAV"],
  ["flac", "FLAC"],
  ["ogg", "OGG"],
  ["m4a", "M4A"],
];
const videoFormats: Options<VideoFormat> = [
  ["mp4", "MP4"],
  ["webm", "WebM"],
  ["gif", "GIF"],
  ["png", "PNG"],
  ["jpg", "JPEG"],
];
const bitrates: Options<number> = [
  [64, "64"],
  [128, "128"],
  [192, "192"],
  [256, "256"],
];
const videoEdges: Options<number> = [
  [480, "480p"],
  [720, "720p"],
  [1080, "1080p"],
];
const videoQualities: Options<number> = [
  [33, "Smaller"],
  [28, "Balanced"],
  [23, "Sharper"],
];
const pdfModes: Options<PdfMode> = [
  ["merge", "Merge PDFs"],
  ["extract", "Pick or reorder pages"],
  ["split", "Split into pages"],
  ["rotate", "Rotate pages"],
  ["images", "Images to PDF"],
  ["render", "PDF to images"],
  ["text", "Extract text"],
];
const pdfFormats: Options<"image/png" | "image/jpeg"> = [
  ["image/png", "PNG"],
  ["image/jpeg", "JPEG"],
];
const pdfDpis: Options<number> = [
  [72, "72"],
  [144, "144"],
  [216, "216"],
];
const archiveModes: Options<ArchiveMode> = [
  ["create", "Zip"],
  ["extract", "Unzip"],
  ["gzip", "Gzip"],
  ["gunzip", "Gunzip"],
];
const textModes: Options<TextMode> = [
  ["json-format", "Format JSON"],
  ["json-minify", "Minify JSON"],
  ["csv-json", "CSV to JSON"],
  ["tsv-json", "TSV to JSON"],
  ["json-csv", "JSON to CSV"],
  ["json-tsv", "JSON to TSV"],
  ["base64-encode", "File to Base64"],
  ["base64-decode", "Base64 to file"],
  ["lines-sort", "Sort lines"],
  ["lines-unique", "Remove duplicate lines"],
  ["lines-lf", "Unix line endings (LF)"],
  ["lines-crlf", "Windows line endings (CRLF)"],
];
const hashAlgorithms: Options<"SHA-256" | "SHA-384" | "SHA-512"> = [
  ["SHA-256", "SHA-256"],
  ["SHA-384", "SHA-384"],
  ["SHA-512", "SHA-512"],
];

const imageFormat = ref<ImageFormat>("image/webp"),
  imageEdge = ref(0),
  imageQuality = ref(82);
const audioFormat = ref<AudioFormat>("mp3"),
  videoFormat = ref<VideoFormat>("mp4"),
  bitrate = ref(128),
  videoEdge = ref(720),
  videoQuality = ref(28),
  start = ref(0),
  duration = ref(0),
  mute = ref(false),
  normalize = ref(false);
const pdfMode = ref<PdfMode>("merge"),
  pages = ref(""),
  pdfFormat = ref<"image/png" | "image/jpeg">("image/png"),
  pdfDpi = ref(144),
  pdfRotation = ref(90);
const archiveMode = ref<ArchiveMode>("create"),
  textMode = ref<TextMode>("json-format"),
  spreadsheetSafe = ref(true);
const hashAlgorithm = ref<"SHA-256" | "SHA-384" | "SHA-512">("SHA-256"),
  expectedHash = ref("");

// Format and quality choices are remembered on this device between visits.
const storageKey = "mpeg-v.toolbox.v1";
const remembered = {
  imageFormat: [imageFormat, imageFormats],
  imageEdge: [imageEdge, imageEdges],
  audioFormat: [audioFormat, audioFormats],
  videoFormat: [videoFormat, videoFormats],
  bitrate: [bitrate, bitrates],
  videoEdge: [videoEdge, videoEdges],
  videoQuality: [videoQuality, videoQualities],
  pdfFormat: [pdfFormat, pdfFormats],
  pdfDpi: [pdfDpi, pdfDpis],
  hashAlgorithm: [hashAlgorithm, hashAlgorithms],
} as unknown as Record<string, [Ref<unknown>, Options<unknown>]>;
function restore() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    for (const [key, [target, options]] of Object.entries(remembered)) {
      if (options.some(([value]) => value === saved[key])) {
        target.value = saved[key];
      }
    }
    if (Number.isInteger(saved.imageQuality) && saved.imageQuality >= 10 && saved.imageQuality <= 100) {
      imageQuality.value = saved.imageQuality;
    }
  } catch {
    // Unreadable saved choices are ignored; the defaults apply.
  }
}
watch(
  [...Object.values(remembered).map(([target]) => target), imageQuality],
  () => {
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          ...Object.fromEntries(
            Object.entries(remembered).map(([key, [target]]) => [key, target.value]),
          ),
          imageQuality: imageQuality.value,
        }),
      );
    } catch {
      // Storage can be unavailable, for example in a private window.
    }
  },
);

const frame = computed(
  () => tool.value === "video" && ["png", "jpg"].includes(videoFormat.value),
);
const media = computed(() =>
  ["audio", "audio-format", "video"].includes(tool.value),
);
const multiple = computed(() =>
  allowsMultiple(tool.value, pdfMode.value, archiveMode.value),
);
const lossyAudio = computed(
  () =>
    (tool.value === "audio-format" &&
      !["wav", "flac"].includes(audioFormat.value)) ||
    (tool.value === "video" &&
      !frame.value &&
      videoFormat.value !== "gif" &&
      !mute.value),
);
const actionLabel = computed(() =>
  tool.value === "zip"
    ? {
        create: "Create ZIP",
        extract: "Extract files",
        gzip: "Compress",
        gunzip: "Decompress",
      }[archiveMode.value]
    : tool.value === "pdf"
      ? {
          merge: "Merge",
          extract: "Create PDF",
          images: "Create PDF",
          render: "Create images",
          text: "Extract text",
          split: "Split",
          rotate: "Rotate",
        }[pdfMode.value]
      : tool.value === "hash"
        ? "Calculate"
        : frame.value
          ? "Capture frame"
          : tool.value === "audio"
            ? "Make video"
            : "Convert",
);
const accepts = computed(() => {
  if (tool.value === "pdf") {
    return pdfMode.value === "images" ? "PNG, JPEG, WebP, GIF, AVIF, BMP" : "PDF";
  }
  if (tool.value === "zip") {
    return archiveMode.value === "extract"
      ? "ZIP"
      : archiveMode.value === "gunzip"
        ? "GZ"
        : "Any file";
  }
  return {
    image: "PNG, JPEG, WebP, GIF, AVIF, BMP",
    audio: "MP3, WAV, FLAC, AAC, M4A, OGG, Opus",
    "audio-format": "Any audio or video file",
    video: "MP4, WebM, MOV, MKV, AVI, GIF",
    text: "JSON, CSV, TSV, TXT",
    hash: "Any file",
  }[tool.value as Exclude<ToolId, "pdf" | "zip">];
});
// Facts about the result. What a browser can take is said when a job meets it, not here.
const hints = computed(() => {
  const here = "Works on your device. Files are not uploaded for this.";
  if (tool.value === "image" || (tool.value === "pdf" && pdfMode.value === "images")) {
    return [
      here,
      "Animations become a still frame.",
      ...(tool.value === "image" && imageFormat.value === "image/jpeg"
        ? ["Transparent areas turn white in JPEG."]
        : []),
    ];
  }
  if (tool.value === "video") {
    return [
      here,
      frame.value
        ? "One frame, taken at the start time."
        : videoFormat.value === "gif"
          ? "GIF: 480 px, 10 frames a second, no sound."
          : "Video is made smaller to fit, never enlarged.",
    ];
  }
  if (tool.value === "audio-format") return [here, "Video input uses its first audio track."];
  if (tool.value === "audio") return [here];
  if (tool.value === "pdf") {
    return [
      here,
      "No encrypted files.",
      pdfMode.value === "render"
        ? "Pages are drawn on a white background."
        : pdfMode.value === "text"
          ? "Reads embedded text only. Scans need OCR."
          : "Forms, bookmarks and signatures are not kept.",
    ];
  }
  if (tool.value === "zip") {
    return archiveMode.value === "create"
      ? [here, "Files sit at the top level. Duplicate names are numbered."]
      : archiveMode.value === "extract"
        ? [here, "No encrypted, multipart or ZIP64 archives. Folders are flattened."]
        : [here, "One file per GZIP."];
  }
  if (tool.value === "text") {
    return textMode.value === "base64-decode"
      ? [here, "The kind of file is told from its contents. Line breaks and a data: prefix are fine."]
      : textMode.value === "base64-encode"
      ? [here, "Any file. Decode the text again with Base64 to file."]
      : [here, "UTF-8. Tables become arrays of rows with every cell as text."];
  }
  return [here, "Compares exact bytes."];
});

const files = shallowRef<File[]>([]);
// Each picked file gets a number of its own, for list keys and for remounting its preview.
const ids = new WeakMap<File, number>();
let lastId = 0;
const idOf = (file: File) => ids.get(file) ?? (ids.set(file, ++lastId), lastId);
// Image edits belong to their file, so every picture in a batch keeps its own.
const edits = shallowReactive(new Map<File, ImageEdit>());
const current = shallowRef<File>();
const currentEdit = computed({
  get: () => (current.value && edits.get(current.value)) ?? blankEdit(),
  set: (value: ImageEdit) => {
    if (current.value) edits.set(current.value, value);
  },
});
// Text can be typed or pasted straight in; it is handled as a file like any other.
const typed = ref("");
let typedFile: File | undefined;
const outputs = shallowRef<Output[]>([]);
const archive = shallowRef<LocalResult & { url: string }>();
const busy = ref(false),
  packing = ref(false),
  dragging = ref(false),
  inDiscord = ref(false);
const error = ref(""),
  status = ref(""),
  copied = ref("");
const fileInput = ref<HTMLInputElement>();
const uid = useId();
const results = ref<HTMLElement>();
const workspace = useDiscordWorkspace();
const { connected, connecting, sharing, connect, share, send, prepare, guildId, channelId, preferences, api } =
  workspace;
const inbox = useActivityInbox(workspace);
// Finished runs are counted for signed-in accounts that have not switched that off in Settings, and for nobody else.
const usage = useUsageReport(workspace, () => inDiscord.value);
// Text and checksum tools run again on every change: a file is counted once, not once per run.
const counted = new WeakSet<File>();
const locked = computed(() => busy.value || packing.value || sharing.value);
// Inside Discord, settings open in place, so the tools and the files in them stay as they are.
const view = ref<"tools" | "settings" | "room">("tools");
// The shared room of this call. Once opened it stays connected behind the other views.
// The code of another Activity's shared room, for someone an invite link brought here.
const invitedRoom = ref("");
const discordTicket = useTogetherTicket(api, undefined, {
  code: () => invitedRoom.value,
  ended: () => (invitedRoom.value = ""),
});
// On the website a person picks a name and a room on the way in.
const guest = shallowRef<{ room: string; name: string }>();
const guestKey = ref(0);
const choosing = ref(false);
const lastName = ref("");
const guestTicket = useGuestTicket(() => guest.value);
// A private room this person has a way into: the address names it.
const linkedRoom = computed(() => {
  const named = roomId(route.query.room);
  return named === PUBLIC_ROOM ? undefined : named;
});
// A board or document joined from its message in chat takes the room's place.
const messageRoom = useMessageRoom(workspace);
const roomTicket = () =>
  messageRoom.room.value ? messageRoom.ticket() : inDiscord.value ? discordTicket() : guestTicket();
watch(messageRoom.room, (joined) => {
  if (!joined) return;
  roomOpened.value = true;
  view.value = "room";
});
// Arriving where others are already working together: straight into their room.
watch(messageRoom.shared, (arrival) => {
  if (!arrival || roomOpened.value || messageRoom.room.value) return;
  invitedRoom.value = arrival.invite ?? "";
  roomOpened.value = true;
  view.value = "room";
});
/**
 * Asks people in from Discord. The link carries a code for the room this
 * person is in, so whoever follows it joins that room and not an empty one.
 */
async function inviteFromDiscord() {
  const joined = messageRoom.room.value;
  // Someone who was invited into another Activity's room passes its code on.
  let code = joined ? "" : invitedRoom.value;
  if (!code) {
    try {
      code = String(
        (await api("/api/together/invite", "POST", {
          instanceId: String(route.query.instance_id ?? ""),
          ...(joined ? { message: joined.id } : {}),
        }))?.code ?? "",
      );
    } catch { /* The invite still opens MPEG-V, only without a room. */ }
  }
  return workspace.invite(code);
}
const roomName = computed(() => {
  const joined = messageRoom.room.value;
  return joined ? joined.name || (joined.kind === "board" ? "Board" : "Document") : "Shared room";
});
const inviting = ref(false);
async function inviteHere() {
  error.value = "";
  inviting.value = true;
  try {
    if (!connected.value) await connect();
    error.value = await inviteFromDiscord();
  } catch (cause) {
    error.value = (cause as Error).message;
  } finally {
    inviting.value = false;
  }
}
// Outside Discord a room only opens where the server has open rooms switched on.
const openRooms = useOpenRooms();
const roomOffered = computed(() => inDiscord.value || openRooms.open.value);
const roomOpened = ref(false);
const roomFiles = shallowRef<File[]>([]);
async function openRoom(incoming?: File[]) {
  error.value = "";
  try {
    if (inDiscord.value && !connected.value) await connect();
    if (inDiscord.value && !connected.value) return;
    if (incoming) roomFiles.value = incoming;
    if (!inDiscord.value && !messageRoom.room.value && !guest.value) {
      // Which room, and under what name, is asked first.
      choosing.value = true;
      view.value = "room";
      return;
    }
    roomOpened.value = true;
    view.value = "room";
  } catch (cause) {
    error.value = (cause as Error).message;
  }
}
function enterRoom(choice: { room: string; name: string }) {
  keepName(window.localStorage, choice.name);
  lastName.value = choice.name;
  if (guest.value?.room !== choice.room || guest.value.name !== choice.name) {
    // Another room, or another name in the same one: the room is joined afresh.
    if (guest.value) roomFiles.value = [];
    guest.value = choice;
    guestKey.value++;
  }
  choosing.value = false;
  roomOpened.value = true;
  view.value = "room";
  // The address names a private room, so a reload comes back to it.
  const { room: _left, ...rest } = route.query;
  void router.replace({
    query: choice.room === PUBLIC_ROOM ? rest : { ...rest, room: choice.room },
  });
}
function leaveChoosing() {
  choosing.value = false;
  if (!guest.value) view.value = "tools";
}
/** The website's way of asking people in: the room's link, ready to paste. */
async function copyInvite() {
  const link = inviteLink(location.origin, guest.value?.room ?? PUBLIC_ROOM);
  try {
    await navigator.clipboard.writeText(link);
    return guest.value?.room === PUBLIC_ROOM
      ? "Link to the public room copied."
      : "Invite link copied. Anyone with it can join.";
  } catch {
    return `Send people this link: ${link}`;
  }
}
// Someone who arrives through an invite link is asked their name straight away.
watch(() => openRooms.open.value, (open) => {
  if (!open || inDiscord.value || guest.value || !roomId(route.query.room)) return;
  choosing.value = true;
  view.value = "room";
});
const toRoom = (output: LocalResult) =>
  openRoom([new File([output.blob], output.name, { type: output.blob.type })]);
type Whose = "you" | "server";
type ServerTab = "auto" | "look" | "stats";
const whose = ref<Whose>("you");
const serverTab = ref<ServerTab>("auto");
const whoseOptions = computed<[Whose, string][]>(() =>
  guildId.value ? [["you", "You"], ["server", "This server"]] : [["you", "You"]]);
const serverTabs: [ServerTab, string][] = [["auto", "Auto-convert"], ["look", "Look"], ["stats", "Stats"]];
const siteUrl = String(useRuntimeConfig().public.siteUrl || "").replace(/\/+$/, "");
async function openSettings() {
  error.value = "";
  try {
    if (!connected.value) await connect();
    if (connected.value) view.value = "settings";
  } catch (cause) {
    error.value = (cause as Error).message;
  }
}
let controller: AbortController | undefined;
let generation = 0;

const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1048576
      ? `${(bytes / 1024).toFixed(1)} KiB`
      : `${(bytes / 1048576).toFixed(2)} MiB`;
const change = (before: number, after: number) => {
  const percent = Math.round((after / before - 1) * 100);
  return percent === 0 ? "same size" : `${Math.abs(percent)}% ${percent < 0 ? "smaller" : "larger"}`;
};
const total = computed(() => files.value.reduce((sum, file) => sum + file.size, 0));

// Thumbnails for picked images; each address is released when its file leaves the list.
const thumbs = new Map<File, string>();
const thumb = (file: File) => {
  if (!file.type.startsWith("image/") || file.size > 25 * 1024 * 1024) return "";
  if (!thumbs.has(file)) thumbs.set(file, URL.createObjectURL(file));
  return thumbs.get(file)!;
};
watch(files, (current) => {
  for (const [file, url] of thumbs) {
    if (!current.includes(file)) {
      URL.revokeObjectURL(url);
      thumbs.delete(file);
    }
  }
});

// How far the running job is. The job reports as often as it likes; the bar
// repaints twice a second, and the words that are read out change once a second at most.
const progress = shallowRef<{ fraction?: number; parts: string[]; note?: string; left: string }>();
let latest: JobUpdate | undefined, pace: Pace | undefined, shownLeft: number | undefined;
let workAt = 0, spokenAt = 0, ticker: ReturnType<typeof setInterval> | undefined;
function paint() {
  const update = latest;
  if (!update) return;
  const now = Date.now(), working = update.step === "work";
  const speak = now - spokenAt >= 1000;
  if (speak) spokenAt = now;
  if (speak && busy.value) status.value = update.message;
  const fraction = working ? update.fraction : undefined;
  if (speak) shownLeft = fraction === undefined ? undefined : steady(shownLeft, remaining(pace, now));
  const left = shownLeft === undefined ? "" : leftText(shownLeft);
  progress.value = {
    fraction,
    note: update.note,
    left,
    parts: [
      fraction === undefined ? "" : `${Math.floor(fraction * 100)}%`,
      left || (working && workAt ? `${clock((now - workAt) / 1000)} elapsed` : ""),
      update.item ?? "",
    ].filter(Boolean),
  };
}
function report(update: JobUpdate) {
  const stepped = update.step !== latest?.step;
  latest = update;
  if (update.step === "work") {
    workAt ||= Date.now();
    if (update.fraction !== undefined) pace = advance(pace, update.fraction, Date.now());
  }
  // A new step shows at once; the rest waits for the next repaint.
  if (stepped) paint();
}
function startProgress() {
  stopProgress();
  progress.value = { parts: [], left: "" };
  ticker = setInterval(paint, 500);
}
function stopProgress() {
  clearInterval(ticker);
  ticker = latest = pace = shownLeft = undefined;
  workAt = spokenAt = 0;
  progress.value = undefined;
}
function clearOutput() {
  for (const output of outputs.value) URL.revokeObjectURL(output.url);
  if (archive.value) URL.revokeObjectURL(archive.value.url);
  outputs.value = [];
  archive.value = undefined;
  status.value = "";
}
function cancel() {
  generation++;
  controller?.abort();
  busy.value = false;
  packing.value = false;
  stopProgress();
  status.value = "Cancelled.";
}
function resetResult() {
  cancel();
  clearOutput();
  error.value = "";
}
function setFiles(selected: File[]) {
  resetResult();
  const first = files.value[0];
  files.value = [];
  if (!selected.length) return;
  try {
    checkFiles(selected, tool.value, pdfMode.value, archiveMode.value);
    if (selected[0] !== first) {
      // Trim times and page picks belong to the file they were made for.
      start.value = duration.value = 0;
      pages.value = "";
    }
    files.value = selected;
  } catch (cause) {
    error.value = (cause as Error).message;
  }
}
const fits = (list: File[], id: ToolId, pdf: PdfMode, zip: ArchiveMode) => {
  try {
    checkFiles(list, id, pdf, zip);
    return true;
  } catch {
    return false;
  }
};
const readable = (file: File) =>
  file.type.startsWith("text/") || /json|xml|csv|yaml/.test(file.type) ||
  /\.(txt|json|csv|tsv|md|log|xml|ya?ml|ini|toml|html?|css|js|ts|srt|vtt|conf)$/i.test(file.name);
/** The mode in which a tool takes these files, or nothing when it cannot. */
function modeFor(list: File[], id: ToolId) {
  const name = list[0]!.name, suggested = workflowMode(name, id);
  // One PDF is for working on its pages; merging needs several.
  const alone = id === "pdf" && list.length === 1 && /\.pdf$/i.test(name);
  const pdf = alone
    ? (["merge", "images"].includes(pdfMode.value) ? "extract" : pdfMode.value)
    : suggested.pdf;
  return [
    { pdf, zip: suggested.archive },
    { pdf: pdfMode.value, zip: archiveMode.value },
    ...pdfModes.map(([mode]) => ({ pdf: mode, zip: archiveMode.value })),
    ...archiveModes.map(([mode]) => ({ pdf: pdfMode.value, zip: mode })),
  ].find((item) => fits(list, id, item.pdf, item.zip));
}
/** Which tools can work with the picked files. Every tool is open while nothing is picked. */
const usable = computed(() =>
  Object.fromEntries(
    tools.map((item) => [item.id, !files.value.length || Boolean(modeFor(files.value, item.id))]),
  ) as Record<ToolId, boolean>
);
const offPdf = computed(() =>
  files.value.length
    ? pdfModes.map(([mode]) => mode).filter((mode) => !fits(files.value, "pdf", mode, archiveMode.value))
    : []
);
const offArchive = computed(() =>
  files.value.length
    ? archiveModes.map(([mode]) => mode).filter((mode) => !fits(files.value, "zip", pdfMode.value, mode))
    : []
);
// Anything can be turned into Base64, but only text can be reformatted.
const offText = computed(() =>
  files.value.length && !files.value.every(readable)
    ? textModes.map(([mode]) => mode).filter((mode) => mode !== "base64-encode")
    : []
);
function textModeFor(file: File): TextMode {
  if (!readable(file)) return "base64-encode";
  if (/\.(base64|b64)(\.txt)?$/i.test(file.name)) return "base64-decode";
  if (/\.csv$/i.test(file.name)) return textMode.value.startsWith("csv-") ? textMode.value : "csv-json";
  if (/\.tsv$/i.test(file.name)) return textMode.value.startsWith("tsv-") ? textMode.value : "tsv-json";
  if (/\.json$/i.test(file.name)) return textMode.value.startsWith("json-") ? textMode.value : "json-format";
  return /^(lines-|base64-decode)/.test(textMode.value) ? textMode.value : "lines-sort";
}
/** The tool and mode that take these files: the open tool when it can, else the best match. */
function detect(list: File[]) {
  const name = list[0]!.name;
  const order = [
    tool.value,
    // Sound becomes a video first here; changing its format is the second guess.
    ...(audioExtensions.test(name) ? ["audio" as const] : []),
    ...nextTools(name).map((item) => item.id),
    ...tools.map((item) => item.id),
  ];
  for (const id of order) {
    const mode = modeFor(list, id);
    if (mode) return { id, ...mode };
  }
}
async function addFiles(incoming: File[]) {
  if (!incoming.length || locked.value) return;
  // A board saved from a shared room opens there again, not as a file to convert.
  const { boards, rest } = roomBoards(incoming);
  if (boards.length && roomOffered.value) {
    await openRoom(boards);
    if (!rest.length) return;
    incoming = rest;
  } else view.value = "tools";
  if (files.value.length && multiple.value) {
    const joined = [...files.value, ...incoming];
    if (fits(joined, tool.value, pdfMode.value, archiveMode.value)) {
      setFiles(joined);
      return;
    }
  }
  const match = detect(incoming);
  if (!match) {
    setFiles(incoming);
    return;
  }
  tool.value = match.id;
  if (match.id === "pdf") pdfMode.value = match.pdf;
  if (match.id === "zip") archiveMode.value = match.zip;
  if (match.id === "text") textMode.value = textModeFor(incoming[0]!);
  // Let the tool watchers clear old results before these files are set.
  await nextTick();
  setFiles(incoming);
}
function browse() {
  if (fileInput.value) {
    fileInput.value.value = "";
    fileInput.value.click();
  }
}
function reorder(index: number, direction: number) {
  const next = [...files.value];
  [next[index], next[index + direction]] = [
    next[index + direction]!,
    next[index]!,
  ];
  resetResult();
  files.value = next;
}
function remove(index: number) {
  resetResult();
  files.value = files.value.filter((_, item) => item !== index);
}
// Opening another tool keeps the files and puts the tool in the mode that takes them.
watch(tool, (id) => {
  const list = files.value;
  if (!list.length) return;
  const mode = modeFor(list, id);
  if (mode && id === "pdf") pdfMode.value = mode.pdf;
  if (mode && id === "zip") archiveMode.value = mode.zip;
  if (id === "text") textMode.value = textModeFor(list[0]!);
});
watch([tool, pdfMode, archiveMode, textMode], () => {
  resetResult();
  if (files.value.length && !fits(files.value, tool.value, pdfMode.value, archiveMode.value)) {
    files.value = [];
  }
});
watch(files, (list) => {
  for (const file of [...edits.keys()]) if (!list.includes(file)) edits.delete(file);
  if (!current.value || !list.includes(current.value)) current.value = list[0];
  if (!list.length) releaseBitmap();
  if (list[0] !== typedFile) {
    typedFile = undefined;
    // A small text file opens in the box, where it can be edited.
    const file = list[0];
    if (tool.value === "text" && file && list.length === 1 && readable(file) && file.size <= 1024 * 1024) {
      void file.text().then((text) => {
        if (files.value[0] !== file) return;
        typedFile = file;
        typed.value = text;
      });
    } else typed.value = "";
  }
});
watch(typed, async (value) => {
  if (!instant.value || (typedFile && value === await typedFile.text())) return;
  if (!value) {
    if (files.value[0] === typedFile) setFiles([]);
    return;
  }
  const known = typedFile && counted.has(typedFile);
  typedFile = new File([value], typedFile?.name ?? "text.txt", { type: "text/plain" });
  // Typing on is still the same piece of text.
  if (known) counted.add(typedFile);
  // The last result stays in place until the next one is ready, so the page does not jump while typing.
  cancel();
  status.value = error.value = "";
  files.value = [typedFile];
});
watch(() => [...edits.values()], resetResult);

// The image tool shows what the open picture will come out as, as its settings change.
const estimate = shallowRef<{ bytes: number; width: number; height: number }>();
let estimateTimer: ReturnType<typeof setTimeout> | undefined, estimateRun = 0;
watch(
  [tool, current, () => current.value && edits.get(current.value), imageFormat, imageEdge, imageQuality],
  () => {
    clearTimeout(estimateTimer);
    const run = ++estimateRun;
    if (tool.value !== "image" || !current.value) {
      estimate.value = undefined;
      return;
    }
    estimateTimer = setTimeout(async () => {
      const file = current.value;
      if (!file || busy.value) return;
      try {
        const result = await convertImage(
          file,
          imageFormat.value,
          imageEdge.value,
          imageQuality.value,
          edits.get(file) ?? blankEdit(),
          await heldBitmap(file),
        );
        if (run === estimateRun) {
          estimate.value = { bytes: result.blob.size, width: result.width, height: result.height };
        }
      } catch {
        if (run === estimateRun) estimate.value = undefined;
      }
    }, 350);
  },
);

// Text and checksum results are quick enough to follow every change.
const instant = computed(() => tool.value === "text" || tool.value === "hash");

// How long the job will probably take here, from what is known before it starts.
const device = shallowRef<Device>({});
const speeds = shallowRef<Speeds>({});
const clip = shallowRef<{ file: File; facts: ClipFacts }>();
const pdfFacts = shallowRef<{ file: File; facts: PdfFacts }>();
watch([files, media], async () => {
  const file = files.value[0];
  if (!file || !media.value || clip.value?.file === file) return;
  const facts = await probeMedia(file);
  if (files.value[0] === file) clip.value = { file, facts };
});
watch([files, tool, pdfMode], async () => {
  const file = files.value[0];
  if (!file || tool.value !== "pdf" || !["render", "text"].includes(pdfMode.value) || pdfFacts.value?.file === file) return;
  const facts = await probePdf(file);
  if (facts && files.value[0] === file) pdfFacts.value = { file, facts };
});
const job = computed<Job | undefined>(() => {
  const file = files.value[0];
  if (!file || instant.value) return;
  const seen = clip.value?.file === file ? clip.value.facts : undefined;
  const [width, height] = videoSizes[audioVideo.value.size];
  return jobFor({
    tool: tool.value,
    pdfMode: pdfMode.value,
    archiveMode: archiveMode.value,
    sizes: files.value.map((item) => item.size),
    imageFormat: imageFormat.value,
    media: {
      audioFormat: audioFormat.value,
      videoFormat: videoFormat.value,
      maxEdge: videoEdge.value,
      start: start.value,
      duration: duration.value,
      normalize: normalize.value,
    },
    // A file the browser cannot open to measure is sized up from its bytes, once the look at it is over.
    clip: seen && { ...seen, duration: seen.duration ?? guessSeconds(file.name, file.size) },
    look: { width, height, fps: audioVideo.value.fps },
    pdf: {
      pages: pages.value,
      ...(pdfFacts.value?.file === file ? pdfFacts.value.facts : {}),
      dpi: pdfDpi.value,
      format: pdfFormat.value,
    },
  });
});
const outlook = computed(() => forecast(job.value && estimateSeconds(job.value, speeds.value, device.value)));
const heavy = computed(() => {
  const file = files.value[0];
  if (!file || instant.value) return false;
  const seen = clip.value?.file === file ? clip.value.facts : undefined;
  return strained(total.value, tool.value, device.value, (seen?.width ?? 0) * (seen?.height ?? 0));
});

let instantTimer: ReturnType<typeof setTimeout> | undefined, quiet = false;
watch([files, tool, textMode, spreadsheetSafe, hashAlgorithm, expectedHash], () => {
  clearTimeout(instantTimer);
  if (!instant.value || !files.value.length) return;
  instantTimer = setTimeout(() => {
    if (!instant.value || !files.value.length || locked.value) return;
    quiet = true;
    void convert();
  }, 250);
});
watch(
  [
    imageFormat,
    imageEdge,
    imageQuality,
    audioFormat,
    videoFormat,
    bitrate,
    videoEdge,
    videoQuality,
    start,
    duration,
    pages,
    pdfFormat,
    pdfDpi,
    pdfRotation,
    spreadsheetSafe,
    hashAlgorithm,
    expectedHash,
    mute,
    normalize,
  ],
  resetResult,
);
watch(audioVideo, () => { if (tool.value === "audio") resetResult(); }, { deep: true });
watch(
  () => route.query.tool,
  (value) => {
    const wanted = tools.find((item) => item.id === value)?.id;
    if (wanted) tool.value = wanted;
  },
);
watch(outputs, async (list) => {
  // Results that follow typing must not pull the page away from the text box.
  if (!list.length || quiet) return;
  await nextTick();
  results.value?.scrollIntoView({ block: "nearest", behavior: "smooth" });
});

async function convert() {
  if (!files.value.length || locked.value) return;
  if (!instant.value) quiet = false;
  // A live tool swaps its result when the new one is ready, instead of emptying the page first.
  const replaced = instant.value ? outputs.value : [];
  if (!instant.value) clearOutput();
  error.value = "";
  busy.value = true;
  const current = ++generation;
  const began = Date.now();
  const operation = new AbortController();
  controller = operation;
  const sources = [...files.value];
  // Quick tools show no progress; the rest are timed, to make the next estimate better.
  const timed = instant.value ? undefined : job.value;
  if (!instant.value) startProgress();
  try {
    const result = await convertLocalFiles(
      sources,
      {
        tool: tool.value,
        imageFormat: imageFormat.value,
        imageEdge: imageEdge.value,
        imageQuality: imageQuality.value,
        pdfMode: pdfMode.value,
        pages: pages.value,
        imageEdits: sources.map((file) => edits.get(file)),
        pdfFormat: pdfFormat.value,
        pdfDpi: pdfDpi.value,
        pdfRotation: pdfRotation.value,
        archiveMode: archiveMode.value,
        textMode: textMode.value,
        spreadsheetSafe: spreadsheetSafe.value,
        hashAlgorithm: hashAlgorithm.value,
        expectedHash: expectedHash.value,
        media: {
          kind: tool.value as "audio" | "audio-format" | "video",
          audioFormat: audioFormat.value,
          videoFormat: videoFormat.value,
          bitrate: bitrate.value,
          maxEdge: videoEdge.value,
          quality: videoQuality.value,
          start: start.value,
          duration: duration.value,
          mute: mute.value,
          normalize: normalize.value,
          audioVideo: audioVideo.value,
        },
      },
      operation.signal,
      (update) => {
        if (current !== generation) return;
        if (instant.value) status.value = update.message;
        else report(update);
      },
    );
    if (current !== generation) return;
    if (timed && workAt) {
      speeds.value = learn(speeds.value, timed, (Date.now() - workAt) / 1000);
      writeSpeeds(localStorage, speeds.value);
    }
    const lead = sources[0]!;
    if (!instant.value || !counted.has(lead)) {
      counted.add(lead);
      const seen = clip.value?.file === lead ? clip.value.facts : undefined;
      // The tool, the kind of file, sizes and timings. No name and nothing of the content.
      void usage.report({
        tool: tool.value,
        format: fileFormat(lead.name),
        inputSize: sources.reduce((sum, file) => sum + file.size, 0),
        outputSize: result.reduce((sum, output) => sum + output.blob.size, 0),
        milliseconds: Date.now() - began,
        ...(media.value && seen?.duration
          ? { duration: clipLength(seen.duration, start.value, duration.value) }
          : {}),
      });
    }
    // A size comparison only means something when the output is the same kind of file as its input.
    const comparable =
      ["image", "audio-format"].includes(tool.value) ||
      (tool.value === "video" && !frame.value) ||
      (tool.value === "zip" && archiveMode.value !== "extract");
    const combined = sources.reduce((sum, file) => sum + file.size, 0);
    outputs.value = result.map((output, index) => ({
      ...output,
      url: URL.createObjectURL(output.blob),
      before: !comparable
        ? undefined
        : result.length === sources.length
          ? sources[index]!.size
          : result.length === 1
            ? combined
            : undefined,
    }));
    for (const old of replaced) URL.revokeObjectURL(old.url);
    if (replaced.length && archive.value) {
      URL.revokeObjectURL(archive.value.url);
      archive.value = undefined;
    }
    status.value = "";
  } catch (cause) {
    if (current === generation) {
      clearOutput();
      error.value =
        cause instanceof Error
          ? cause.message
          : "Could not convert these files.";
      status.value = "";
    }
  } finally {
    if (current === generation) {
      busy.value = false;
      stopProgress();
    }
  }
}
function save(url: string, name: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
}
async function downloadAll() {
  if (archive.value) return save(archive.value.url, archive.value.name);
  const current = ++generation;
  const operation = new AbortController();
  controller = operation;
  packing.value = true;
  error.value = "";
  startProgress();
  try {
    const result = await zipResults(outputs.value, operation.signal, (fraction) => {
      if (current === generation) report({ step: "work", message: "", fraction });
    });
    if (current !== generation) return;
    archive.value = { ...result, url: URL.createObjectURL(result.blob) };
    save(archive.value.url, archive.value.name);
  } catch (cause) {
    if (current === generation) error.value = (cause as Error).message;
  } finally {
    if (current === generation) {
      packing.value = false;
      stopProgress();
    }
  }
}
async function copy(output: Output) {
  try {
    await navigator.clipboard.writeText(await output.blob.text());
    copied.value = output.url;
    setTimeout(() => {
      if (copied.value === output.url) copied.value = "";
    }, 1600);
  } catch {
    error.value = "Copying is blocked here. Download the file instead.";
  }
}
/** Collects files sent here with "Open in MPEG-V" in Discord. They can be collected once. */
async function openInbox() {
  if (!connected.value) return;
  try {
    const arrived = await inbox.receive();
    if (!arrived) return;
    // The message was about a page of ours, such as a file request: show that.
    if (arrived.page && !arrived.files.length) {
      await navigateTo(arrived.page);
      return;
    }
    if (arrived.files.length) await addFiles(arrived.files);
    const notes = [
      arrived.failed.length ? `Could not fetch ${arrived.failed.join(", ")}.` : "",
      arrived.skipped
        ? `${arrived.skipped} ${arrived.skipped === 1 ? "file was" : "files were"} too large or over the limit of 10.`
        : "",
    ].filter(Boolean);
    if (notes.length) error.value = notes.join(" ");
  } catch (cause) {
    error.value = (cause as Error).message;
  }
}
async function connectDiscord() {
  error.value = "";
  try {
    await connect();
    await openInbox();
  } catch (cause) {
    error.value = (cause as Error).message;
  }
}
async function continueWith(output: LocalResult, target: string) {
  if (!nextTools(output.name).some((item) => item.id === target)) return;
  const next = new File([output.blob], output.name, { type: output.blob.type });
  const mode = workflowMode(output.name, target as ToolId);
  tool.value = target as ToolId;
  if (target === "pdf") {
    pdfMode.value = mode.pdf;
    pages.value = "";
  }
  if (target === "zip") archiveMode.value = mode.archive;
  if (target === "text") textMode.value = textModeFor(next);
  // Let tool watchers clear old results before selecting this in-memory file.
  await nextTick();
  setFiles([next]);
}
// What Discord's share dialog takes, and what one message may carry in this
// channel: more in a boosted server, which is asked once connected.
const shareLimit = 10 * 1024 * 1024;
const sendLimit = ref(shareLimit);
watch(connected, async (now) => {
  if (now) sendLimit.value = await workspace.sendLimit();
}, { immediate: true });
const shareable = (blob: Blob) =>
  ["image/png", "image/jpeg", "image/webp", "video/mp4"].includes(blob.type) &&
  blob.size <= shareLimit;
const sending = ref("");
const sent = shallowReactive(new Set<string>());
async function shareResult(output: LocalResult) {
  error.value = "";
  try {
    await share(output.blob);
    status.value = "Pick where to post it in Discord.";
  } catch (cause) {
    error.value = (cause as Error).message;
  }
}
// Posts the file in the channel the Activity is open in. Where the bot cannot
// post, Discord's own share dialog takes over for the types it accepts.
async function sendResult(output: Output) {
  error.value = "";
  sending.value = output.url;
  try {
    const answer = await send(output.blob, output.name);
    if (answer.sent) {
      sent.add(output.url);
      status.value = "Sent to this channel.";
    } else if (shareable(output.blob)) {
      await shareResult(output);
    } else {
      error.value = "MPEG-V cannot post in this chat. Download the file and attach it yourself.";
    }
  } catch (cause) {
    error.value = (cause as Error).message;
  } finally {
    sending.value = "";
  }
}
const textual = (output: Output) =>
  (Boolean(output.preview) || showsAsText(output.name, output.blob.type)) && output.blob.size <= 4 * 1024 * 1024;
// A single result is shown straight away; with several, each is opened when asked for.
const viewing = ref(new Set<string>());
const viewed = (output: Output) => outputs.value.length === 1 || viewing.value.has(output.url);
function toggleViewed(output: Output) {
  const next = new Set(viewing.value);
  if (!next.delete(output.url)) next.add(output.url);
  viewing.value = next;
}
// Text can be typed in for a checksum as well, once asked for.
const typingHere = ref(false);
watch(tool, () => {
  typingHere.value = false;
});
// These are asked on every draw rather than kept, as the typed file is swapped without notice.
const entry = () =>
  (tool.value === "text" && (!files.value.length || files.value[0] === typedFile)) ||
  (tool.value === "hash" && (files.value.length ? files.value[0] === typedFile : typingHere.value));
/** A text file that is being worked on as a file, and can be read above the list. */
function reading() {
  const file = files.value[0];
  return instant.value && !entry() && files.value.length === 1 && file && showsAsText(file.name, file.type)
    ? file
    : undefined;
}

// Files can be dropped anywhere on the page, or pasted.
let depth = 0;
const carriesFiles = (event: DragEvent) =>
  Boolean(event.dataTransfer?.types.includes("Files"));
function dragEnter(event: DragEvent) {
  // The shared room takes dropped and pasted files itself.
  if (!carriesFiles(event) || view.value === "room") return;
  depth++;
  dragging.value = true;
}
function dragOver(event: DragEvent) {
  if (carriesFiles(event)) event.preventDefault();
}
function dragLeave(event: DragEvent) {
  if (!carriesFiles(event)) return;
  depth = Math.max(0, depth - 1);
  if (!depth) dragging.value = false;
}
function drop(event: DragEvent) {
  if (!carriesFiles(event) || view.value === "room") return;
  event.preventDefault();
  depth = 0;
  dragging.value = false;
  void addFiles(Array.from(event.dataTransfer?.files ?? []));
}
function paste(event: ClipboardEvent) {
  const pasted = Array.from(event.clipboardData?.files ?? []);
  if (!pasted.length || view.value === "room") return;
  event.preventDefault();
  void addFiles(pasted);
}
const listeners = [
  ["dragenter", dragEnter],
  ["dragover", dragOver],
  ["dragleave", dragLeave],
  ["drop", drop],
  ["paste", paste],
] as [string, EventListener][];

onMounted(() => {
  restore();
  device.value = thisDevice();
  lastName.value = keptName(window.localStorage);
  try {
    speeds.value = readSpeeds(localStorage);
  } catch {
    // Storage can be unavailable, for example in a private window.
  }
  for (const [name, handler] of listeners) window.addEventListener(name, handler);
  inDiscord.value = Boolean(props.embedded && route.query.frame_id);
  if (!inDiscord.value) void openRooms.ask();
  if (inDiscord.value && useRuntimeConfig().public.discordClientId) {
    // Connecting on launch is what lets files sent from a message arrive.
    void prepare().then(connectDiscord).catch((cause) => {
      error.value = (cause as Error).message;
    });
  }
});
onBeforeUnmount(() => {
  for (const [name, handler] of listeners) window.removeEventListener(name, handler);
  cancel();
  clearOutput();
  for (const url of thumbs.values()) URL.revokeObjectURL(url);
  clearTimeout(estimateTimer);
  clearTimeout(instantTimer);
  clearInterval(ticker);
  releaseBitmap();
});
</script>
<template>
  <section class="toolbox" :class="{ dragging }" aria-label="File tools">
    <div v-if="embedded || roomOffered" class="toolbox-bar">
      <img v-if="embedded" src="/logo.svg" width="108" height="30" alt="MPEG-V" />
      <span v-if="connected" class="connection">Connected</span>
      <button
        v-if="inDiscord && !connected"
        class="button button-quiet"
        :disabled="connecting || busy"
        @click="connectDiscord"
      >
        {{ connecting ? "Connecting…" : "Connect to share" }}
      </button>
      <button
        v-if="roomOffered"
        class="button button-quiet room-entry"
        :disabled="connecting"
        @click="view === 'room' ? (view = 'tools') : openRoom()"
      >
        {{ view === "room" ? "Back to tools" : roomName }}
      </button>
      <button
        v-if="!inDiscord && guest && view === 'room' && !choosing"
        class="button button-quiet"
        @click="choosing = true"
      >
        Switch room
      </button>
      <button
        v-if="inDiscord"
        class="button button-quiet"
        :disabled="connecting || inviting"
        @click="inviteHere"
      >
        Invite
      </button>
      <button
        v-if="inDiscord"
        class="button button-quiet"
        :disabled="connecting || locked"
        @click="view === 'settings' ? (view = 'tools') : openSettings()"
      >
        {{ view === "settings" ? "Back to tools" : "Settings" }}
      </button>
    </div>
    <div v-if="view === 'settings'" class="toolbox-settings">
      <template v-if="connected">
        <div class="picker-row">
          <UiSegment v-model="whose" label="Whose settings" :options="whoseOptions" />
          <UiSegment v-if="whose === 'server' && guildId" v-model="serverTab" label="Server settings" :options="serverTabs" />
        </div>
        <template v-if="whose === 'you' || !guildId">
          <LookSettings scope="user" :guild-id="guildId || undefined" :request="api" />
          <StatsOptions scope="user" :request="api" />
        </template>
        <ChannelSettings
          v-else-if="serverTab === 'auto'"
          :guild-id="guildId"
          :current-channel-id="channelId"
          :request="api"
        />
        <LookSettings v-else-if="serverTab === 'look'" scope="guild" :guild-id="guildId" :request="api" />
        <StatsOptions v-else scope="guild" :guild-id="guildId" :request="api" :origin="siteUrl || undefined" />
      </template>
      <p v-if="error" class="message error" role="alert">{{ error }}</p>
    </div>
    <div v-if="roomOpened || choosing" v-show="view === 'room'" class="toolbox-room">
      <TogetherEntry
        v-if="choosing"
        :name="guest?.name ?? lastName"
        :linked="linkedRoom"
        :current="guest?.room"
        @enter="enterRoom"
        @cancel="leaveChoosing"
      />
      <!-- The room stays connected behind the entry panel while someone thinks about changing rooms. -->
      <div v-if="roomOpened" v-show="!choosing" class="toolbox-room-live">
        <LazyTogetherRoom
          :key="`${messageRoom.room.value?.id ?? ''}:${messageRoom.opening.value}:${guestKey}`"
          :ticket="roomTicket"
          :send="inDiscord ? send : undefined"
          :send-limit="inDiscord ? workspace.sendLimit : undefined"
          :files="roomFiles"
          :invite="inDiscord ? inviteFromDiscord : guest ? copyInvite : undefined"
          :reopened="messageRoom.reopened.value"
          @reset="messageRoom.reset()"
        />
      </div>
    </div>
    <Tabs.Root v-show="view === 'tools'" v-model="tool" class="tool-tabs">
      <Tabs.List class="tool-list" aria-label="Tool">
        <Tabs.Trigger
          v-for="item in tools"
          :key="item.id"
          class="tool-tab"
          :value="item.id"
          :disabled="locked || !usable[item.id]"
          :title="usable[item.id] ? undefined : files.length === 1 ? 'Not for this file' : 'Not for these files'"
        >
          {{ tabNames[item.id] }}
        </Tabs.Trigger>
        <Tabs.Indicator class="tool-indicator" />
      </Tabs.List>
      <Tabs.Content :value="tool" class="tool-body" :aria-busy="busy || packing">
        <div class="stage">
          <input
            ref="fileInput"
            class="sr-only"
            type="file"
            tabindex="-1"
            aria-hidden="true"
            multiple
            @change="addFiles(Array.from(($event.target as HTMLInputElement).files ?? []))"
          />
          <div v-if="entry()" class="text-entry">
            <UiTextPane
              v-model="typed"
              label="Text to work on"
              placeholder="Paste or type text here, or drop a file"
              :disabled="busy && !instant"
            >
              <template #empty>{{ accepts }}</template>
              <button class="button button-quiet" :disabled="locked" @click="browse"><Upload aria-hidden="true" />Open a file</button>
              <button v-if="typed" class="button button-quiet" :disabled="locked" @click="typed = ''">Clear</button>
            </UiTextPane>
          </div>
          <template v-else-if="!files.length">
            <button type="button" class="drop" :disabled="locked" @click="browse">
              <Upload aria-hidden="true" />
              <strong>{{ multiple ? "Drop files here" : "Drop a file here" }}</strong>
              <span>or click to browse, or paste</span>
              <code>{{ accepts }}</code>
            </button>
            <div v-if="tool === 'hash'" class="stage-foot">
              <span>Text has a checksum too.</span>
              <button class="button button-quiet" :disabled="locked" @click="typingHere = true">Type text instead</button>
            </div>
          </template>
          <template v-else>
            <ImageEditor
              v-if="tool === 'image' && current"
              :key="idOf(current)"
              v-model="currentEdit"
              :file="current"
              :disabled="locked"
              @failed="error = $event"
            />
            <MediaTrim
              v-else-if="media"
              :key="`${tool}:${idOf(files[0]!)}`"
              v-model:start="start"
              v-model:duration="duration"
              :file="files[0]!"
              :frame="frame"
              :look="tool === 'audio' ? audioVideo : undefined"
              :disabled="locked"
            />
            <PdfPages
              v-else-if="tool === 'pdf' && !['merge', 'images'].includes(pdfMode)"
              :key="idOf(files[0]!)"
              v-model="pages"
              :file="files[0]!"
              :ordered="pdfMode === 'extract'"
              :rotation="pdfMode === 'rotate' ? pdfRotation : 0"
              :disabled="locked"
            />
            <TextPreview v-else-if="reading()" :key="idOf(files[0]!)" :blob="files[0]!" :name="files[0]!.name" />
            <ol
              class="file-list"
              :class="{ under: tool === 'image' || media || reading() || (tool === 'pdf' && !['merge', 'images'].includes(pdfMode)) }"
              aria-label="Files, in output order"
            >
              <li v-for="(file, index) in files" :key="idOf(file)" :class="{ current: tool === 'image' && files.length > 1 && file === current }">
                <img v-if="thumb(file)" :src="thumb(file)" alt="" loading="lazy" />
                <span v-else class="file-kind" aria-hidden="true">{{
                  file.name.includes(".") ? file.name.split(".").pop()!.slice(0, 4) : "file"
                }}</span>
                <button
                  v-if="tool === 'image' && files.length > 1"
                  type="button"
                  class="file-name file-pick"
                  :aria-current="file === current"
                  :disabled="locked"
                  @click="current = file"
                >
                  {{ file.name }}<small v-if="edits.has(file) && !isBlank(edits.get(file)!)">Edited</small>
                </button>
                <span v-else class="file-name">{{ file.name }}</span>
                <span class="file-size">{{ size(file.size) }}</span>
                <span class="file-actions">
                  <button
                    v-if="multiple && files.length > 1"
                    class="icon-button"
                    :aria-label="`Move ${file.name} up`"
                    :disabled="index === 0 || locked"
                    @click="reorder(index, -1)"
                  >
                    <ArrowUp aria-hidden="true" />
                  </button>
                  <button
                    v-if="multiple && files.length > 1"
                    class="icon-button"
                    :aria-label="`Move ${file.name} down`"
                    :disabled="index === files.length - 1 || locked"
                    @click="reorder(index, 1)"
                  >
                    <ArrowDown aria-hidden="true" />
                  </button>
                  <button
                    class="icon-button"
                    :aria-label="`Remove ${file.name}`"
                    :disabled="locked"
                    @click="remove(index)"
                  >
                    <X aria-hidden="true" />
                  </button>
                </span>
              </li>
            </ol>
            <div class="stage-foot">
              <span>{{ files.length }} {{ files.length === 1 ? "file" : "files" }}, {{ size(total) }}</span>
              <button class="button button-quiet" :disabled="locked" @click="browse">
                <Plus aria-hidden="true" />{{ multiple ? "Add files" : "Replace" }}
              </button>
              <button class="button button-quiet" :disabled="locked" @click="setFiles([])">
                {{ files.length > 1 ? "Clear" : "Close" }}
              </button>
            </div>
          </template>
        </div>

        <div class="options">
          <fieldset v-if="tool === 'image'" :disabled="locked">
            <legend class="sr-only">Image options</legend>
            <div class="row"><span>Format</span><UiSegment v-model="imageFormat" label="Format" :options="imageFormats" /></div>
            <div class="row"><span>Size</span><UiSelect v-model="imageEdge" label="Longest edge" :options="imageEdges" /></div>
            <div v-if="imageFormat !== 'image/png'" class="row"><span>Quality</span><UiSlider v-model="imageQuality" label="Quality" :min="10" :max="100" unit="%" :reset="82" /></div>
            <div v-if="current" class="row">
              <span>Result</span>
              <output class="estimate">
                <template v-if="estimate">{{ estimate.width }} × {{ estimate.height }} · {{ size(estimate.bytes) }} · {{ change(current.size, estimate.bytes) }}</template>
                <template v-else>Measuring…</template>
              </output>
            </div>
          </fieldset>

          <AudioVideoSettings
            v-show="tool === 'audio'"
            v-model="audioVideo"
            :connected="connected"
            :guild-id="guildId"
            :request="preferences"
            :disabled="locked"
            :plain="files.length > 0"
          />

          <fieldset v-if="media" :disabled="locked">
            <legend class="sr-only">Media options</legend>
            <div v-if="tool === 'audio-format'" class="row"><span>Format</span><UiSegment v-model="audioFormat" label="Format" :options="audioFormats" /></div>
            <template v-if="tool === 'video'">
              <div class="row"><span>Format</span><UiSegment v-model="videoFormat" label="Format" :options="videoFormats" /></div>
              <div v-if="videoFormat !== 'gif'" class="row"><span>Size</span><UiSegment v-model="videoEdge" label="Longest edge" :options="videoEdges" /></div>
              <div v-if="!frame && videoFormat !== 'gif'" class="row"><span>Quality</span><UiSegment v-model="videoQuality" label="Quality" :options="videoQualities" /></div>
            </template>
            <div v-if="lossyAudio" class="row"><span>Bitrate</span><UiSegment v-model="bitrate" label="Audio bitrate in kbps" :options="bitrates" /><small>kbps</small></div>
            <div class="row"><span>{{ frame ? "At" : "Start" }}</span><UiNumber v-model="start" label="Start in seconds" :step="0.1" unit="s" /></div>
            <div v-if="!frame" class="row"><span>Length</span><UiNumber v-model="duration" label="Length in seconds" :step="0.1" unit="s" /><small>0 = to the end</small></div>
            <div v-if="tool === 'video' && !frame && videoFormat !== 'gif'" class="row"><span>Sound</span><UiSwitch v-model="mute">Remove audio</UiSwitch></div>
            <div v-if="tool === 'audio-format'" class="row"><span>Loudness</span><UiSwitch v-model="normalize">Normalize</UiSwitch></div>
          </fieldset>

          <fieldset v-if="tool === 'pdf'" :disabled="locked">
            <legend class="sr-only">PDF options</legend>
            <div class="row"><span>Action</span><UiSelect v-model="pdfMode" label="Action" :options="pdfModes" :off="offPdf" /></div>
            <div v-if="!['merge', 'images'].includes(pdfMode)" class="row">
              <span>Pages</span>
              <input v-model="pages" class="text-input" type="text" aria-label="Pages" placeholder="All, or 1-3, 5, 8" />
            </div>
            <template v-if="pdfMode === 'render'">
              <div class="row"><span>Format</span><UiSegment v-model="pdfFormat" label="Format" :options="pdfFormats" /></div>
              <div class="row"><span>DPI</span><UiSegment v-model="pdfDpi" label="Resolution in DPI" :options="pdfDpis" /></div>
            </template>
            <div v-if="pdfMode === 'rotate'" class="row"><span>Rotate</span><UiSegment v-model="pdfRotation" label="Rotate clockwise" :options="quarterTurns.slice(1)" /></div>
          </fieldset>

          <fieldset v-if="tool === 'zip'" :disabled="locked">
            <legend class="sr-only">Archive options</legend>
            <div class="row"><span>Action</span><UiSegment v-model="archiveMode" label="Action" :options="archiveModes" :off="offArchive" /></div>
          </fieldset>

          <fieldset v-if="tool === 'text'" :disabled="locked">
            <legend class="sr-only">Text options</legend>
            <div class="row"><span>Action</span><UiSelect v-model="textMode" label="Action" :options="textModes" :off="offText" /></div>
            <div v-if="textMode === 'json-csv' || textMode === 'json-tsv'" class="row">
              <span>Formulas</span><UiSwitch v-model="spreadsheetSafe">Stop cells running as formulas</UiSwitch>
            </div>
          </fieldset>

          <fieldset v-if="tool === 'hash'" :disabled="locked">
            <legend class="sr-only">Checksum options</legend>
            <div class="row"><span>Algorithm</span><UiSegment v-model="hashAlgorithm" label="Algorithm" :options="hashAlgorithms" /></div>
            <div class="row">
              <span>Compare</span>
              <input v-model="expectedHash" class="text-input mono" type="text" aria-label="Expected checksum" autocomplete="off" spellcheck="false" placeholder="Paste a checksum to check one file" />
            </div>
          </fieldset>

          <ul class="limits">
            <li v-for="line in hints" :key="line">{{ line }}</li>
          </ul>

          <div class="run">
            <template v-if="!instant">
              <button
                v-if="!busy"
                class="button button-primary"
                :disabled="!files.length || locked"
                :aria-describedby="outlook ? `${uid}-outlook` : undefined"
                @click="convert"
              >
                {{ actionLabel }}
              </button>
              <button v-else class="button" @click="cancel">Cancel</button>
            </template>
            <span v-if="outlook && !locked" :id="`${uid}-outlook`" class="run-estimate">{{ outlook.text }}</span>
            <span class="run-status" role="status" aria-live="polite">{{
              inbox.receiving.value
                ? `Fetching from Discord… ${inbox.progress.value.done}/${inbox.progress.value.total}`
                : busy ? status || "Working…" : status
            }}</span>
          </div>
          <p v-if="!locked && (outlook?.long || heavy)" class="run-note">
            <template v-if="outlook?.long">This depends on your device and the settings, and the tab needs to stay open while it runs. </template>
            <template v-if="heavy">This is a lot for this device to hold in memory. It may be slow or stop part way, but you can try.</template>
          </p>
          <template v-if="(busy && !instant) || packing">
            <progress
              v-if="progress?.fraction !== undefined"
              class="progress"
              max="1"
              :value="progress.fraction"
              aria-label="Processing files"
            />
            <progress v-else class="progress" aria-label="Processing files" />
            <p v-if="progress?.parts.length" class="progress-detail" aria-hidden="true">
              <span v-for="part in progress.parts" :key="part">{{ part }}</span>
            </p>
            <p v-if="progress?.note" class="run-note">{{ progress.note }}</p>
            <span class="sr-only" role="status" aria-live="polite">{{ progress?.left }}</span>
          </template>
          <p v-if="error" class="message error" role="alert">{{ error }}</p>
          <SongMatch
            v-if="media && files.length === 1"
            :key="idOf(files[0]!)"
            class="options-extra"
            :file="files[0]!"
            :upload="inDiscord ? workspace.upload : undefined"
            @connect="workspace.connect()"
          />
        </div>

        <div v-if="outputs.length" ref="results" class="results">
          <div class="results-head">
            <h2>{{ outputs.length === 1 ? "Result" : `${outputs.length} results` }}</h2>
            <button v-if="outputs.length > 1" class="button" :disabled="locked" @click="downloadAll">
              <Download aria-hidden="true" />{{ packing ? "Packing…" : "Download all (.zip)" }}
            </button>
          </div>
          <article v-for="(output, index) in outputs" :key="instant ? index : output.url" class="result">
            <img v-if="output.blob.type.startsWith('image/')" class="result-media" :src="output.url" :alt="output.name" loading="lazy" />
            <video v-else-if="output.blob.type.startsWith('video/')" class="result-media" :src="output.url" controls playsinline preload="metadata" />
            <div class="result-main">
              <strong>{{ output.name }}</strong>
              <span class="result-meta">
                <template v-if="output.before">{{ size(output.before) }} → </template>{{ size(output.blob.size) }}
                <template v-if="output.before"> · {{ change(output.before, output.blob.size) }}</template>
                <template v-if="output.detail"> · {{ output.detail }}</template>
              </span>
              <audio v-if="output.blob.type.startsWith('audio/')" :src="output.url" controls preload="metadata" />
              <span v-if="connected && output.blob.size > sendLimit" class="result-meta">Too large to send to chat. The limit here is {{ size(sendLimit) }}.</span>
            </div>
            <div class="result-actions">
              <UiMenu label="Use in" :items="nextTools(output.name).map((item) => ({ id: item.id, label: tabNames[item.id] }))" :disabled="locked" @select="continueWith(output, $event)" />
              <button v-if="textual(output) && outputs.length > 1" class="button" :aria-expanded="viewed(output)" @click="toggleViewed(output)">
                <component :is="viewed(output) ? EyeOff : Eye" aria-hidden="true" />{{ viewed(output) ? "Hide" : "View" }}
              </button>
              <button v-if="textual(output)" class="button" @click="copy(output)">
                <component :is="copied === output.url ? Check : Copy" aria-hidden="true" />{{ copied === output.url ? "Copied" : "Copy" }}
              </button>
              <button v-if="roomOffered && opensInRoom({ name: output.name, type: output.blob.type })" class="button" @click="toRoom(output)">
                <Shapes aria-hidden="true" />Add to room
              </button>
              <button v-if="connected && output.blob.size <= sendLimit" class="button" :disabled="locked || sent.has(output.url)" @click="sendResult(output)">
                <component :is="sent.has(output.url) ? Check : Send" aria-hidden="true" />{{ sent.has(output.url) ? "Sent" : sending === output.url ? "Sending…" : "Send to chat" }}
              </button>
              <button v-if="connected && shareable(output.blob)" class="button" :disabled="locked" title="Pick another chat" @click="shareResult(output)">
                <Share2 aria-hidden="true" /><span class="sr-only">Share elsewhere</span>
              </button>
              <a class="button button-primary" :href="output.url" :download="output.name"><Download aria-hidden="true" />Download</a>
            </div>
            <TextPreview v-if="textual(output) && viewed(output)" :blob="output.blob" :name="output.name" />
          </article>
        </div>
      </Tabs.Content>
    </Tabs.Root>
    <div v-if="dragging" class="drop-veil" aria-hidden="true"><Upload /><strong>Drop to open</strong></div>
  </section>
</template>
