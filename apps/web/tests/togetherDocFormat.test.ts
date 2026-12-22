import { strict as assert } from "node:assert";
import { test } from "node:test";
import * as Y from "yjs";
import { getSchema } from "@tiptap/core";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { restoreWork, roomWork } from "../server/utils/togetherKeep";
import { docExtensions } from "../utils/together/docSchema";
import {
  type DocMark,
  type DocNode,
  fromMarkdown,
  imageSrc,
  looksLikeMarkdown,
  markColour,
  readMarkdown,
  textColour,
  toMarkdown,
  toPlainText,
} from "../utils/together/markdown";
import { bodyOf, seedRoom } from "../utils/together/model";

const schema = getSchema(docExtensions());
/** The document as the editor itself would hold it: defaults filled in, marks in its order. */
const held = (doc: DocNode) => schema.nodeFromJSON(doc).toJSON() as DocNode;

const t = (text: string, ...marks: (string | DocMark)[]): DocNode => ({
  type: "text",
  text,
  ...(marks.length
    ? { marks: marks.map((mark) => typeof mark === "string" ? { type: mark } : mark) }
    : {}),
});
const p = (...content: DocNode[]): DocNode => ({ type: "paragraph", ...(content.length ? { content } : {}) });
const set = (side: string, node: DocNode): DocNode => ({ ...node, attrs: { ...node.attrs, textAlign: side } });
const doc = (...content: DocNode[]): DocNode => ({ type: "doc", content });
const colour = (color: string): DocMark => ({ type: "textStyle", attrs: { color } });
const tint = (color: string | null = null): DocMark => ({ type: "highlight", attrs: { color } });
const link = (href: string): DocMark => ({ type: "link", attrs: { href } });
const cell = (type: "tableCell" | "tableHeader", content: DocNode[], spans: Record<string, number> = {}): DocNode => ({
  type,
  attrs: { colspan: 1, rowspan: 1, ...spans },
  content,
});
const th = (...content: DocNode[]) => cell("tableHeader", content.length ? content : [p()]);
const td = (...content: DocNode[]) => cell("tableCell", content.length ? content : [p()]);
const row = (...cells: DocNode[]): DocNode => ({ type: "tableRow", content: cells });
const table = (...rows: DocNode[]): DocNode => ({ type: "table", content: rows });
const task = (checked: boolean, ...content: DocNode[]): DocNode => ({ type: "taskItem", attrs: { checked }, content });
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const picture = (src: string, alt: string | null = null): DocNode => ({ type: "image", attrs: { src, alt } });

/**
 * Writes the document as Markdown and reads it back. It must be the document
 * it was, the editor must accept it, and a second trip must change nothing.
 */
function there(original: DocNode): string {
  schema.nodeFromJSON(original).check();
  const written = toMarkdown(original);
  const back = fromMarkdown(written);
  schema.nodeFromJSON(back).check();
  assert.deepEqual(held(back), held(original), written);
  assert.equal(toMarkdown(back), written);
  return written;
}

test("underline, highlight, colour, subscript and superscript are kept as small HTML tags", () => {
  assert.equal(
    there(doc(p(
      t("Plain "),
      t("under", "underline"),
      t(" H"),
      t("2", "subscript"),
      t("O x"),
      t("2", "superscript"),
      t(" "),
      t("marked", tint()),
      t(" "),
      t("green", tint("#3ecf8e")),
      t(" "),
      t("red", colour("#ff6b6b")),
    ))),
    'Plain <u>under</u> H<sub>2</sub>O x<sup>2</sup> <mark>marked</mark> <mark style="background-color:#3ecf8e">green</mark> <span style="color:#ff6b6b">red</span>\n',
  );
  // Together with Markdown's own marks, in any mix, and across a link.
  assert.equal(
    there(doc(p(
      t("all", "bold", "italic", "underline", "strike", tint(), colour("#4cc2ff")),
      t(" then "),
      t("linked", link("https://example.com/a"), "underline"),
      t(" and "),
      t("x", "code"),
    ))),
    '<span style="color:#4cc2ff"><mark><u>***~~all~~***</u></mark></span> then [<u>linked</u>](https://example.com/a) and `x`\n',
  );
  // A mark that runs on while another starts and stops.
  there(doc(p(t("a", "underline"), t("b", "underline", "bold"), t("c", "underline"), t("d", "bold"))));
  // A colour nobody offered is not written; the words stay.
  assert.equal(toMarkdown(doc(p(t("odd", colour("red; background:url(x)"))))), "odd\n");
});

