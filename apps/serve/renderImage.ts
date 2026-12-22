import { initWasm, Resvg } from "@resvg/resvg-wasm";

/** The brand faces, shipped beside the code under the SIL Open Font License. */
const fontFiles = ["Inter-Regular.ttf", "Inter-SemiBold.ttf", "Unbounded-Bold.ttf"];
let engine: Promise<void> | undefined;
let fonts: Promise<Uint8Array[]> | undefined;

/** The rasteriser may be started once per process, so a failed font read never retries it. */
function prepare(): Promise<Uint8Array[]> {
  engine ??= initWasm(
    Deno.readFile(
      new URL(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm")),
    ),
  );
  const loaded = fonts ??= engine.then(() =>
    Promise.all(
      fontFiles.map((name) =>
        Deno.readFile(new URL(`./assets/fonts/${name}`, import.meta.url))
      ),
    )
  );
  loaded.catch(() => {
    if (fonts === loaded) fonts = undefined;
  });
  return loaded;
}

/**
 * Draws an SVG to PNG at `zoom` pixels per unit. Only the shipped fonts are
 * used, never the machine's, so the picture is the same on every host.
 */
export async function svgToPng(svg: string, zoom = 2): Promise<Uint8Array> {
  const fontBuffers = await prepare();
  const image = new Resvg(svg, {
    fitTo: { mode: "zoom", value: zoom },
    font: { fontBuffers, loadSystemFonts: false, defaultFontFamily: "Inter" },
  });
  try {
    const rendered = image.render();
    try {
      return rendered.asPng();
    } finally {
      rendered.free();
    }
  } finally {
    image.free();
  }
}
