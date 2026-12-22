import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { zipSync, strToU8, unzipSync } from "fflate";
import { PDFDocument, degrees } from "pdf-lib";
import { extractZip, gzipFile, packZip } from "../utils/archives";
import { processFileJob, type DocumentFile, type DocumentJob } from "../utils/documents";
import { parseDelimited, processText, toDelimited } from "../utils/textTools";
import {
  allowsMultiple,
  BROWSER_BYTES,
  checkFiles,
  deviceLimits,
  validateFiles,
} from "../utils/tools";
import {
  deviceMediaLimits,
  devicePlan,
  mediaPlan,
  type MediaOptions,
} from "../utils/mediaPlan";
import { pageSelection } from "../utils/pdfPages";
const file = (name: string, text: string): DocumentFile => ({
  name,
  type: "text/plain",
  bytes: strToU8(text),
});
const decode = (input: DocumentFile) => new TextDecoder().decode(input.bytes);

test("ZIP extraction preserves file bytes, flattens unsafe paths and handles empty entries", () => {
  const data = zipSync({
    "nested/a.txt": strToU8("αβ"),
    "../a.txt": strToU8("second"),
    "empty.txt": new Uint8Array(),
    "CON.txt": strToU8("reserved"),
    "folder/": new Uint8Array(),
  });
  const files = extractZip(data);
  assert.deepEqual(files.map(decode), ["αβ", "second", "", "reserved"]);
  assert.ok(
    files.every(
      (file) =>
        !/[\\/]/.test(file.name) && file.type === "application/octet-stream",
    ),
  );
  assert.equal(files[3]!.name, "file-CON.txt");
  assert.throws(() => extractZip(new Uint8Array([1, 2, 3])), /damaged/);
  assert.throws(() => extractZip(zipSync({})), /no files/);
});

test("ZIP extraction rejects corruption, encryption, oversized expansion and entry floods", () => {
  const original = zipSync({ "test.txt": strToU8("x".repeat(30000)) });
  const directory = original.findIndex(
    (_, index) =>
      index < original.length - 4 &&
      new DataView(original.buffer).getUint32(index, true) === 0x02014b50,
  );
  for (const [offset, value] of [
    [16, 1],
    [24, 200 * 1024 * 1024],
    [24, 1],
  ] as const) {
    const data = original.slice();
    new DataView(data.buffer).setUint32(directory + offset, value, true);
    assert.throws(() => extractZip(data), /damaged|100 MiB|declared/);
  }
  const encrypted = original.slice();
  encrypted[directory + 8]! |= 1;
  assert.throws(() => extractZip(encrypted), /unencrypted/);
  assert.throws(() => extractZip(original.slice(0, -1)), /damaged/);
  const entries = Object.fromEntries(
    Array.from({ length: 201 }, (_, index) => [
      `${index}.txt`,
      new Uint8Array(),
    ]),
  );
  assert.throws(() => extractZip(zipSync(entries)), /200/);
});

test("GZIP round-trips binary and empty inputs and rejects damaged streams", async () => {
  for (const bytes of [
    new Uint8Array(),
    Uint8Array.from({ length: 10000 }, (_, index) => index % 256),
  ]) {
    const packed = await gzipFile(
      { name: "input.bin", type: "application/octet-stream", bytes },
      false,
    );
    const restored = await gzipFile(packed, true);
    assert.deepEqual(restored.bytes, bytes);
    assert.equal(restored.name, "input.bin");
    packed.bytes[packed.bytes.length - 8]! ^= 1;
    await assert.rejects(() => gzipFile(packed, true), /undamaged/);
  }
});

