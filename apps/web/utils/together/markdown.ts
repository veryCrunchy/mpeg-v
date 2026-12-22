/**
 * Markdown and plain text, to and from the shared document's own form (the
 * editor's JSON). Markdown has signs for headings, lists, task lists, quotes,
 * code blocks, rules, tables, pictures, bold, italic, strikethrough, code and
 * links. What it has no sign for is written as the small pieces of HTML that
 * Markdown allows inside it: underline, highlight, colour, sub- and
 * superscript, alignment, and tables with joined cells. Reading takes both
 * back, so a saved file opens as the document it was. Anything else in an
 * imported file stays as the text it was.
 */

export interface DocMark {
  type: string;
  attrs?: Record<string, unknown>;
}
export interface DocNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  text?: string;
  marks?: DocMark[];
}

export const HEADING_LEVELS = 4;
const safeLink = /^(https?:\/\/|mailto:)[^\s<>"]+$/i;
export const linkHref = (value: unknown) =>
  typeof value === "string" && safeLink.test(value.trim()) ? value.trim() : undefined;

/**
 * The colours a document offers, for text and for highlighting. No other
 * value is kept: what one person sets is drawn on everyone's screen, and a
 * paste from elsewhere must not bring in text nobody can read.
 */
export const textColours = [
  "#ff6b6b",
  "#ff7810",
  "#ffd166",
  "#3ecf8e",
  "#4cc2ff",
  "#7a7dff",
  "#ff66e0",
  "#a7aaa5",
] as const;
export const markColours = ["#ffd166", "#3ecf8e", "#4cc2ff", "#ff66e0", "#ff7810"] as const;
const offered = (value: unknown, palette: readonly string[]) => {
  const colour = typeof value === "string" ? value.trim().toLowerCase() : "";
  return palette.includes(colour) ? colour : undefined;
};
export const textColour = (value: unknown) => offered(value, textColours);
export const markColour = (value: unknown) => offered(value, markColours);
/** Left is how text sits anyway, so it is never written down. */
export const alignments = ["center", "right", "justify"] as const;
export type Alignment = (typeof alignments)[number];
export const alignment = (value: unknown) =>
  (alignments as readonly unknown[]).includes(value) ? value as Alignment : undefined;

/** The longest picture address read from a file when no room limit is given. */
const IMAGE_CHARS = 4 * 1024 * 1024;
const imageAddress = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
/**
 * A picture a document may show: one carried inside the document itself.
 * Never an address elsewhere, which would tell that site who is reading.
 */
export const imageSrc = (value: unknown, most = IMAGE_CHARS) =>
  typeof value === "string" && value.length <= most && imageAddress.test(value) ? value : undefined;
const MOST_SPAN = 100;
const span = (value: unknown) => {
  const count = Math.floor(Number(value));
  return count > 1 ? Math.min(MOST_SPAN, count) : 1;
};

// Writing Markdown

const delimiters: Record<string, string> = { bold: "**", italic: "*", strike: "~~" };
const tags: Record<string, string> = { underline: "u", subscript: "sub", superscript: "sup" };
// Outermost first, so the same marks always nest the same way. Markdown's own
// signs go innermost, next to the words they mark.
const nesting = [
  "link",
  "textStyle",
  "highlight",
  "underline",
  "superscript",
  "subscript",
  "bold",
  "italic",
  "strike",
];
/** The marks of a piece of text that a file can carry, in the form they are compared in. */
function writable(marks: DocMark[] = []): DocMark[] {
  return marks.flatMap((mark): DocMark[] => {
    if (mark.type in delimiters || mark.type in tags) return [{ type: mark.type }];
    if (mark.type === "link") {
      const href = linkHref(mark.attrs?.href);
      return href ? [{ type: "link", attrs: { href } }] : [];
    }
    if (mark.type === "textStyle") {
      const color = textColour(mark.attrs?.color);
      return color ? [{ type: "textStyle", attrs: { color } }] : [];
    }
    if (mark.type === "highlight") {
      return [{ type: "highlight", attrs: { color: markColour(mark.attrs?.color) ?? null } }];
    }
    return [];
  });
}
const sameMark = (a: DocMark, b: DocMark) =>
  a.type === b.type && (a.attrs?.href ?? a.attrs?.color ?? "") === (b.attrs?.href ?? b.attrs?.color ?? "");
function openMark(mark: DocMark): string {
  if (mark.type === "link") return "[";
  if (mark.type === "textStyle") return `<span style="color:${String(mark.attrs?.color)}">`;
  if (mark.type === "highlight") {
    return mark.attrs?.color ? `<mark style="background-color:${String(mark.attrs.color)}">` : "<mark>";
  }
  return delimiters[mark.type] ?? `<${tags[mark.type]}>`;
}
function closeMark(mark: DocMark): string {
  if (mark.type === "link") return `](${String(mark.attrs?.href)})`;
  if (mark.type === "textStyle") return "</span>";
  if (mark.type === "highlight") return "</mark>";
  return delimiters[mark.type] ?? `</${tags[mark.type]}>`;
}

function escapeText(text: string) {
  // A pipe could start a table, and two equals signs a highlight.
  return text.replace(/[\\`*_[\]~<|]/g, "\\$&").replace(/=(?==)|(?<==)=/g, "\\=");
}
/** Characters that would turn the start of a line into something else. */
function escapeLineStart(line: string) {
  return line
    .replace(/^(\s*)(#{1,6}\s|>|[-+]\s)/, (_, space: string, mark: string) =>
      `${space}\\${mark}`)
    // A number is no sign to put a backslash before; the dot or bracket after it is.
    .replace(/^(\s*\d+)([.)]\s)/, "$1\\$2")
    .replace(/^(\s*)([-=]{3,}\s*)$/, "$1\\$2");
}
function codeSpan(text: string) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") || /^ .* $/.test(text) ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** Inline content as Markdown. In a table cell a line cannot break, and a pipe ends the cell. */
function inlineMarkdown(nodes: DocNode[] = [], cell = false): string {
  let out = "", pending = "";
  let open: DocMark[] = [];
  const closeTo = (depth: number) => {
    while (open.length > depth) out += closeMark(open.pop()!);
  };
  const same = sameMark;
  for (const node of nodes) {
    if (node.type === "hardBreak") {
      closeTo(0);
      out += pending.trimEnd() + (cell ? "<br>" : "\\\n");
      pending = "";
      continue;
    }
    if (node.type !== "text" || !node.text) continue;
    const code = node.marks?.some((mark) => mark.type === "code");
    const marks = writable(node.marks);
    // Marks already open stay open in their order; new ones nest inside them.
    const kept = open.filter((mark) => marks.some((other) => same(mark, other)));
    const wanted = [
      ...kept,
      ...marks
        .filter((mark) => !kept.some((other) => same(mark, other)))
        .sort((a, b) => nesting.indexOf(a.type) - nesting.indexOf(b.type)),
    ];
    const lead = code ? "" : /^\s*/.exec(node.text)![0];
    const core = code ? node.text : node.text.slice(lead.length).trimEnd();
    const trail = code ? "" : node.text.slice(lead.length + core.length);
    if (!core) {
      pending += node.text;
      continue;
    }
    let keep = 0;
    while (keep < open.length && keep < wanted.length && same(open[keep]!, wanted[keep]!)) keep++;
    // Space goes outside the marks around it, or they would not count as emphasis.
    closeTo(keep);
    // A line cannot begin with spaces: Markdown would drop them on the way back.
    if (cell || (out && !out.endsWith("\n"))) out += pending + lead;
    for (const mark of wanted.slice(keep)) {
      out += openMark(mark);
      open.push(mark);
    }
    out += code ? (cell ? codeSpan(core).replace(/\|/g, "\\|") : codeSpan(core)) : escapeText(core);
    pending = trail;
  }
  closeTo(0);
  open = [];
  return out + pending;
}

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (letter) => entities[letter]!).replace(/\n/g, " ");
const htmlTags: Record<string, string> = {
  bold: "strong",
  italic: "em",
  strike: "s",
  code: "code",
  ...tags,
};
/** Inline content as HTML, for a table Markdown has no way to draw. */
function inlineHtml(nodes: DocNode[] = []): string {
  const depth = (mark: DocMark) => mark.type === "code" ? nesting.length : nesting.indexOf(mark.type);
  return nodes.map((node) => {
    if (node.type === "hardBreak") return "<br>";
    if (node.type !== "text" || !node.text) return "";
    const code = node.marks?.some((mark) => mark.type === "code");
    return [...writable(node.marks), ...(code ? [{ type: "code" }] : [])]
      // Innermost first: each mark wraps what is already written.
      .sort((a, b) => depth(b) - depth(a))
      .reduce((inner, mark) => {
        if (mark.type === "link") return `<a href="${escapeHtml(String(mark.attrs?.href))}">${inner}</a>`;
        const tag = htmlTags[mark.type];
        return tag ? `<${tag}>${inner}</${tag}>` : openMark(mark) + inner + closeMark(mark);
      }, escapeHtml(node.text));
  }).join("");
}

const aligned = (node: DocNode) => {
  const side = alignment(node.attrs?.textAlign);
  return side ? ` align="${side}"` : "";
};
/**
 * A table in Markdown's own form, when it has one: a header row, no joined
 * cells, and each column set one way.
 */
function pipeTable(rows: DocNode[][]): string | undefined {
  const width = rows[0]?.length ?? 0;
  if (!width || rows.some((row) => row.length !== width)) return;
  const plain = rows.every((row, index) =>
    row.every((cell) =>
      cell.type === (index ? "tableCell" : "tableHeader") &&
      span(cell.attrs?.colspan) === 1 && span(cell.attrs?.rowspan) === 1 &&
      (cell.content ?? []).every((block) => block.type === "paragraph")
    )
  );
  if (!plain) return;
  const sides: string[] = [];
  for (let column = 0; column < width; column++) {
    const found = new Set(
      rows.flatMap((row) => (row[column]!.content ?? []).map((block) => alignment(block.attrs?.textAlign) ?? "")),
    );
    if (found.size > 1 || found.has("justify")) return;
    sides.push([...found][0] ?? "");
  }
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  // Two breaks part the paragraphs of a cell; one is a line break inside one.
  const text = (cell: DocNode) =>
    (cell.content ?? []).map((block) => inlineMarkdown(block.content, true).trim()).join("<br><br>");
  return [
    line(rows[0]!.map(text)),
    line(sides.map((side) => side === "center" ? ":---:" : side === "right" ? "---:" : "---")),
    ...rows.slice(1).map((row) => line(row.map(text))),
  ].join("\n");
}
/** Any other table, as HTML: joined cells, no header row, or cells set differently. */
function htmlTable(rows: DocNode[][]): string {
  const cell = (node: DocNode) => {
    const tag = node.type === "tableHeader" ? "th" : "td";
    const blocks = (node.content ?? []).filter((block) => block.type === "paragraph");
    const spans = (["colspan", "rowspan"] as const)
      .map((key) => span(node.attrs?.[key]) > 1 ? ` ${key}="${span(node.attrs?.[key])}"` : "")
      .join("");
    const one = blocks.length === 1 ? blocks[0]! : undefined;
    const body = one
      ? inlineHtml(one.content)
      : blocks.map((block) => `<p${aligned(block)}>${inlineHtml(block.content)}</p>`).join("");
    return `<${tag}${spans}${one ? aligned(one) : ""}>${body}</${tag}>`;
  };
  return ["<table>", ...rows.map((row) => `<tr>${row.map(cell).join("")}</tr>`), "</table>"].join("\n");
}

/** Pictures of the document being written: each is named once and kept at the end of the file. */
let pictures = new Map<string, number>();
const lists = ["bulletList", "orderedList", "taskList"];
const blank = (node: DocNode) =>
  node.type === "paragraph" && !(node.content ?? []).some((child) => child.type !== "text" || child.text?.trim());

function blockMarkdown(node: DocNode): string {
  switch (node.type) {
    case "paragraph":
      return inlineMarkdown(node.content).split("\n").map(escapeLineStart).join("\n");
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1));
      return `${"#".repeat(level)} ${inlineMarkdown(node.content).replace(/\\?\n/g, " ")}`;
    }
    case "codeBlock": {
      const text = (node.content ?? []).map((child) => child.text ?? "").join("");
      const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
      const fence = "`".repeat(longest + 1);
      // The line end before the closing fence is the fence's own, not the code's.
      const language = /^[\w+#.-]{1,30}$/.test(String(node.attrs?.language ?? ""))
        ? String(node.attrs!.language)
        : "";
      return `${fence}${language}\n${text}${text ? "\n" : ""}${fence}`;
    }
    case "blockquote":
      return blocksMarkdown(node.content).split("\n").map((line) => line ? `> ${line}` : ">").join("\n");
    case "horizontalRule":
      return "---";
    case "image": {
      const src = imageSrc(node.attrs?.src);
      if (!src) return "";
      if (!pictures.has(src)) pictures.set(src, pictures.size + 1);
      const alt = typeof node.attrs?.alt === "string" ? node.attrs.alt.replace(/\s+/g, " ").trim() : "";
      return `![${escapeText(alt)}][image-${pictures.get(src)}]`;
    }
    case "table": {
      const rows = (node.content ?? []).map((row) => row.content ?? []);
      return pipeTable(rows) ?? htmlTable(rows);
    }
    case "bulletList":
    case "orderedList":
    case "taskList": {
      let number = Math.max(0, Number(node.attrs?.start ?? 1) || 0);
      return (node.content ?? []).map((item) => {
        const marker = node.type === "orderedList" ? `${number++}. ` : "- ";
        const box = node.type === "taskList" ? `[${item.attrs?.checked ? "x" : " "}] ` : "";
        const indent = " ".repeat(marker.length);
        const body = blocksMarkdown(item.content, true);
        return marker + box + body.split("\n").map((line, index) => index && line ? indent + line : line).join("\n");
      }).join("\n");
    }
    default:
      return node.content ? blocksMarkdown(node.content) : "";
  }
}
function blocksMarkdown(nodes: DocNode[] = [], tight = false): string {
  // Neighbours set to the same side share one wrapper.
  const groups: { side?: Alignment; nodes: DocNode[] }[] = [];
  for (const node of nodes) {
    const side = node.type === "paragraph" || node.type === "heading"
      ? alignment(node.attrs?.textAlign)
      : undefined;
    const last = groups.at(-1);
    if (side && last?.side === side) last.nodes.push(node);
    else groups.push({ side, nodes: [node] });
  }
  // An empty line between others is kept as a break; Markdown would drop it.
  const one = (node: DocNode, index: number) =>
    blank(node) && nodes.length > 1 && !(tight && !index) ? "<br>" : blockMarkdown(node);
  let out = "", index = 0;
  groups.forEach((group, place) => {
    const first = group.nodes[0]!;
    if (place) {
      // A list straight after its item's first line stays tight; everything else gets a blank line.
      const before = groups[place - 1]!;
      const list = !group.side && lists.includes(first.type);
      out += tight && list && !before.side && before.nodes[0]!.type === "paragraph" ? "\n" : "\n\n";
    }
    const parts = group.nodes.map((node) => one(node, index++));
    out += group.side ? `<div align="${group.side}">\n\n${parts.join("\n\n")}\n\n</div>` : parts[0];
  });
  return out;
}

/** The document as Markdown. */
export function toMarkdown(doc: DocNode): string {
  pictures = new Map();
  const body = blocksMarkdown(doc.content).replace(/[ \t]+$/gm, "").trim();
  const kept = [...pictures].map(([src, number]) => `[image-${number}]: ${src}`);
  pictures = new Map();
  if (!body) return "";
  return kept.length ? `${body}\n\n${kept.join("\n")}\n` : `${body}\n`;
}

function blockText(node: DocNode, depth: number): string[] {
  const inline = (nodes: DocNode[] = []) =>
    nodes.map((child) => child.type === "hardBreak" ? "\n" : child.text ?? "").join("");
  switch (node.type) {
    case "paragraph":
    case "heading":
      return [inline(node.content)];
    case "codeBlock":
      return [inline(node.content)];
    case "horizontalRule":
      return ["---"];
    case "image":
      return typeof node.attrs?.alt === "string" && node.attrs.alt ? [node.attrs.alt] : [];
    case "table":
      // One line a row, cells parted by tabs, as a spreadsheet pastes them.
      return [
        (node.content ?? []).map((row) =>
          (row.content ?? []).map((cell) =>
            (cell.content ?? []).flatMap((child) => blockText(child, 0)).join(" ").replace(/\s+/g, " ")
          ).join("\t")
        ).join("\n"),
      ];
    case "bulletList":
    case "orderedList":
    case "taskList": {
      let number = Math.max(0, Number(node.attrs?.start ?? 1) || 0);
      const lines = (node.content ?? []).map((item) => {
        const marker = node.type === "orderedList"
          ? `${number++}. `
          : node.type === "taskList"
          ? `[${item.attrs?.checked ? "x" : " "}] `
          : "- ";
        const parts = (item.content ?? []).flatMap((child) => blockText(child, depth + 1));
        return "  ".repeat(depth) + marker + parts.join("\n");
      });
      return [lines.join("\n")];
    }
    default:
      return (node.content ?? []).flatMap((child) => blockText(child, depth));
  }
}
/** The document as plain text, with no markup. */
export function toPlainText(doc: DocNode): string {
  const body = (doc.content ?? []).flatMap((node) => blockText(node, 0)).join("\n\n").trim();
  return body ? `${body}\n` : "";
}

// Reading Markdown

const text = (value: string, marks: DocMark[]): DocNode =>
  marks.length ? { type: "text", text: value, marks } : { type: "text", text: value };
/** Pieces of text marked the same way and standing together are one piece, as the editor keeps them. */
function joined(nodes: DocNode[]): DocNode[] {
  const out: DocNode[] = [];
  for (const node of nodes) {
    const last = out.at(-1);
    if (
      node.type === "text" && last?.type === "text" &&
      JSON.stringify(last.marks ?? []) === JSON.stringify(node.marks ?? [])
    ) out[out.length - 1] = { ...last, text: (last.text ?? "") + (node.text ?? "") };
    else out.push(node);
  }
  return out;
}

/** What the file being read brings along: its pictures by name, and what could not be taken. */
let reading = { pictures: new Map<string, string>(), imageChars: IMAGE_CHARS, skipped: 0 };
/** A picture met in the text, or the words that stand for it when it cannot be shown. */
function picture(alt: string, src: string | undefined): DocNode {
  const label = alt.replace(/\\(.)/g, "$1").replace(/\s+/g, " ").trim();
  const kept = imageSrc(src, reading.imageChars);
  if (kept) return { type: "image", attrs: { src: kept, alt: label || null } };
  reading.skipped++;
  return { type: "text", text: label };
}
/** Pictures stand on their own line in a document; inside a line only their words stay. */
function wordsOnly(nodes: DocNode[]): DocNode[] {
  const out: DocNode[] = [];
  for (const node of nodes) {
    const words = node.type === "image" ? String(node.attrs?.alt ?? "") : undefined;
    const last = out.at(-1);
    if (words === undefined) out.push(node);
    // Next to unmarked text the words join it, as if they had been typed there.
    else if (words && last?.type === "text" && !last.marks) out[out.length - 1] = { ...last, text: last.text + words };
    else if (words) out.push({ type: "text", text: words });
  }
  return out;
}

const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: "\u00a0" };
const unescapeHtml = (value: string) =>
  value.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, name: string) => named[name]!);
