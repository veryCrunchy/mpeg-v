import { formatBytes } from "../../web/utils/core/metrics.ts";
import {
  audioExtensions,
  videoExtensions,
} from "../../web/utils/core/tools.ts";
import { cid } from "utils/customId.ts";
import {
  button,
  type Choice,
  container,
  plain,
  type Reply,
  reply,
  row,
  select,
  text,
} from "utils/ui.ts";

/** Files the audio tool reads: audio, and video whose sound can be pulled out. */
export const convertible = (filename: string) =>
  audioExtensions.test(filename) || videoExtensions.test(filename);

export const audioFormats: Choice[] = [
  { label: "MP3", value: "mp3", description: "Small and plays everywhere" },
  { label: "M4A", value: "m4a", description: "AAC, small" },
  { label: "OGG", value: "ogg", description: "Open format, small" },
  { label: "FLAC", value: "flac", description: "Lossless" },
  { label: "WAV", value: "wav", description: "Uncompressed" },
  {
    label: "Waveform video",
    value: "waveform",
    description: "MP4 with your saved look",
  },
];
interface Listed {
  id: string;
  filename: string;
  size: number;
}
/**
 * One format menu per file. Each choice starts its own conversion. The menu
 * is the asker's alone; `shared` says whether the results will be.
 */
export function convertPrompt(
  files: Listed[],
  channelId: string,
  messageId: string,
  shared = false,
): Reply {
  const shown = files.slice(0, 4);
  return reply([
    container([
      text(
        `### Convert audio\nChoose a format. ${
          shared
            ? "The result is posted here for everyone."
            : "Results are only shown to you."
        }${
          files.length > shown.length
            ? `\n-# Showing the first ${shown.length} of ${files.length} files.`
            : ""
        }`,
      ),
      ...shown.flatMap((file) => [
        text(`**${plain(file.filename)}** · ${formatBytes(file.size)}`),
        row(select(
          cid("conv", channelId, messageId, file.id),
          "Choose a format",
          audioFormats,
        )),
      ]),
      row(button("Close", cid("close"))),
    ]),
  ], { ephemeral: true });
}

interface Described extends Listed {
  contentType?: string | null;
  width?: number | null;
  height?: number | null;
  durationSecs?: number | null;
}
/** Size, type and SHA-256 of each file. `checksums` is the worker's hash list, in file order. */
export function infoReply(
  files: Described[],
  checksums: string,
  ownerId: string,
  ephemeral = true,
): Reply {
  const hashes = [...checksums.matchAll(/^([a-f\d]{64}) {2}/gm)].map((match) =>
    match[1]!
  );
  const block = (file: Described, index: number) => {
    const lines = [
      `Size     ${formatBytes(file.size)} (${
        file.size.toLocaleString("en-US")
      } bytes)`,
      file.contentType ? `Type     ${file.contentType}` : "",
      file.width && file.height
        ? `Pixels   ${file.width} × ${file.height}`
        : "",
      file.durationSecs ? `Length   ${file.durationSecs.toFixed(1)} s` : "",
      hashes[index] ? `SHA-256  ${hashes[index]}` : "",
    ].filter(Boolean).join("\n").replace(/`/g, "'");
    return text(`**${plain(file.filename)}**\n\`\`\`\n${lines}\n\`\`\``);
  };
  return reply([
    container([
      text("### File info"),
      ...files.map(block),
      row(button(ephemeral ? "Dismiss" : "Delete", cid("del", ownerId))),
    ]),
  ], { ephemeral });
}