test("PDF splitting respects selection order and rotation changes only chosen pages", async () => {
  const source = await PDFDocument.create();
  source.addPage([200, 300]).setRotation(degrees(90));
  source.addPage([400, 300]);
  const input = {
    name: "source.pdf",
    type: "application/pdf",
    bytes: await source.save(),
  };
  const split = await processFileJob({
    kind: "pdf",
    mode: "split",
    pages: "2,1",
    files: [input],
  });
  assert.equal(split.length, 2);
  assert.deepEqual(
    await Promise.all(
      split.map(async (file) =>
        (await PDFDocument.load(file.bytes)).getPage(0).getWidth(),
      ),
    ),
    [400, 200],
  );
  const [rotated] = await processFileJob({
    kind: "pdf",
    mode: "rotate",
    pages: "1",
    rotation: 180,
    files: [input],
  });
  const doc = await PDFDocument.load(rotated!.bytes);
  assert.deepEqual(
    doc.getPages().map((page) => page.getRotation().angle),
    [270, 0],
  );
  assert.deepEqual(
    (await PDFDocument.load(input.bytes))
      .getPages()
      .map((page) => page.getRotation().angle),
    [90, 0],
  );
});

test("all 200 split-page results can be packed into a downloadable ZIP", async () => {
  const files = Array.from({ length: 200 }, (_, index) =>
    file(`${index}.txt`, `${index}`),
  );
  const [result] = await processFileJob({
    kind: "zip",
    mode: "merge",
    pages: "",
    files,
  });
  assert.equal(Object.keys(unzipSync(result!.bytes)).length, 200);
});

test("CSV and TSV preserve quoted delimiters, newlines, escaped quotes and header text", () => {
  const input =
    '\uFEFFname,note,empty\r\n"A,B","said ""hello""\nagain",\r\nC,plain,';
  const rows = parseDelimited(input, ",");
  assert.deepEqual(rows, [
    ["name", "note", "empty"],
    ["A,B", 'said "hello"\nagain', ""],
    ["C", "plain", ""],
  ]);
  assert.deepEqual(parseDelimited(toDelimited(rows, "\t", false), "\t"), rows);
  for (const invalid of ['"missing', 'a"b,c', '"closed"oops,b'])
    assert.throws(() => parseDelimited(invalid, ","));
  const json = JSON.parse(
    decode(processText(file("data.csv", input), "csv-json")),
  );
  assert.deepEqual(json, rows);
  assert.equal(
    toDelimited([{ a: "=2+2", b: "safe" }], ",", true),
    "a,b\r\n'=2+2,safe",
  );
  assert.throws(() => toDelimited([{ a: {} }], ",", true), /Nested/);
});

test("JSON transforms preserve structure and reject unsafe numbers or malformed UTF-8", () => {
  assert.equal(
    decode(processText(file("test.json", '{ "a": 1 }'), "json-minify")),
    '{"a":1}',
  );
  assert.throws(
    () =>
      processText(file("test.json", '{"id":9007199254740993}'), "json-format"),
    /safe numeric/,
  );
  assert.throws(
    () =>
      processText(
        { ...file("text.txt", ""), bytes: new Uint8Array([255]) },
        "lines-sort",
      ),
    /UTF-8/,
  );
  assert.equal(
    decode(processText(file("text.txt", "b\r\na\ra\n"), "lines-unique")),
    "b\na\n",
  );
  assert.equal(
    decode(processText(file("text.txt", "b\na\n"), "lines-sort")),
    "a\nb\n",
  );
  assert.equal(
    decode(processText(file("text.txt", "b\ra\n"), "lines-crlf")),
    "b\r\na\r\n",
  );
});

test("Base64 round-trips arbitrary bytes without Unicode loss", () => {
  const original = {
    ...file("input.bin", ""),
    bytes: Uint8Array.from({ length: 65537 }, (_, index) => index % 256),
  };
  const encoded = processText(original, "base64-encode");
  assert.deepEqual(processText(encoded, "base64-decode").bytes, original.bytes);
  assert.throws(
    () => processText(file("base64.txt", "not-base64!"), "base64-decode"),
    /Base64/,
  );
});

