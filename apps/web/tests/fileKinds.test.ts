import assert from "node:assert/strict";
import test from "node:test";
import { fileKind, namedKind } from "../utils/core/fileKinds.ts";
import { decodeBase64, processText } from "../utils/core/textTools.ts";

const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(parts.flatMap((part) => typeof part === "string" ? [...part].map((char) => char.charCodeAt(0)) : part));
const png = bytes("\x89PNG\r\n\x1a\n", [0, 0, 0, 13], "IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
const jpeg = bytes([0xff, 0xd8, 0xff, 0xe0, 0, 16], "JFIF");
const text = (value: string) => new TextEncoder().encode(value);
const file = (name: string, content: Uint8Array | string) => ({
  name,
  type: "text/plain",
  bytes: typeof content === "string" ? text(content) : content,
});
const base64 = (data: Uint8Array) => btoa(String.fromCharCode(...data));

test("tells kinds of file apart by how they start", () => {
  const cases: [Uint8Array, string][] = [
    [png, "png"],
    [jpeg, "jpg"],
    [bytes("GIF89a", [1, 0, 1, 0]), "gif"],
    [bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "), "webp"],
    [bytes("RIFF", [0, 0, 0, 0], "WAVEfmt "), "wav"],
    [bytes([0, 0, 0, 24], "ftypisom", [0, 0, 2, 0]), "mp4"],
    [bytes([0, 0, 0, 24], "ftypM4A ", [0, 0, 2, 0]), "m4a"],
    [bytes([0, 0, 0, 20], "ftypqt  ", [0, 0, 2, 0]), "mov"],
    [bytes([0, 0, 0, 28], "ftypavif", [0, 0, 0, 0]), "avif"],
    [bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84], "webm"), "webm"],
    [bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x88], "matroska"), "mkv"],
    [bytes("OggS", [0, 2]), "ogg"],
    [bytes("fLaC", [0, 0, 0, 34]), "flac"],
    [bytes("ID3", [4, 0, 0]), "mp3"],
    [bytes([0xff, 0xfb, 0x90, 0x64]), "mp3"],
    [bytes("%PDF-1.7\n"), "pdf"],
    [bytes("PK\x03\x04", [20, 0]), "zip"],
    [bytes([0x1f, 0x8b, 8, 0]), "gz"],
    [text('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'), "svg"],
    [text('{"a": [1, 2]}'), "json"],
    [text("{not json"), "txt"],
    [text("héllo wörld\n"), "txt"],
  ];
  for (const [data, extension] of cases) assert.equal(fileKind(data)?.extension, extension, extension);
  assert.equal(fileKind(bytes([0, 1, 2, 3, 0xfe, 0xff, 0x80])), undefined);
  assert.equal(fileKind(new Uint8Array()), undefined);
});

test("names decoded bytes after what they are", () => {
  assert.deepEqual(namedKind(png, "Artboard2_3.png"), { name: "Artboard2_3.png", type: "image/png" });
  assert.deepEqual(namedKind(png, "text"), { name: "text.png", type: "image/png" });
  // The name says one kind and the contents another: the contents win.
  assert.deepEqual(namedKind(jpeg, "photo.png"), { name: "photo.jpg", type: "image/jpeg" });
  // Either spelling of the same kind is left alone.
  assert.deepEqual(namedKind(jpeg, "photo.jpeg"), { name: "photo.jpeg", type: "image/jpeg" });
  // An ending that is not a kind of file is part of the name.
  assert.deepEqual(namedKind(png, "render.v2"), { name: "render.v2.png", type: "image/png" });
  assert.deepEqual(namedKind(bytes("PK\x03\x04", [20, 0]), "report.docx").name, "report.docx");
  assert.deepEqual(namedKind(text("a,b\n1,2\n"), "table.csv").name, "table.csv");
});

test("a file with a damaged start keeps the kind its name gives it", () => {
  const broken = bytes([0, 1, 2, 3, 0xfe, 0xff, 0x80, 0x81]);
  assert.deepEqual(namedKind(broken, "glitch.png"), { name: "glitch.png", type: "image/png" });
  assert.deepEqual(namedKind(broken, "text"), { name: "text.bin", type: "application/octet-stream" });
  assert.deepEqual(namedKind(broken, "odd.thing"), { name: "odd.thing.bin", type: "application/octet-stream" });
});

test("Base64 decodes with line breaks, a data prefix, URL-safe letters and missing padding", () => {
  const data = bytes([0xfb, 0xff, 0xfe, 1, 2]);
  const plain = base64(data);
  assert.deepEqual(decodeBase64(plain), data);
  assert.deepEqual(decodeBase64(`data:image/png;base64,${plain}`), data);
  assert.deepEqual(decodeBase64(plain.replace(/(.{3})/g, "$1\r\n")), data);
  assert.deepEqual(decodeBase64(plain.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")), data);
  // One stray character at the end does not spoil the rest.
  assert.deepEqual(decodeBase64(`${base64(bytes([1, 2, 3]))}A`), bytes([1, 2, 3]));
  assert.throws(() => decodeBase64("abc!def"), /“!” cannot be part of it/);
  assert.throws(() => decodeBase64("  \n"), /no Base64/);
});

test("an image comes back as an image after a trip through Base64", () => {
  const encoded = processText({ name: "Artboard2_3.png", type: "image/png", bytes: png }, "base64-encode");
  assert.equal(encoded.name, "Artboard2_3.png.base64.txt");
  const decoded = processText(encoded, "base64-decode");
  assert.equal(decoded.name, "Artboard2_3.png");
  assert.equal(decoded.type, "image/png");
  assert.deepEqual(decoded.bytes, png);
  // Typed or pasted text has no name to go by.
  const pasted = processText(file("text.txt", base64(jpeg)), "base64-decode");
  assert.equal(pasted.name, "text.jpg");
  assert.equal(pasted.type, "image/jpeg");
  // Changed in the middle, it is still the same kind of file.
  const moshed = base64(png).split("");
  moshed[20] = moshed[20] === "A" ? "B" : "A";
  assert.equal(processText(file("art.png.base64.txt", moshed.join("")), "base64-decode").name, "art.png");
});
