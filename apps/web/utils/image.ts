export type ImageFormat = "image/png" | "image/jpeg" | "image/webp";
export function fitDimensions(width: number, height: number, maxEdge: number) {
  if (
    ![width, height, maxEdge].every(Number.isFinite) ||
    width < 1 ||
    height < 1 ||
    maxEdge < 0
  )
    throw new Error("Invalid image dimensions.");
  const scale = maxEdge ? Math.min(1, maxEdge / Math.max(width, height)) : 1;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
export { outputName } from "./core/filenames.ts";
import { blankEdit, validEdit, type ImageEdit } from "./imageEdit";
import { renderEdit } from "./imageRender";
export async function convertImage(
  file: File,
  format: ImageFormat,
  maxEdge: number,
  quality: number,
  edit: ImageEdit = blankEdit(),
  /** A decoded copy the caller already holds and keeps; otherwise the file is decoded here. */
  decoded?: ImageBitmap,
) {
  if (!/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(file.name))
    throw new Error("Choose a PNG, JPEG, WebP, GIF, AVIF or BMP image.");
  if (
    !["image/png", "image/jpeg", "image/webp"].includes(format) ||
    !Number.isFinite(quality) ||
    quality < 10 ||
    quality > 100 ||
    !Number.isFinite(maxEdge) ||
    maxEdge < 0 ||
    !validEdit(edit)
  )
    throw new Error("Choose valid image settings.");
  let bitmap: ImageBitmap;
  try {
    bitmap = decoded ?? await createImageBitmap(file);
  } catch {
    throw new Error(
      "This browser cannot read that image. Try PNG, JPEG or WebP.",
    );
  }
  try {
    const canvas = renderEdit(
      bitmap,
      edit,
      maxEdge,
      format === "image/jpeg" ? "#ffffff" : undefined,
    );
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (value) =>
          value
            ? resolve(value)
            : reject(new Error("The image could not be saved.")),
        format,
        quality / 100,
      ),
    );
    if (blob.type !== format)
      throw new Error(
        "This browser cannot save that format. Choose PNG or JPEG.",
      );
    const result = { blob, width: canvas.width, height: canvas.height };
    canvas.width = canvas.height = 0;
    return result;
  } finally {
    if (!decoded) bitmap.close();
  }
}