const attribute = (attrs: string, name: string) =>
  new RegExp(`\\s${name}="([^"]*)"`, "i").exec(attrs)?.[1];
const openTag = /^<(strong|b|em|i|s|del|code|u|sub|sup|mark|span|a)((?:\s+[a-z-]+="[^"]*")*)\s*>/i;
const breakTag = /^<br\s*\/?>/i;
/** The mark an HTML tag stands for; null when the tag is known but adds nothing here. */
function tagMark(name: string, attrs: string): DocMark | null {
  switch (name.toLowerCase()) {
    case "strong":
    case "b":
      return { type: "bold" };
    case "em":
    case "i":
      return { type: "italic" };
    case "s":
    case "del":
      return { type: "strike" };
    case "code":
      return { type: "code" };
    case "u":
      return { type: "underline" };
    case "sub":
      return { type: "subscript" };
    case "sup":
      return { type: "superscript" };
    case "mark": {
      const color = markColour(/background(?:-color)?:\s*(#[0-9a-f]{6})/i.exec(attribute(attrs, "style") ?? "")?.[1]);
      return { type: "highlight", attrs: { color: color ?? null } };
    }
    case "span": {
      const color = textColour(/(?:^|;)\s*color:\s*(#[0-9a-f]{6})/i.exec(attribute(attrs, "style") ?? "")?.[1]);
      return color ? { type: "textStyle", attrs: { color } } : null;
    }
    case "a": {
      const href = linkHref(unescapeHtml(attribute(attrs, "href") ?? ""));
      return href ? { type: "link", attrs: { href } } : null;
    }
    default:
      return null;
  }
}
/**
 * Where the tag opened just before `from` closes, counting the same tag
 * opened again inside it. In Markdown a tag written after a backslash or
 * inside code is text, not a tag.
 */
function closingTag(source: string, from: number, name: string, markdown = false): number {
  const tag = new RegExp(`<(/?)${name}(?=[\\s>])[^>]*>`, "iy");
  let depth = 1;
  for (let index = from; index < source.length; index++) {
    const letter = source[index]!;
    if (markdown && letter === "\\") {
      index++;
      continue;
    }
    if (markdown && letter === "`") {
      const ticks = /^`+/.exec(source.slice(index, index + 64))![0];
      const end = source.indexOf(ticks, index + ticks.length);
      index = (end >= 0 ? end : index) + ticks.length - 1;
      continue;
    }
    if (letter !== "<") continue;
    tag.lastIndex = index;
    const found = tag.exec(source);
    if (!found) continue;
    depth += found[1] ? -1 : 1;
    if (!depth) return index;
    index += found[0].length - 1;
  }
  return -1;
}
const marked = (marks: DocMark[], mark: DocMark | null) =>
  !mark || marks.some((other) => other.type === mark.type) ? marks : [...marks, mark];

/** Inline HTML, as written into a table: tags and entities, with no Markdown inside. */
function parseInlineHtml(source: string, marks: DocMark[] = []): DocNode[] {
  const out: DocNode[] = [];
  let plain = "";
  const flush = () => {
    if (plain) out.push(text(unescapeHtml(plain), marks));
    plain = "";
  };
  for (let index = 0; index < source.length;) {
    const rest = source[index] === "<" ? source.slice(index) : "";
    const broken = rest && breakTag.exec(rest);
    if (broken) {
      flush();
      out.push({ type: "hardBreak" });
      index += broken[0].length;
      continue;
    }
    const open = rest && openTag.exec(rest);
    const end = open ? closingTag(source, index + open[0].length, open[1]!) : -1;
    if (open && end >= 0) {
      const mark = tagMark(open[1]!, open[2] ?? "");
      const inner = source.slice(index + open[0].length, end);
      flush();
      // Code holds text only, and no other mark goes with it.
      if (mark?.type === "code") out.push(text(unescapeHtml(inner.replace(/<[^>]*>/g, "")), [mark]));
      else out.push(...parseInlineHtml(inner, marked(marks, mark)));
      index = source.indexOf(">", end) + 1;
      continue;
    }
    plain += source[index] === "\n" ? " " : source[index];
    index++;
  }
  flush();
  return joined(out.filter((node) => node.type !== "text" || node.text));
}

/** Where `delimiter` closes after `from`, skipping code and escapes; -1 when it never does. */
function closing(source: string, from: number, delimiter: string): number {
  const mark = delimiter[0]!;
  for (let index = from; index < source.length; index++) {
    const letter = source[index]!;
    if (letter === "\\") {
      index++;
      continue;
    }
    if (letter === "`") {
      const ticks = /^`+/.exec(source.slice(index))![0];
      const end = source.indexOf(ticks, index + ticks.length);
      if (end >= 0) index = end + ticks.length - 1;
      continue;
    }
    if (letter !== mark) continue;
    let run = 1;
    while (source[index + run] === mark) run++;
    const closes = index > from && !/\s/.test(source[index - 1]!) &&
      !(mark === "_" && /\w/.test(source[index + run] ?? ""));
    if (closes) {
      // The end of a longer run closes the outer pair, as in "***both***".
      if (delimiter.length === 2 && run >= 2) return index + run - 2;
      if (delimiter.length === 1 && run !== 2) return index + run - 1;
    }
    index += run - 1;
  }
  return -1;
}

const dataImage = /^!\[((?:\\.|[^\]\\])*)\]\(\s*<?(data:image\/[a-z]+;base64,[A-Za-z0-9+/=]*)>?\s*\)/;
const namedImage = /^!\[((?:\\.|[^\]\\])*)\]\[([^\]\n]{1,80})\]/;

function parseInline(source: string, marks: DocMark[] = []): DocNode[] {
  const out: DocNode[] = [];
  let plain = "";
  const flush = () => {
    if (plain) out.push(text(plain, marks));
    plain = "";
  };
  const has = (type: string) => marks.some((mark) => mark.type === type);
  for (let index = 0; index < source.length;) {
    const letter = source[index]!, rest = source.slice(index);
    if (letter === "\\" && index + 1 < source.length) {
      if (source[index + 1] === "\n") {
        flush();
        out.push({ type: "hardBreak" });
      } else if (/[!-/:-@[-`{-~]/.test(source[index + 1]!)) plain += source[index + 1];
      else plain += letter + source[index + 1];
      index += 2;
      continue;
    }
    if (letter === "\n") {
      // Two spaces before a line end is a break; otherwise lines run together.
      const hard = / {2,}$/.test(plain);
      plain = plain.trimEnd();
      if (hard) {
        flush();
        out.push({ type: "hardBreak" });
      } else plain += " ";
      index++;
      continue;
    }
    if (letter === "`") {
      const run = /^`+/.exec(rest)![0];
      const end = source.indexOf(run, index + run.length);
      if (end >= 0 && source[end + run.length] !== "`") {
        let code = source.slice(index + run.length, end).replace(/\n/g, " ");
        if (/^ .* $/.test(code) && code.trim()) code = code.slice(1, -1);
        flush();
        if (code) out.push(text(code, [{ type: "code" }]));
        index = end + run.length;
        continue;
      }
      plain += run;
      index += run.length;
      continue;
    }
    if (letter === "!" && rest[1] === "[") {
      // A picture the file carries itself, in the line or named at the end of the file.
      const carried = dataImage.exec(rest), listed = carried ? null : namedImage.exec(rest);
      const src = carried?.[2] ?? reading.pictures.get(listed?.[2]?.trim().toLowerCase() ?? "");
      const found = carried ?? (src ? listed : null);
      if (found) {
        flush();
        const node = picture(found[1] ?? "", src);
        if (node.type === "image") out.push(node);
        else plain += node.text ?? "";
        index += found[0].length;
        continue;
      }
    }
    if (letter === "<") {
      const broken = breakTag.exec(rest);
      if (broken) {
        flush();
        out.push({ type: "hardBreak" });
        index += broken[0].length;
        continue;
      }
      const open = openTag.exec(rest);
      const end = open ? closingTag(source, index + open[0].length, open[1]!, true) : -1;
      if (open && end >= 0) {
        const mark = tagMark(open[1]!, open[2] ?? "");
        const inner = source.slice(index + open[0].length, end);
        flush();
        if (mark?.type === "code") {
          const code = unescapeHtml(inner.replace(/<[^>]*>/g, "").replace(/\n/g, " "));
          if (code) out.push(text(code, [mark]));
        } else out.push(...parseInline(inner, marked(marks, mark)));
        index = source.indexOf(">", end) + 1;
        continue;
      }
    }
    if (!has("link")) {
      const image = letter === "!" && rest[1] === "[";
      const link = /^\[((?:\\.|[^\]\\])*)\]\(\s*(?:<([^>\n]*)>|((?:[^\s()\\]|\\.|\([^\s()]*\))*))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/
        .exec(image ? rest.slice(1) : rest);
      if (link && (letter === "[" || image)) {
        const href = linkHref((link[2] ?? link[3] ?? "").replace(/\\(.)/g, "$1"));
        const label = link[1] || href || "";
        if (href && label) {
          flush();
          out.push(...parseInline(label, [...marks, { type: "link", attrs: { href } }]));
          index += link[0].length + (image ? 1 : 0);
          continue;
        }
      }
      const auto = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(rest) ??
        (/(^|[\s(])$/.test(source.slice(0, index)) ? /^(https?:\/\/[^\s<>]+)/i.exec(rest) : null);
      if (auto) {
        // Punctuation that ends the sentence is not part of the address.
        const bare = !auto[0].startsWith("<");
        const address = bare ? auto[1]!.replace(/[.,;:!?)\]'"*_~]+$/, "") : auto[1]!;
        const href = linkHref(address);
        if (href) {
          flush();
          out.push(text(address, [...marks, { type: "link", attrs: { href } }]));
          index += bare ? address.length : auto[0].length;
          continue;
        }
      }
    }
    const delimiter = rest.startsWith("**") || rest.startsWith("__")
      ? rest.slice(0, 2)
      : rest.startsWith("~~") || rest.startsWith("==")
      ? rest.slice(0, 2)
      : letter === "*" || letter === "_"
      ? letter
      : "";
    if (delimiter) {
      const type = delimiter === "~~"
        ? "strike"
        : delimiter === "=="
        ? "highlight"
        : delimiter.length === 2
        ? "bold"
        : "italic";
      const opens = /\S/.test(source[index + delimiter.length] ?? "") &&
        !(delimiter[0] === "_" && /\w/.test(source[index - 1] ?? ""));
      const end = opens && !has(type) ? closing(source, index + delimiter.length, delimiter) : -1;
      if (end > index + delimiter.length) {
        flush();
        const mark: DocMark = type === "highlight" ? { type, attrs: { color: null } } : { type };
        out.push(...parseInline(source.slice(index + delimiter.length, end), [...marks, mark]));
        index = end + delimiter.length;
        continue;
      }
      plain += delimiter;
      index += delimiter.length;
      continue;
    }
    plain += letter;
    index++;
  }
  flush();
  return joined(out);
}

const fenceStart = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$/;
const headingLine = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
const ruleLine = /^ {0,3}([-*_])(?: *\1){2,} *$/;
const quoteLine = /^ {0,3}> ?/;
const itemLine = /^( {0,3})([-*+]|\d{1,9}[.)])( +|$)(.*)$/;
const boxStart = /^\[([ xX])\](?: +|$)/;
const alignStart = /^ {0,3}<div align="(left|center|right|justify)">\s*$/i;
const alignEnd = /^ {0,3}<\/div>\s*$/i;
const alignedLine = /^ {0,3}<p align="(left|center|right|justify)">(.*)<\/p>\s*$/i;
const tableStart = /^ {0,3}<table>\s*$/i;
const dividerLine = /^ {0,3}\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const startsBlock = (line: string) =>
  fenceStart.test(line) || headingLine.test(line) || ruleLine.test(line) ||
  quoteLine.test(line) || itemLine.test(line) || alignStart.test(line) ||
  alignEnd.test(line) || alignedLine.test(line) || tableStart.test(line);
const indentOf = (line: string) => /^ */.exec(line)![0].length;

/** The cells of one table row. A pipe written with a backslash is part of its cell. */
function rowCells(line: string): string[] | undefined {
  const cells: string[] = [];
  let cell = "", pipes = 0;
  const row = line.trim();
  for (let index = 0; index < row.length; index++) {
    const letter = row[index]!;
    if (letter === "\\" && index + 1 < row.length) {
      cell += row[index + 1] === "|" ? "|" : letter + row[index + 1];
      index++;
    } else if (letter === "|") {
      pipes++;
      // The pipe a row may begin with opens no cell.
      if (index) cells.push(cell);
      cell = "";
    } else cell += letter;
  }
  if (!pipes) return;
  if (cell.trim() || !row.endsWith("|")) cells.push(cell);
  return cells.map((item) => item.trim());
}
/** The sides a table's divider row sets its columns to, when `line` is one. */
function dividerSides(line: string): (Alignment | undefined)[] | undefined {
  if (!dividerLine.test(line) || !line.includes("-")) return;
  const cells = rowCells(line.includes("|") ? line : `|${line}|`);
  if (!cells?.length || !cells.every((cell) => /^:?-+:?$/.test(cell))) return;
  return cells.map((cell) =>
    cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : undefined
  );
}
const paragraphOf = (content: DocNode[], side?: Alignment): DocNode => ({
  type: "paragraph",
  ...(side ? { attrs: { textAlign: side } } : {}),
  ...(content.length ? { content } : {}),
});
const cellNode = (type: string, blocks: DocNode[], spans: { colspan?: number; rowspan?: number } = {}): DocNode => ({
  type,
  attrs: { colspan: spans.colspan ?? 1, rowspan: spans.rowspan ?? 1 },
  content: blocks.length ? blocks : [{ type: "paragraph" }],
});
function pipeCell(type: string, source: string, side: Alignment | undefined): DocNode {
  return cellNode(
    type,
    source.split(/<br\s*\/?>\s*<br\s*\/?>/i).map((part) =>
      paragraphOf(wordsOnly(parseInline(part.trim())), side)
    ),
  );
}
/** A table written as HTML, back into rows and cells. */
function parseHtmlTable(source: string): DocNode | undefined {
  const rows: DocNode[] = [];
  for (const row of source.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells: DocNode[] = [];
    for (const cell of row[1]!.matchAll(/<(t[hd])((?:\s+[a-z-]+="[^"]*")*)\s*>([\s\S]*?)<\/\1>/gi)) {
      const attrs = cell[2] ?? "", body = cell[3] ?? "";
      const blocks = [...body.matchAll(/<p((?:\s+[a-z-]+="[^"]*")*)\s*>([\s\S]*?)<\/p>/gi)].map((block) =>
        paragraphOf(parseInlineHtml(block[2]!.trim()), alignment(attribute(block[1] ?? "", "align")))
      );
      cells.push(cellNode(
        cell[1]!.toLowerCase() === "th" ? "tableHeader" : "tableCell",
        blocks.length ? blocks : [paragraphOf(parseInlineHtml(body.trim()), alignment(attribute(attrs, "align")))],
        { colspan: span(attribute(attrs, "colspan")), rowspan: span(attribute(attrs, "rowspan")) },
      ));
    }
    if (cells.length) rows.push({ type: "tableRow", content: cells });
  }
  return rows.length ? { type: "table", content: rows } : undefined;
}
/** A line of text and pictures: the text as paragraphs, each picture as a block between them. */
function paragraphs(content: DocNode[], side?: Alignment): DocNode[] {
  if (!content.some((node) => node.type === "image")) {
    // A line holding only a break is an empty line kept on purpose.
    const empty = content.length === 1 && content[0]!.type === "hardBreak";
    return [paragraphOf(empty ? [] : content, side)];
  }
  const out: DocNode[] = [];
  let run: DocNode[] = [];
  const flush = () => {
    while (run[0] && (run[0].type === "hardBreak" || !run[0].text?.trim())) run.shift();
    while (run.at(-1) && (run.at(-1)!.type === "hardBreak" || !run.at(-1)!.text?.trim())) run.pop();
    if (run.length) out.push(paragraphOf(run, side));
    run = [];
  };
  for (const node of content) {
    if (node.type !== "image") run.push(node);
    else {
      flush();
      out.push(node);
    }
  }
  flush();
  return out;
}

function parseBlocks(lines: string[], depth = 0): DocNode[] {
  const out: DocNode[] = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index]!;
    if (!line.trim()) {
      index++;
      continue;
    }
    const fence = fenceStart.exec(line);
    if (fence) {
      const body: string[] = [];
      const close = new RegExp(`^ {0,3}${fence[1]![0] === "`" ? "`" : "~"}{${fence[1]!.length},}\\s*$`);
      index++;
      while (index < lines.length && !close.test(lines[index]!)) body.push(lines[index++]!);
      index++;
      const code = body.join("\n");
      out.push({
        type: "codeBlock",
        attrs: { language: fence[2] || null },
        ...(code ? { content: [{ type: "text", text: code }] } : {}),
      });
      continue;
    }
    if (ruleLine.test(line)) {
      out.push({ type: "horizontalRule" });
      index++;
      continue;
    }
    const heading = headingLine.exec(line);
    if (heading) {
      const content = wordsOnly(parseInline(heading[2] ?? ""));
      out.push({
        type: "heading",
        attrs: { level: Math.min(HEADING_LEVELS, heading[1]!.length) },
        ...(content.length ? { content } : {}),
      });
      index++;
      continue;
    }
    const wrapper = alignStart.exec(line);
    if (wrapper && depth < 8) {
      // Everything up to the matching end is set to this side.
      const inner: string[] = [];
      let open = 1;
      for (index++; index < lines.length; index++) {
        if (alignStart.test(lines[index]!)) open++;
        else if (alignEnd.test(lines[index]!) && !--open) break;
        inner.push(lines[index]!);
      }
      index++;
      const side = alignment(wrapper[1]!.toLowerCase());
      out.push(...parseBlocks(inner, depth + 1).map((node) =>
        side && (node.type === "paragraph" || node.type === "heading") && !node.attrs?.textAlign
          ? { ...node, attrs: { ...node.attrs, textAlign: side } }
          : node
      ));
      continue;
    }
    if (alignEnd.test(line)) {
      // An end with nothing open: not ours, and not worth showing.
      index++;
      continue;
    }
    const single = alignedLine.exec(line);
    if (single) {
      out.push(...paragraphs(parseInline(single[2]!.trim()), alignment(single[1]!.toLowerCase())));
      index++;
      continue;
    }
    if (tableStart.test(line)) {
      const body: string[] = [];
      while (index < lines.length && !/<\/table>/i.test(lines[index]!)) body.push(lines[index++]!);
      if (index < lines.length) body.push(lines[index++]!);
      const table = parseHtmlTable(body.join("\n"));
      if (table) out.push(table);
      continue;
    }
    const header = line.includes("|") ? rowCells(line) : undefined;
    const sides = header && index + 1 < lines.length ? dividerSides(lines[index + 1]!) : undefined;
    if (header && sides && header.length === sides.length) {
      const rows = [header];
      for (index += 2; index < lines.length && lines[index]!.trim() && !startsBlock(lines[index]!); index++) {
        const cells = rowCells(lines[index]!) ?? [lines[index]!.trim()];
        // Short rows are filled and long ones cut, so the table stays a rectangle.
        rows.push(sides.map((_, column) => cells[column] ?? ""));
      }
      out.push({
        type: "table",
        content: rows.map((cells, row) => ({
          type: "tableRow",
          content: cells.map((cell, column) => pipeCell(row ? "tableCell" : "tableHeader", cell, sides[column])),
        })),
      });
      continue;
    }
    if (quoteLine.test(line) && depth < 8) {
      const inner: string[] = [];
      while (
        index < lines.length &&
        (quoteLine.test(lines[index]!) ||
          (lines[index]!.trim() && inner.at(-1)?.trim() && !startsBlock(lines[index]!)))
      ) inner.push(lines[index++]!.replace(quoteLine, ""));
      const content = parseBlocks(inner, depth + 1);
      out.push({ type: "blockquote", content: content.length ? content : [{ type: "paragraph" }] });
      continue;
    }
    const first = itemLine.exec(line);
    if (first && depth < 8) {
      const ordered = /\d/.test(first[2]!);
      // Items with a box make a task list; a plain item after them starts a list of its own.
      const boxed = !ordered && boxStart.test(first[4]!);
      const items: DocNode[] = [];
      while (index < lines.length) {
        const item = itemLine.exec(lines[index]!);
        if (!item || /\d/.test(item[2]!) !== ordered || ruleLine.test(lines[index]!)) break;
        const box = ordered ? null : boxStart.exec(item[4]!);
        if (Boolean(box) !== boxed) break;
        const gap = item[3]!.length;
        const inset = item[1]!.length + item[2]!.length + (gap >= 1 && gap <= 4 ? gap : 1);
        const body = [box ? item[4]!.slice(box[0].length) : item[4]!];
        index++;
        while (index < lines.length) {
          const next = lines[index]!;
          if (!next.trim()) {
            // A blank line stays in the item only when indented text follows it.
            let ahead = index + 1;
            while (ahead < lines.length && !lines[ahead]!.trim()) ahead++;
            if (ahead < lines.length && indentOf(lines[ahead]!) >= inset) {
              body.push("");
              index++;
              continue;
            }
            break;
          }
          if (indentOf(next) >= inset) body.push(next.slice(inset));
          else if (!startsBlock(next) && body.at(-1)?.trim()) body.push(next.trim());
          else break;
          index++;
        }
        const content = parseBlocks(body, depth + 1);
        // The editor's list items always begin with a paragraph.
        if (content[0]?.type !== "paragraph") content.unshift({ type: "paragraph" });
        items.push(
          box
            ? { type: "taskItem", attrs: { checked: box[1] !== " " }, content }
            : { type: "listItem", content },
        );
        while (index < lines.length && !lines[index]!.trim()) {
          // Blank lines between items do not end the list.
          let ahead = index;
          while (ahead < lines.length && !lines[ahead]!.trim()) ahead++;
          const more = ahead < lines.length ? itemLine.exec(lines[ahead]!) : null;
          if (more && /\d/.test(more[2]!) === ordered && !ruleLine.test(lines[ahead]!)) index = ahead;
          else break;
        }
      }
      const start = ordered ? Number.parseInt(first[2]!, 10) : 1;
      out.push(
        ordered
          ? { type: "orderedList", attrs: { start: Number.isFinite(start) ? start : 1 }, content: items }
          : boxed
          ? { type: "taskList", content: items }
          : { type: "bulletList", content: items },
      );
      continue;
    }
    const paragraph = [line.trimStart()];
    index++;
    while (
      index < lines.length && lines[index]!.trim() && !startsBlock(lines[index]!) &&
      // A table may follow a line of text without a gap.
      !(lines[index]!.includes("|") && index + 1 < lines.length && dividerSides(lines[index + 1]!) &&
        rowCells(lines[index]!)?.length === dividerSides(lines[index + 1]!)!.length)
    ) paragraph.push(lines[index++]!.trimStart());
    out.push(...paragraphs(parseInline(paragraph.join("\n").replace(/\s+$/, ""))));
  }
  return out;
}

/** The largest Markdown file opened. Its pictures are inside it, so it can be as large as a board's file. */
export const DOC_FILE_BYTES = 24 * 1024 * 1024;

const pictureLine = /^ {0,3}\[([^\]\n]{1,80})\]:\s*<?(data:image\/[a-z]+;base64,[A-Za-z0-9+/=]*)>?\s*$/;
export interface ReadLimits {
  /** The largest picture a document may hold here, in bytes. Larger ones are left out. */
  imageBytes?: number;
}
/** A Markdown file as a document, and how many of its pictures could not be taken. */
export function readMarkdown(source: string, limits: ReadLimits = {}): { doc: DocNode; skipped: number } {
  const all = source.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  reading = {
    pictures: new Map(),
    // Base64 writes three bytes as four letters.
    imageChars: limits.imageBytes ? Math.ceil(limits.imageBytes / 3) * 4 + 64 : IMAGE_CHARS,
    skipped: 0,
  };
  // Pictures are named in the text and kept at the end of the file. Lines of code are left alone.
  const lines: string[] = [];
  let fence: RegExp | undefined;
  for (const line of all) {
    if (fence) {
      if (fence.test(line)) fence = undefined;
    } else {
      const opens = line.length < 200 ? fenceStart.exec(line) : null;
      if (opens) fence = new RegExp(`^ {0,3}${opens[1]![0] === "`" ? "`" : "~"}{${opens[1]!.length},}\\s*$`);
      const kept = opens ? null : pictureLine.exec(line);
      if (kept) {
        reading.pictures.set(kept[1]!.trim().toLowerCase(), kept[2]!);
        continue;
      }
    }
    lines.push(line);
  }
  const content = parseBlocks(lines);
  const skipped = reading.skipped;
  reading = { pictures: new Map(), imageChars: IMAGE_CHARS, skipped: 0 };
  return { doc: { type: "doc", content: content.length ? content : [{ type: "paragraph" }] }, skipped };
}
/** A Markdown file as a document. Never fails: what is not understood stays as text. */
export const fromMarkdown = (source: string, limits?: ReadLimits): DocNode =>
  readMarkdown(source, limits).doc;

/**
 * Whether text on the clipboard was written as Markdown. Asked before a paste,
 * so that pasted Markdown arrives as formatting and ordinary prose stays as it is.
 */
export function looksLikeMarkdown(source: string): boolean {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  return lines.some((line, index) =>
    line.length < 2000 && (
      /^ {0,3}(`{3,}|~{3,})/.test(line) ||
      /^ {0,3}#{1,6} +\S/.test(line) ||
      /^ {0,3}> ?\S/.test(line) ||
      /^ {0,3}([-*+]|\d{1,9}[.)]) +\S/.test(line) ||
      (line.includes("|") && index + 1 < lines.length && Boolean(dividerSides(lines[index + 1]!))) ||
      /\*\*[^*\s][^*]*\*\*|__[^_\s][^_]*__|~~[^~\s][^~]*~~|`[^`]+`/.test(line) ||
      /!?\[[^\]]+\]\((?:https?:\/\/|mailto:|data:image\/)[^)\s]+\)/.test(line)
    )
  );
}

/** A plain text file as a document: one paragraph per block of lines, line breaks kept. */
export function fromPlainText(source: string): DocNode {
  const blocks = source.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").split(/\n{2,}/);
  const content: DocNode[] = [];
  for (const block of blocks) {
    const lines = block.replace(/\n+$/, "").split("\n");
    if (!block.trim()) continue;
    const inline: DocNode[] = [];
    lines.forEach((line, index) => {
      if (index) inline.push({ type: "hardBreak" });
      if (line) inline.push({ type: "text", text: line });
    });
    content.push(inline.length ? { type: "paragraph", content: inline } : { type: "paragraph" });
  }
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}