test("alignment is a wrapper around the lines it sets, and left is not written", () => {
  const written = there(doc(
    set("center", { type: "heading", attrs: { level: 1 }, content: [t("Title")] }),
    set("center", p(t("under it"))),
    p(t("left")),
    set("right", p(t("right "), t("bold", "bold"))),
    set("justify", p(t("spread"))),
  ));
  assert.equal(
    written,
    '<div align="center">\n\n# Title\n\nunder it\n\n</div>\n\nleft\n\n<div align="right">\n\nright **bold**\n\n</div>\n\n<div align="justify">\n\nspread\n\n</div>\n',
  );
  // Inside a quote and a list.
  there(doc(
    { type: "blockquote", content: [set("center", p(t("quoted"))), p(t("plain"))] },
    { type: "bulletList", content: [{ type: "listItem", content: [set("right", p(t("item"))), p(t("more"))] }] },
  ));
  // What other tools write for the same thing is read too.
  assert.deepEqual(
    fromMarkdown('<p align="center">One **line**</p>').content![0],
    set("center", p(t("One "), t("line", "bold"))),
  );
  assert.equal(fromMarkdown('<div align="left">\n\ntext\n\n</div>').content![0]!.attrs, undefined);
});

test("headings go to four levels, and empty lines between others are kept", () => {
  assert.equal(
    there(doc(
      { type: "heading", attrs: { level: 4 }, content: [t("Small")] },
      p(t("one")),
      p(),
      p(),
      p(t("two")),
    )),
    "#### Small\n\none\n\n<br>\n\n<br>\n\ntwo\n",
  );
  // An empty document is an empty file, not a line break.
  assert.equal(toMarkdown(doc(p())), "");
});

test("task lists keep their boxes, nest, and stay apart from plain lists", () => {
  const written = there(doc(
    {
      type: "taskList",
      content: [
        task(true, p(t("done"))),
        task(false, p(t("open "), t("soon", "italic")), {
          type: "taskList",
          content: [task(false, p(t("inner")))],
        }),
        task(false, p(t("two parts")), p(t("second part"))),
        task(false, p()),
      ],
    },
    { type: "bulletList", content: [{ type: "listItem", content: [p(t("[ ] typed, not a box"))] }] },
  ));
  assert.equal(
    written,
    "- [x] done\n- [ ] open *soon*\n  - [ ] inner\n- [ ] two parts\n\n  second part\n- [ ]\n\n- \\[ \\] typed, not a box\n",
  );
  const read = fromMarkdown("* [X] capital\n* [ ] open\n- plain after\n\n1. [ ] numbered stays text");
  assert.deepEqual(read.content!.map((node) => node.type), ["taskList", "bulletList", "orderedList"]);
  assert.equal(read.content![0]!.content![0]!.attrs!.checked, true);
});

test("a plain table is a Markdown table: header, sides, marks, pipes and line breaks", () => {
  const written = there(doc(table(
    row(th(p(t("Name"))), th(set("center", p(t("Count")))), th(set("right", p(t("Note"))))),
    row(
      td(p(t("a | b"), t(" "), t("x|y", "code"))),
      td(set("center", p(t("3", "bold")))),
      td(set("right", p(t("see "), t("this", link("https://example.com/"))))),
    ),
    row(
      td(p(t("two")), p(t("paragraphs"))),
      td(set("center", p(t("line"), { type: "hardBreak" }, t("break")))),
      td(set("right", p())),
    ),
  )));
  assert.equal(
    written,
    [
      "| Name | Count | Note |",
      "| --- | :---: | ---: |",
      "| a \\| b `x\\|y` | **3** | see [this](https://example.com/) |",
      "| two<br><br>paragraphs | line<br>break |  |",
      "",
    ].join("\n"),
  );
  // As other tools write them: no outer pipes, short rows, a table straight after a line of text.
  const loose = fromMarkdown("Intro\na | b\n:-- | --:\n1 | 2\nonly one\n\nAfter");
  assert.deepEqual(loose.content!.map((node) => node.type), ["paragraph", "table", "paragraph"]);
  schema.nodeFromJSON(loose).check();
  const rows = loose.content![1]!.content!;
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((item) => item.content!.length), [2, 2, 2]);
  assert.equal(rows[1]!.content![1]!.content![0]!.attrs!.textAlign, "right");
  // A line of text over a rule is not a table.
  assert.deepEqual(fromMarkdown("Title | x\n---").content!.map((node) => node.type), ["paragraph", "horizontalRule"]);
});

