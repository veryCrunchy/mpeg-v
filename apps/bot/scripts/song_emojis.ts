/**
 * Draws the logos shown on the song card's link buttons, as the PNG files the
 * bot uploads as its own emojis. The shapes and colours come from Simple Icons
 * (CC0), which the website already depends on; nothing is drawn by hand.
 *
 * Run from the repository root after changing the list of services:
 *   deno run --allow-read --allow-write apps/bot/scripts/song_emojis.ts
 */
import { svgToPng } from "../../serve/renderImage.ts";
import { songServices } from "../../web/utils/core/song.ts";

const SIZE = 128;
for (const [service, { icon, color }] of Object.entries(songServices)) {
  const svg = await Deno.readTextFile(
    new URL(
      `../../web/node_modules/simple-icons/icons/${icon}.svg`,
      import.meta.url,
    ),
  );
  if (!svg.includes('viewBox="0 0 24 24"')) {
    throw new Error(`${icon}.svg is not drawn on the usual 24 unit grid.`);
  }
  const png = await svgToPng(
    svg.replaceAll("<path ", `<path fill="${color}" `),
    SIZE / 24,
  );
  await Deno.writeFile(
    new URL(`../assets/emoji/${service}.png`, import.meta.url),
    png,
  );
  console.log(`${service}.png ${png.length} bytes`);
}