test("checksums match independent digests and report comparisons truthfully", async () => {
  for (const hashAlgorithm of ["SHA-256", "SHA-384", "SHA-512"] as const) {
    const input = file("input.txt", "synthetic content");
    const expectedHash = createHash(
      hashAlgorithm.replace("-", "").toLowerCase(),
    )
      .update(input.bytes)
      .digest("hex");
    const [result] = await processFileJob({
      kind: "hash",
      mode: "merge",
      pages: "",
      files: [input],
      hashAlgorithm,
      expectedHash,
    });
    assert.ok(result!.preview!.includes(expectedHash));
    assert.match(result!.preview!, /MATCH:/);
    const [mismatch] = await processFileJob({
      kind: "hash",
      mode: "merge",
      pages: "",
      files: [input],
      hashAlgorithm,
      expectedHash: "0".repeat(expectedHash.length),
    });
    assert.match(mismatch!.preview!, /MISMATCH:/);
  }
});

test("new operations have correct file admission and media output requirements", () => {
  assert.equal(allowsMultiple("pdf", "render"), false);
  assert.equal(allowsMultiple("zip", "merge", "extract"), false);
  assert.doesNotThrow(() => validateFiles([new File([], "empty.txt")], "hash"));
  assert.throws(() =>
    validateFiles([new File(["x"], "test.rar")], "zip", "merge", "extract"),
  );
  const options: MediaOptions = {
    kind: "video",
    videoFormat: "png",
    audioFormat: "wav",
    start: 1000,
    duration: 0,
    bitrate: 128,
    maxEdge: 720,
    quality: 28,
  };
  const info = {
    duration: 2000,
    hasAudio: true,
    hasVideo: true,
    width: 1920,
    height: 1080,
  };
  assert.ok(mediaPlan(options, info).args.includes("-frames:v"));
  assert.ok(
    mediaPlan(
      { ...options, videoFormat: "mp4", duration: 2, mute: true },
      info,
    ).args.includes("-an"),
  );
  assert.ok(
    mediaPlan(
      { ...options, kind: "audio-format", duration: 2, normalize: true },
      info,
    ).args.includes("loudnorm=I=-16:TP=-1.5:LRA=11"),
  );
});

const MIB = 1024 * 1024;
const sized = (name: string, size: number) => ({ name, size }) as File;
/** Wording that would read as a service's allowance rather than as what a browser can do. */
const serviceWords = /\blimit|\bplan\b|server|upload|quota|upgrade|\d+ MiB\.$/i;