test("a table Markdown cannot draw is kept as HTML: joined cells, no header row, mixed sides", () => {
  const joined = there(doc(table(
    row(cell("tableHeader", [p(t("Both"))], { colspan: 2 }), th(p(t("C")))),
    row(cell("tableCell", [p(t("Tall"))], { rowspan: 2 }), td(p(t("b1"))), td(p(t("c1")))),
    row(td(p(t("b2"))), td(p(t("c2")))),
  )));
  assert.equal(
    joined,
    [
      "<table>",
      '<tr><th colspan="2">Both</th><th>C</th></tr>',
      '<tr><td rowspan="2">Tall</td><td>b1</td><td>c1</td></tr>',
      "<tr><td>b2</td><td>c2</td></tr>",
      "</table>",
      "",
    ].join("\n"),
  );
  // No header row, a header column, and cells set to different sides.
  const mixed = there(doc(
    table(
      row(th(p(t("Row 1"))), td(set("center", p(t("mid"))))),
      row(th(p(t("Row 2"))), td(set("justify", p(t("wide"))), set("right", p(t("end"))))),
    ),
    p(t("after")),
  ));
  assert.ok(mixed.includes('<tr><th>Row 1</th><td align="center">mid</td></tr>'));
  assert.ok(mixed.includes('<td><p align="justify">wide</p><p align="right">end</p></td>'));
  // Every mark, and the letters HTML keeps for itself.
  const marks = there(doc(table(
    row(cell("tableCell", [p(
      t('1 < 2 & "x" > *not italic* '),
      t("b", "bold"),
      t("i", "italic"),
      t("s", "strike"),
      t("u", "underline"),
      t("c<d", "code"),
      t("h", tint("#ffd166")),
      t("r", colour("#ff6b6b")),
      t("2", "superscript"),
      t("3", "subscript"),
      t("go", link("https://example.com/?a=1&b=2")),
      { type: "hardBreak" },
      t("next"),
    )], { colspan: 2 })),
    row(td(), td()),
  )));
  assert.ok(marks.includes("1 &lt; 2 &amp; &quot;x&quot; &gt; *not italic* <strong>b</strong><em>i</em><s>s</s><u>u</u><code>c&lt;d</code>"));
  assert.ok(marks.includes('<a href="https://example.com/?a=1&amp;b=2">go</a><br>next'));
  // In a list, the table is indented with its item and comes back in it.
  there(doc({
    type: "bulletList",
    content: [{ type: "listItem", content: [p(t("with a table")), table(row(th(p(t("h")))), row(td(p(t("d")))))] }],
  }));
});

test("pictures are named in the text and kept once at the end of the file", () => {
  const other = PNG.replace("iVBOR", "iVBOX");
  const written = there(doc(
    p(t("Before")),
    picture(PNG, "A [small] dot"),
    picture(other),
    picture(PNG, "again"),
    { type: "blockquote", content: [p(t("quoted")), picture(PNG)] },
    { type: "bulletList", content: [{ type: "listItem", content: [p(t("item")), picture(other, "in a list")] }] },
  ));
  assert.ok(written.startsWith("Before\n\n![A \\[small\\] dot][image-1]\n\n![][image-2]\n\n![again][image-1]\n"));
  assert.ok(written.endsWith(`\n\n[image-1]: ${PNG}\n[image-2]: ${other}\n`));
  // The picture's bytes are written once however often it is shown.
  assert.equal(written.split(PNG).length - 1, 1);

  // Written in the line, as other tools do, and mixed into text.
  const inline = fromMarkdown(`Look: ![dot](${PNG}) there\n\n# Title ![dot](${PNG})`);
  assert.deepEqual(inline.content!.map((node) => node.type), ["paragraph", "image", "paragraph", "heading"]);
  assert.equal(inline.content![3]!.content![0]!.text, "Title dot");
  schema.nodeFromJSON(inline).check();
  // A picture larger than the room takes is left out and counted; its words stay.
  const large = readMarkdown(`![big one][x]\n\n[x]: ${PNG}`, { imageBytes: 16 });
  assert.equal(large.skipped, 1);
  assert.deepEqual(large.doc.content, [p(t("big one"))]);
  // An address elsewhere is never a picture: it stays the link it was before.
  assert.equal(toMarkdown(fromMarkdown("![logo](https://example.com/a.png)")), "[logo](https://example.com/a.png)\n");
  assert.equal(toMarkdown(fromMarkdown("![missing][nowhere]")), "!\\[missing\\]\\[nowhere\\]\n");
  // A line that looks like a kept picture inside code is code.
  const code = fromMarkdown(`\`\`\`\n[x]: ${PNG}\n\`\`\``);
  assert.equal(code.content![0]!.content![0]!.text, `[x]: ${PNG}`);
  for (
    const bad of [
      "https://example.com/a.png",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:text/html;base64,PGI+",
      "javascript:alert(1)",
      `${PNG}" onerror="x`,
      "",
      null,
    ]
  ) assert.equal(imageSrc(bad), undefined, String(bad));
  assert.equal(imageSrc(PNG), PNG);
});

