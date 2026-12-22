import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import {
  fenceClosing,
  fenceOpening,
  fences,
  keysText,
  languageAttr,
  languageChoices,
  languageId,
} from "../utils/together/docEditor";
import { docExtensions } from "../utils/together/docSchema";
import type { DocNode } from "../utils/together/markdown";

const schema = getSchema(docExtensions());
const code = schema.nodes.codeBlock!;

/** A document with the caret at the end of the block numbered `block`, ready to be typed into. */
function open(content: DocNode[], block: number) {
  const doc = schema.nodeFromJSON({ type: "doc", content });
  let end = 0;
  for (let index = 0; index <= block; index++) end += doc.child(index).nodeSize;
  return EditorState.create({
    doc,
    plugins: [fences(code)],
    selection: TextSelection.create(doc, end - 1),
  });
}
/** Types text at the caret, as one step each, and lets the plugin answer. */
function type(state: EditorState, text: string) {
  for (const letter of text) state = state.applyTransaction(state.tr.insertText(letter)).state;
  return state;
}
/** Splits the block at the caret, as Enter does on keyboards that send no key. */
const split = (state: EditorState) => state.applyTransaction(state.tr.split(state.selection.from)).state;
/** Blocks as the editor holds them, defaults filled in, so that two ways of writing one document compare equal. */
const whole = (content: DocNode[]) =>
  JSON.parse(JSON.stringify(schema.nodeFromJSON({ type: "doc", content }).toJSON())).content as DocNode[];
const blocks = (state: EditorState) => whole((state.doc.toJSON() as DocNode).content ?? []);
const same = (state: EditorState, expected: DocNode[]) => assert.deepEqual(blocks(state), whole(expected));
const p = (text?: string): DocNode => ({ type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) });
const pre = (text: string, language: string | null = null): DocNode => ({
  type: "codeBlock",
  attrs: { language },
  ...(text ? { content: [{ type: "text", text }] } : {}),
});

test("a fence line names a code block and its language", () => {
  assert.deepEqual(fenceOpening("```"), { language: null });
  assert.deepEqual(fenceOpening("```js"), { language: "js" });
  assert.deepEqual(fenceOpening("``` TypeScript  "), { language: "typescript" });
  assert.deepEqual(fenceOpening("~~~c++"), { language: "c++" });
  assert.deepEqual(fenceOpening("````c#"), { language: "c#" });
  assert.equal(fenceOpening("``js"), undefined);
  assert.equal(fenceOpening("```js and more"), undefined);
  assert.equal(fenceOpening("text ```js"), undefined);
  assert.equal(fenceClosing("```"), true);
  assert.equal(fenceClosing("~~~  "), true);
  assert.equal(fenceClosing("```js"), false);
});

test("a fence typed as its own line becomes a code block when the line is ended", () => {
  const state = split(type(open([p("Before"), p()], 1), "```js"));
  same(state, [p("Before"), pre("", "js")]);
  assert.equal(state.selection.$from.parent.type, code);
  same(type(state, "let a = 1;"), [p("Before"), pre("let a = 1;", "js")]);
});

test("a fence with no language makes a plain code block", () => {
  same(split(type(open([p()], 0), "```")), [pre("")]);
});

test("a line that only starts like a fence stays text", () => {
  const state = split(type(open([p()], 0), "```js is a language"));
  same(state, [p("```js is a language"), p()]);
});

test("a fence typed inside a code block names its language and is not kept as text", () => {
  const state = type(open([pre("")], 0), "```ts\nconst a = 1;");
  same(state, [pre("const a = 1;", "ts")]);
  // A second fence further down is code like any other line.
  same(type(open([pre("a")], 0), "\n```js\nb"), [pre("a\n```js\nb")]);
});

test("a closing fence ends the code block and typing carries on under it", () => {
  const state = type(open([pre("", "js"), p("After")], 0), "let a;\n```\n");
  same(state, [pre("let a;", "js"), p(), p("After")]);
  assert.equal(state.selection.$from.parent.type.name, "paragraph");
  // An empty line that is already under the block is used, not added to.
  const last = type(open([pre("", "js"), p()], 0), "let a;\n```\n");
  same(last, [pre("let a;", "js"), p()]);
  same(type(last, "next"), [pre("let a;", "js"), p("next")]);
  same(type(state, "next"), [pre("let a;", "js"), p("next"), p("After")]);
});

test("backticks in the middle of code are left alone", () => {
  const state = open([pre("a\n\nb")], 0);
  const middle = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)));
  same(type(middle, "```\n"), [pre("a\n```\n\nb")]);
});

test("what other people type is not rewritten", async () => {
  const { ySyncPluginKey } = await import("@tiptap/y-tiptap");
  let state = type(open([p()], 0), "```js");
  const tr = state.tr.split(state.selection.from).setMeta(ySyncPluginKey, { isChangeOrigin: true });
  state = state.applyTransaction(tr).state;
  same(state, [p("```js"), p()]);
});

test("the picker knows a language by its other names", () => {
  assert.equal(languageId("js"), "javascript");
  assert.equal(languageId("TS"), "typescript");
  assert.equal(languageId("c++"), "cpp");
  assert.equal(languageId("html"), "xml");
  assert.equal(languageId(null), "plaintext");
  assert.equal(languageId("text"), "plaintext");
  assert.equal(languageId("zig"), "zig");
  assert.equal(languageAttr("plaintext"), null);
  assert.equal(languageAttr("rust"), "rust");
  assert.ok(languageChoices("js").some(([id, label]) => id === "javascript" && label === "JavaScript"));
  assert.ok(!languageChoices("js").some(([id]) => id === "js"));
  // A language that is not offered is still shown as what it is.
  assert.deepEqual(languageChoices("zig").at(-1), ["zig", "zig"]);
});

test("shortcuts are written the way the keyboard shows them", () => {
  assert.equal(keysText("Mod-b", false), "Ctrl+B");
  assert.equal(keysText("Mod-Shift-8", false), "Ctrl+Shift+8");
  assert.equal(keysText("Mod-Alt-t", false), "Ctrl+Alt+T");
  assert.equal(keysText("Shift-Tab", false), "Shift+Tab");
  assert.equal(keysText("Mod-\\", false), "Ctrl+\\");
  assert.equal(keysText("Mod-b", true), "⌘B");
  assert.equal(keysText("Mod-Shift-8", true), "⇧⌘8");
  assert.equal(keysText("Mod-Alt-t", true), "⌥⌘T");
});