test("work on the device is admitted up to what a browser can hold, not to service limits", () => {
  // Sizes and counts a service would turn away.
  assert.doesNotThrow(() => checkFiles([sized("film.mp4", 900 * MIB)], "video"));
  assert.doesNotThrow(() => checkFiles([sized("talk.flac", 1500 * MIB)], "audio-format"));
  assert.doesNotThrow(() => checkFiles([sized("scan.pdf", 300 * MIB)], "pdf", "split"));
  assert.doesNotThrow(() => checkFiles([sized("disk.iso", BROWSER_BYTES)], "hash"));
  assert.doesNotThrow(() => checkFiles(Array(200).fill(sized("photo.jpg", 5 * MIB)), "image"));
  assert.doesNotThrow(() => checkFiles(Array(60).fill(sized("part.pdf", 20 * MIB)), "pdf", "merge"));
  // Pictures are held to what the browser can draw, which is found out when it is tried.
  assert.doesNotThrow(() => checkFiles([sized("huge.png", 260 * MIB)], "image"));
  assert.doesNotThrow(() => checkFiles([sized("huge.png", 260 * MIB)], "pdf", "images"));
  // The same jobs are still outside the service's bounds.
  assert.throws(() => validateFiles([sized("film.mp4", 900 * MIB)], "video"), /100 MiB/);
  assert.throws(() => validateFiles(Array(21).fill(sized("photo.jpg", 5)), "image"), /20 files/);

  // Past what a browser can hold, the reason is the browser.
  const refusals: [() => void, RegExp][] = [
    [() => checkFiles([sized("film.mp4", BROWSER_BYTES + 1)], "video"), /“film\.mp4” is too large to open in this browser/],
    [() => checkFiles(Array(3).fill(sized("a.bin", 900 * MIB)), "zip"), /too large to hold in this browser's memory/],
    [() => checkFiles(Array(501).fill(sized("photo.jpg", 5)), "image"), /more files than this page can list/],
    [() => checkFiles([sized("log.txt", 11 * MIB)], "text"), /too long to work on in the page/],
    [() => checkFiles([sized("blank.png", 0)], "image"), /“blank\.png” is empty/],
  ];
  for (const [attempt, reason] of refusals) {
    assert.throws(attempt, (error: Error) => {
      assert.match(error.message, reason);
      if (!/Text tools/.test(error.message)) assert.doesNotMatch(error.message, serviceWords);
      return true;
    });
  }
  // What a tool accepts has nothing to do with size and is said as before.
  assert.throws(() => checkFiles([sized("a.mp3", 5), sized("b.mp3", 5)], "audio"), /Choose one file/);
  assert.throws(() => checkFiles([sized("notes.rar", 5)], "zip", "merge", "extract"), /not a supported input/);
  assert.throws(() => checkFiles([], "image"));
});

test("media on the device has no length bound, only what the converter can hold", () => {
  const options: MediaOptions = {
    kind: "audio-format",
    audioFormat: "mp3",
    videoFormat: "mp4",
    start: 0,
    duration: 0,
    bitrate: 128,
    maxEdge: 720,
    quality: 28,
  };
  const film = { duration: 3 * 3600, hasAudio: true, hasVideo: true, width: 1920, height: 1080 };
  // Three hours of sound or video: refused for a service, planned on the device.
  assert.throws(() => mediaPlan(options, film), /900 seconds/);
  assert.equal(devicePlan(options, film).length, 3 * 3600);
  assert.throws(() => mediaPlan({ ...options, kind: "video" }, film), /180 seconds/);
  const plan = devicePlan({ ...options, kind: "video" }, film);
  assert.equal(plan.length, 3 * 3600);
  // The result may grow to what the converter can keep in memory, and is cut off there.
  assert.equal(plan.args[plan.args.indexOf("-fs") + 1], String(deviceMediaLimits.outputBytes + 1));
  assert.ok(deviceMediaLimits.outputBytes < 2 * 1024 ** 3);
  assert.equal(mediaPlan({ ...options, duration: 5 }, film).args.at(-2), String(100 * MIB + 1));

  // A GIF keeps every frame in memory while its palette is made, so its length depends on its frame.
  const gif = { ...options, kind: "video", videoFormat: "gif" } as const;
  assert.throws(() => mediaPlan({ ...gif, duration: 60 }, film), /20 seconds/);
  assert.equal(devicePlan({ ...gif, duration: 60 }, film).length, 60);
  assert.equal(devicePlan({ ...gif, duration: 200 }, film).length, 200);
  assert.throws(() => devicePlan(gif, film), /too long to turn into a GIF in this browser/);
  // A square frame is larger, and an unknown one is taken at its largest.
  const square = { ...film, width: 1080, height: 1080 };
  assert.equal(devicePlan({ ...gif, duration: 110 }, square).length, 110);
  assert.throws(() => devicePlan({ ...gif, duration: 200 }, square), /GIF/);
  assert.throws(
    () => devicePlan({ ...gif, duration: 200 }, { ...film, width: undefined, height: undefined }),
    /GIF/,
  );

  // 8K frames are decoded; larger ones are more than the converter can address.
  assert.throws(() => mediaPlan({ ...options, kind: "video", duration: 5 }, { ...film, width: 7680, height: 4320 }), /4K/);
  assert.doesNotThrow(() => devicePlan({ ...options, kind: "video", duration: 5 }, { ...film, width: 7680, height: 4320 }));
  assert.throws(
    () => devicePlan({ ...options, kind: "video", duration: 5 }, { ...film, width: 16000, height: 9000 }),
    /too large to decode in this browser/,
  );
  // What makes no sense anywhere is refused as before.
  assert.throws(() => devicePlan({ ...options, start: 4 * 3600 }, film), /within the file's duration/);
  assert.throws(() => devicePlan(options, { ...film, hasAudio: false }), /no audio track/);
});

test("archives and PDFs on the device go past the service's counts and report how far they are", async () => {
  // 201 entries: one more than a service unpacks.
  const many = Object.fromEntries(
    Array.from({ length: 201 }, (_, index) => [`${index}.txt`, strToU8(`entry ${index}`)]),
  );
  const packed = zipSync(many);
  assert.throws(() => extractZip(packed), /200/);
  const steps: [number, number][] = [];
  const entries = extractZip(packed, deviceLimits, (done, total) => steps.push([done, total]));
  assert.equal(entries.length, 201);
  assert.deepEqual(steps[0], [1, 201]);
  assert.deepEqual(steps.at(-1), [201, 201]);
  assert.equal(steps.length, 201);
  // The device has a ceiling of its own, and says which.
  assert.throws(
    () => extractZip(packed, { ...deviceLimits, entries: 200 }),
    (error: Error & { limit?: string }) => error.limit === "entries",
  );
  assert.throws(
    () => extractZip(packed, { ...deviceLimits, totalBytes: 100 }),
    (error: Error & { limit?: string }) => error.limit === "resultBytes",
  );

  // 201 pages: one more than a service takes.
  assert.throws(() => pageSelection("", 201), /200/);
  assert.equal(pageSelection("", 201, deviceLimits.pages).length, 201);
  assert.throws(() => pageSelection("", deviceLimits.pages + 1, deviceLimits.pages));
  const source = await PDFDocument.create();
  for (let page = 0; page < 201; page++) source.addPage([100, 100]);
  const long: DocumentFile = { name: "long.pdf", type: "application/pdf", bytes: await source.save() };
  const job: DocumentJob = { kind: "pdf", mode: "split", pages: "", files: [long] };
  await assert.rejects(() => processFileJob({ ...job, files: [{ ...long, bytes: long.bytes.slice() }] }), /200/);
  const pages: number[] = [];
  const split = await processFileJob(job, deviceLimits, (done, total) => {
    assert.equal(total, 201);
    pages.push(done);
  });
  assert.equal(split.length, 201);
  assert.deepEqual(pages, Array.from({ length: 201 }, (_, index) => index + 1));
  // Each split page is a result card, so the count of cards bounds a split.
  await assert.rejects(
    () => processFileJob(job, { ...deviceLimits, entries: 200 }),
    (error: Error & { limit?: string }) => error.limit === "entries",
  );
  const merged: number[] = [];
  const [whole] = await processFileJob(
    { ...job, mode: "merge", files: [long, { ...long, name: "again.pdf" }] },
    deviceLimits,
    (done) => merged.push(done),
  );
  assert.equal((await PDFDocument.load(whole!.bytes)).getPageCount(), 402);
  assert.deepEqual(merged, [1, 2]);
});

test("a ZIP packed one file at a time reads back whole and tells its progress", () => {
  const files: DocumentFile[] = [
    file("a.txt", "first"),
    file("A.txt", "second"),
    file("empty.txt", ""),
    { name: "noise.bin", type: "", bytes: Uint8Array.from({ length: 70_000 }, (_, index) => (index * 31) % 251) },
  ];
  const steps: number[] = [];
  const packed = packZip(files, (done, total) => {
    assert.equal(total, 4);
    steps.push(done);
  });
  assert.deepEqual(steps, [1, 2, 3, 4]);
  assert.equal(packed.name, "files.zip");
  assert.equal(packed.type, "application/zip");
  assert.equal(packed.detail, "4 files");
  assert.equal(packZip([files[0]!]).detail, "1 file");
  // Both the library's reader and the strict one here accept it.
  const read = unzipSync(packed.bytes);
  assert.deepEqual(Object.keys(read), ["a.txt", "A (2).txt", "empty.txt", "noise.bin"]);
  const strict = extractZip(packed.bytes, deviceLimits);
  assert.deepEqual(strict.map((entry) => entry.name), ["a.txt", "A (2).txt", "empty.txt", "noise.bin"]);
  strict.forEach((entry, index) => assert.deepEqual(entry.bytes, files[index]!.bytes));
  assert.ok(packed.bytes.length < 70_000);
});