test("code blocks keep their language, whatever it is called", () => {
  for (const language of ["js", "typescript", "c++", "c#", "objective-c", "plaintext"]) {
    const written = there(doc({ type: "codeBlock", attrs: { language }, content: [t("a | b == <u>c</u>\n- [ ] x")] }));
    assert.ok(written.startsWith(`\`\`\`${language}\na | b == <u>c</u>\n- [ ] x\n`), written);
  }
  there(doc({ type: "codeBlock", attrs: { language: null }, content: [t("plain")] }));
});

test("text that only looks like formatting stays the text it was", () => {
  for (
    const typed of [
      "==not marked==",
      "a | b",
      "| --- | --- |",
      "<u>typed</u> and <br> and <mark>",
      '<div align="center">',
      "</div>",
      "<table>",
      "[image-1]: data:image/png;base64,AAAA",
      "- [ ] typed",
      "2 < 3 > 1 & so on",
      "a = b == c === d",
    ]
  ) {
    const written = there(doc(p(t("x")), p(t(typed)), p(t("y"))));
    assert.deepEqual(fromMarkdown(written).content![1], p(t(typed)), written);
  }
});

test("Markdown from elsewhere is read: highlight signs, plain HTML tags, and what is unknown stays", () => {
  const read = (source: string) => fromMarkdown(source).content![0]!.content!;
  assert.deepEqual(read("a ==marked== b"), [t("a "), t("marked", tint()), t(" b")]);
  assert.deepEqual(read("<b>b</b><i>i</i><del>s</del><strong><em>both</em></strong>"), [
    t("b", "bold"),
    t("i", "italic"),
    t("s", "strike"),
    t("both", "bold", "italic"),
  ]);
  assert.deepEqual(read('<a href="https://example.com/">go</a> <a href="javascript:x">no</a>'), [
    t("go", link("https://example.com/")),
    t(" no"),
  ]);
  // A colour that is not offered: the words stay, the colour does not.
  assert.deepEqual(read('<span style="color:#123456">odd</span> <span style="color:#FF6B6B">red</span>'), [
    t("odd "),
    t("red", colour("#ff6b6b")),
  ]);
  assert.equal(markColour("#3ECF8E"), "#3ecf8e");
  assert.equal(textColour("red"), undefined);
  assert.equal(textColour("#ff6b6b; background: url(https://example.com/x)"), undefined);
  // Tags this does not know are text, and nothing is lost.
  assert.equal(toMarkdown(fromMarkdown("<script>alert(1)</script> <u>unclosed")), "\\<script>alert(1)\\</script> \\<u>unclosed\n");
});

test("what one person sets cannot put anything else into another person's page", () => {
  const drawn = (node: { type: { spec: { toDOM?: (...args: never[]) => unknown } } }) =>
    JSON.stringify(node.type.spec.toDOM!(node as never, true as never));
  const bad = "red; background: url(https://example.com/x)";
  assert.equal(drawn(schema.marks.textStyle!.create({ color: bad })), '["span",{},0]');
  assert.ok(drawn(schema.marks.textStyle!.create({ color: "#ff6b6b" })).includes('"style":"color: #ff6b6b"'));
  assert.ok(!drawn(schema.marks.highlight!.create({ color: bad })).includes("url"));
  assert.ok(drawn(schema.marks.highlight!.create({ color: "#3ecf8e" })).includes("--mark: #3ecf8e"));
  assert.ok(!drawn(schema.nodes.paragraph!.create({ textAlign: `center; ${bad}` })).includes("style"));
  assert.ok(drawn(schema.nodes.paragraph!.create({ textAlign: "center" })).includes("text-align: center"));
  assert.ok(!drawn(schema.nodes.image!.create({ src: "https://example.com/track.png" })).includes("example.com"));
  assert.ok(drawn(schema.nodes.image!.create({ src: PNG })).includes(PNG));
});

const everything = () =>
  doc(
    set("center", { type: "heading", attrs: { level: 1 }, content: [t("Everything")] }),
    p(
      t("u", "underline"),
      t(" "),
      t("h", tint("#4cc2ff")),
      t(" "),
      t("c", colour("#ff7810")),
      t(" x"),
      t("2", "superscript"),
      t(" y"),
      t("1", "subscript"),
    ),
    { type: "heading", attrs: { level: 4 }, content: [t("Four")] },
    { type: "taskList", content: [task(true, p(t("done"))), task(false, p(t("open")))] },
    table(row(th(p(t("A"))), th(p(t("B")))), row(td(p(t("1"))), td(p(t("2"))))),
    table(row(cell("tableCell", [p(t("joined"))], { colspan: 2 })), row(td(p(t("l"))), td(set("right", p(t("r")))))),
    picture(PNG, "dot"),
    { type: "codeBlock", attrs: { language: "js" }, content: [t("const a = 1;")] },
    { type: "blockquote", content: [set("right", p(t("quoted")))] },
    p(),
    set("justify", p(t("end"))),
  );

test("all of it survives the shared document, and the room's save and reopen", () => {
  const original = everything();
  // Between people: through the shared document and an update to someone else.
  const a = new Y.Doc(), b = new Y.Doc();
  seedRoom(a);
  prosemirrorJSONToYXmlFragment(schema, original, bodyOf(a, "doc-1")!);
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  const arrived = yXmlFragmentToProsemirrorJSON(bodyOf(b, "doc-1")!) as DocNode;
  assert.deepEqual(held(arrived), held(original));

  // Saved into the message as Markdown, then opened again in an empty room.
  const room = new Y.Doc();
  restoreWork(room, "doc", "Notes", toMarkdown(original), 600 * 1024);
  const saved = roomWork(room, "doc")!;
  assert.equal(saved.text, toMarkdown(original));
  const again = new Y.Doc();
  restoreWork(again, "doc", "Notes", saved.text, 600 * 1024);
  const reopened = yXmlFragmentToProsemirrorJSON(bodyOf(again, roomWork(again, "doc")!.id)!) as DocNode;
  assert.deepEqual(held(reopened), held(original));
});

test("plain text export reads well for the new kinds", () => {
  assert.equal(
    toPlainText(everything()),
    "Everything\n\nu h c x2 y1\n\nFour\n\n[x] done\n[ ] open\n\nA\tB\n1\t2\n\njoined\nl\tr\n\ndot\n\nconst a = 1;\n\nquoted\n\n\n\nend\n",
  );
});

test("Markdown on the clipboard is told from ordinary text", () => {
  for (
    const yes of [
      "```js\nconst a = 1;\n```",
      "# Heading",
      "> quoted",
      "- [ ] task",
      "1. first",
      "a | b\n--- | ---\n1 | 2",
      "some **bold** words",
      "a [link](https://example.com)",
      "use `code` here",
    ]
  ) assert.equal(looksLikeMarkdown(yes), true, yes);
  for (
    const no of [
      "Just a sentence.",
      "Two lines\nof text",
      "#hashtag and 2 * 3 * 4",
      "a | b",
      "C:\\path\\to and snake_case",
      "",
    ]
  ) assert.equal(looksLikeMarkdown(no), false, no);
});

test("whatever is typed, reading and writing settle after one trip", () => {
  const pieces = [
    "|", " | ", "---", ":-:", "==", "<u>", "</u>", "<br>", '<div align="center">', "</div>", "<table>",
    "</table>", "<tr><td>", "</td></tr>", "- [ ] ", "- [x] ", "\n", "\n\n", "a", "b ", " ", "![x][y]",
    `[y]: ${PNG}`, '<span style="color:#ff6b6b">', "</span>", "<mark>", "</mark>", "\\", "**", "`", "> ",
    "# ", "<sub>", "</sub>", '<p align="right">', "</p>", "1. ", "```",
  ];
  for (let seed = 1; seed <= 600; seed++) {
    let state = seed, source = "";
    for (let index = 0; index < 24; index++) {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      source += pieces[state % pieces.length];
    }
    const read = fromMarkdown(source);
    schema.nodeFromJSON(read).check();
    const once = toMarkdown(read);
    const twice = toMarkdown(fromMarkdown(once));
    assert.equal(twice, once, JSON.stringify(source));
  }
});
