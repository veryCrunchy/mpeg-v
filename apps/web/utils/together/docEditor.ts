import {
  Extension,
  InputRule,
  textblockTypeInputRule,
  type AnyExtension,
  type Editor,
  type NodeViewRenderer,
} from "@tiptap/core";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { Fragment, type Node as DocPart, type NodeType } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import lua from "highlight.js/lib/languages/lua";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scss from "highlight.js/lib/languages/scss";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { createLowlight } from "lowlight";
import type { Component } from "vue";
import { looksLikeMarkdown, readMarkdown, type DocNode } from "./markdown";

/**
 * What only the editor needs on top of the shared document: code colours, what
 * typing and pasting Markdown turns into, and the shortcuts.
 */

/** One button or menu line of the editor. */
export interface DocEntry {
  id: string;
  label: string;
  icon?: Component;
  /** Its shortcut, as shown to the person. */
  keys?: string;
  /** Whether it applies where the caret is. Left out for things that are not on or off. */
  on?: boolean;
  off?: boolean;
  run?: () => void;
  /** Further choices, shown as a menu. */
  items?: DocEntry[];
  /** A colour shown as a dot. */
  colour?: string;
  /** The choices are colours, laid out in a grid. */
  grid?: boolean;
  /** A line above this one. */
  rule?: boolean;
}

// Code

const PLAIN = "plaintext";
/** The languages the picker offers: the name kept in the document, its label, other names for it. */
const offered: [id: string, label: string, ...also: string[]][] = [
  [PLAIN, "Plain text", "text", "txt", "plain"],
  ["bash", "Bash", "sh", "shell", "zsh"],
  ["c", "C", "h"],
  ["cpp", "C++", "c++", "cc", "hpp", "cxx"],
  ["csharp", "C#", "c#", "cs"],
  ["css", "CSS"],
  ["diff", "Diff", "patch"],
  ["go", "Go", "golang"],
  ["xml", "HTML, XML", "html", "svg", "xhtml", "vue"],
  ["ini", "INI, TOML", "toml"],
  ["java", "Java"],
  ["javascript", "JavaScript", "js", "jsx", "mjs", "cjs"],
  ["json", "JSON", "jsonc", "json5"],
  ["kotlin", "Kotlin", "kt"],
  ["lua", "Lua"],
  ["markdown", "Markdown", "md"],
  ["php", "PHP"],
  ["python", "Python", "py"],
  ["ruby", "Ruby", "rb"],
  ["rust", "Rust", "rs"],
  ["scss", "SCSS"],
  ["sql", "SQL"],
  ["swift", "Swift"],
  ["typescript", "TypeScript", "ts", "tsx"],
  ["yaml", "YAML", "yml"],
];
const byName = new Map(offered.flatMap(([id, , ...also]) => [id, ...also].map((name) => [name, id] as const)));

/** The picker's name for a block's language. A language it does not offer keeps its own name. */
export function languageId(value: unknown): string {
  const name = typeof value === "string" ? value.trim().toLowerCase() : "";
  return name ? byName.get(name) ?? name : PLAIN;
}
/** What the picker lists, with a block's own language added when it is not one of them. */
export function languageChoices(value: unknown): [string, string][] {
  const id = languageId(value);
  const list = offered.map(([name, label]) => [name, label] as [string, string]);
  return byName.has(id) ? list : [...list, [id, id]];
}
/** What a picked language is kept as: nothing for plain text. */
export const languageAttr = (id: string) => (id === PLAIN ? null : id);

const lowlight = createLowlight({
  bash, c, cpp, csharp, css, diff, go, ini, java, javascript, json, kotlin, lua, markdown,
  php, python, ruby, rust, scss, sql, swift, typescript, xml, yaml,
});
lowlight.registerAlias({ xml: ["vue"], json: ["jsonc", "json5"] });
// A block with no language, or one that is not offered, stays plain. Guessing
// would colour prose as code and change as people type.
const painter = {
  highlight: lowlight.highlight,
  highlightAuto: (text: string) => ({ type: "root", children: [{ type: "text", value: text }] }),
  listLanguages: lowlight.listLanguages,
  registered: lowlight.registered,
};

const NAME = "[\\w+#.-]{0,30}";
const OPENING = new RegExp(`^(?:\`{3,}|~{3,})[ \\t]*(${NAME})[ \\t]*$`);
/** A line that starts a code block: three backticks or tildes, then maybe a language. */
export function fenceOpening(line: string): { language: string | null } | undefined {
  const match = OPENING.exec(line);
  return match ? { language: match[1]!.toLowerCase() || null } : undefined;
}
/** A line that ends a code block. */
export const fenceClosing = (line: string) => /^(?:`{3,}|~{3,})[ \t]*$/.test(line);

/**
 * Fences typed where the stock rule does not see them: on keyboards that send
 * no Enter key, and inside a block that is already code.
 */
export function fences(code: NodeType) {
  return new Plugin({
    key: new PluginKey("docFences"),
    appendTransaction(transactions, before, after) {
      if (!transactions.some((tr) => tr.docChanged)) return null;
      // Only what this person types. Others' changes arrive already settled.
      if (transactions.some((tr) => tr.getMeta(ySyncPluginKey))) return null;
      if (!after.selection.empty || !before.selection.empty) return null;
      const $now = after.selection.$from, $was = before.selection.$from;
      if ($now.parent.type === code) {
        if ($was.parent.type !== code || $now.start() !== $was.start()) return null;
        const text = $now.parent.textContent, at = $now.parentOffset;
        if (at !== $was.parentOffset + 1 || text[at - 1] !== "\n") return null;
        const lineStart = text.lastIndexOf("\n", at - 2) + 1;
        const line = text.slice(lineStart, at - 1);
        const start = $now.start();
        if (lineStart === 0) {
          // A fence as the first line names the language and goes.
          const opening = fenceOpening(line);
          if (!opening) return null;
          const tr = after.tr.delete(start, start + at);
          if (opening.language) {
            tr.setNodeMarkup($now.before(), undefined, { ...$now.parent.attrs, language: opening.language });
          }
          return tr;
        }
        if (at !== text.length || !fenceClosing(line)) return null;
        // A fence as the last line ends the block; typing carries on under it.
        const tr = after.tr.delete(start + lineStart - 1, start + at);
        const under = tr.mapping.map($now.after());
        const next = tr.doc.resolve(under).nodeAfter;
        // An empty line already under the block is the one to carry on in.
        if (!next || next.type !== after.schema.nodes.paragraph || next.content.size) {
          tr.insert(under, after.schema.nodes.paragraph!.create());
        }
        return tr.setSelection(TextSelection.create(tr.doc, under + 1)).scrollIntoView();
      }
      // A line that is only a fence, then a new line under it.
      const paragraph = after.schema.nodes.paragraph;
      if ($now.parent.type !== paragraph || $now.parent.content.size || $now.depth < 1) return null;
      if ($was.parent.type !== paragraph || $was.parentOffset !== $was.parent.content.size) return null;
      const index = $now.index(-1), holder = $now.node(-1);
      const above = index ? holder.child(index - 1) : undefined;
      if (!above || above.type !== paragraph || above.textContent !== $was.parent.textContent) return null;
      const opening = fenceOpening(above.textContent);
      if (!opening || !holder.canReplaceWith(index - 1, index + 1, code)) return null;
      const from = $now.before() - above.nodeSize;
      return after.tr.delete(from, $now.before()).setNodeMarkup(from, code, { language: opening.language });
    },
  });
}

/** The editor's code block: colours for the languages offered, and fences that work as typed. */
export function codeBlock(view?: NodeViewRenderer): AnyExtension {
  return CodeBlockLowlight.extend({
    addInputRules() {
      return [textblockTypeInputRule({
        find: new RegExp(`^(?:\`\`\`|~~~)(${NAME})[\\s\\n]$`),
        type: this.type,
        getAttributes: (match) => ({ language: match[1]?.toLowerCase() || null }),
      })];
    },
    addProseMirrorPlugins() {
      return [...(this.parent?.() ?? []), fences(this.type)];
    },
    ...(view ? { addNodeView: () => view } : {}),
  }).configure({ lowlight: painter, enableTabIndentation: true, tabSize: 2 });
}

// Typing, pasting and shortcuts

export interface DocTypingOptions {
  /** Opens the row a link's address is typed in. */
  link: () => void;
  /** Opens the file picker for a picture. */
  picture: () => void;
  /** Files pasted or dropped in, and where they were dropped. */
  files: (files: File[], at?: number) => void;
  /** The largest picture pasted Markdown may bring, in bytes. */
  imageBytes: () => number;
  /** Pictures in pasted Markdown that were too large to keep. */
  skipped: (count: number) => void;
}

/** Text copied from an editor or a page that already carries its formatting. */
const formatted = (html: string) =>
  /<(?:h[1-6]|ul|ol|li|table|pre|blockquote|strong|b|em|i|u|s|a|img|code|mark)[\s>]/i.test(html);

/** Removes the marks and the alignment of the selection. Lists and headings stay what they are. */
export const clearFormatting = (editor: Editor) =>
  editor.chain().focus().unsetAllMarks().unsetTextAlign().run();
export const insertTable = (editor: Editor) =>
  editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();

export const DocTyping = Extension.create<DocTypingOptions>({
  name: "docTyping",
  // Ahead of the stock rules and keys, which these replace in places.
  priority: 1000,
  addOptions() {
    return { link() {}, picture() {}, files() {}, imageBytes: () => 0, skipped() {} };
  },
  addInputRules() {
    return [
      // "- [ ] " makes a task. The stock rule would put a checkbox inside the bullet instead.
      new InputRule({
        find: /^\s*(?:[-*+]\s)?\[([ xX]?)\]\s$/,
        handler: ({ state, range, match }) => {
          const $from = state.doc.resolve(range.from);
          if ($from.depth < 2 || $from.index(-1) !== 0) return null;
          const { taskList, taskItem } = state.schema.nodes;
          const { tr } = state;
          const checked = /x/i.test(match[1] ?? "");
          // Typed in a line that is a task already, it says whether the task is done.
          if ($from.node(-1).type === taskItem) {
            tr.delete(range.from, range.to).setNodeMarkup($from.before(-1), undefined, { checked });
            return undefined;
          }
          if ($from.node(-1).type.name !== "listItem") return null;
          if ($from.node(-2).type.name !== "bulletList" || !taskList || !taskItem) return null;
          tr.delete(range.from, range.to);
          const $at = tr.doc.resolve(range.from);
          const list = $at.node(-2), start = $at.before(-2), index = $at.index(-2);
          const items: DocPart[] = [];
          list.forEach((item) => items.push(item));
          // This bullet becomes a task. The bullets above and below it stay bullets.
          const parts = [
            index ? list.copy(Fragment.from(items.slice(0, index))) : undefined,
            taskList.create(null, taskItem.create({ checked }, items[index]!.content)),
            index + 1 < items.length ? list.copy(Fragment.from(items.slice(index + 1))) : undefined,
          ];
          tr.replaceWith(start, start + list.nodeSize, parts.filter((part): part is DocPart => Boolean(part)));
          // Into the task's line: past the bullets above, then the list, the task and the line.
          tr.setSelection(TextSelection.create(tr.doc, start + (parts[0]?.nodeSize ?? 0) + 3));
          return undefined;
        },
      }),
    ];
  },
  addKeyboardShortcuts() {
    return {
      "Mod-k": () => (this.options.link(), true),
      "Mod-\\": () => clearFormatting(this.editor),
      "Mod-Shift-l": () => this.editor.commands.unsetTextAlign(),
      "Mod-Alt-t": () => insertTable(this.editor),
      "Mod-Alt-p": () => (this.options.picture(), true),
      "Mod-y": () => this.editor.commands.redo(),
    };
  },
  addProseMirrorPlugins() {
    const { editor, options } = this;
    return [
      new Plugin({
        key: new PluginKey("docTyping"),
        props: {
          handlePaste(view, event) {
            const data = event.clipboardData;
            if (!data) return false;
            const files = [...data.files];
            // A copied picture or a screenshot. Copied cells and pages bring their text too, and that is what is wanted.
            if (files.length && !data.getData("text/plain")) {
              event.preventDefault();
              options.files(files);
              return true;
            }
            // Shift pastes text as it is.
            if ((view as { input?: { shiftKey?: boolean } }).input?.shiftKey) return false;
            const text = data.getData("text/plain");
            // Markdown may carry its pictures, so it can be long.
            if (!text || text.length > 12_000_000 || editor.isActive("codeBlock")) return false;
            let mode: unknown;
            try {
              mode = JSON.parse(data.getData("vscode-editor-data") || "{}").mode;
            } catch {
              mode = undefined;
            }
            // Copied from a code editor: Markdown files become formatting, other files a code block.
            if (typeof mode === "string" && mode !== "markdown" && mode !== PLAIN) return false;
            if (!looksLikeMarkdown(text)) return false;
            if (mode === undefined && formatted(data.getData("text/html"))) return false;
            const { doc, skipped } = readMarkdown(text, { imageBytes: options.imageBytes() });
            let content: DocNode[] = doc.content ?? [];
            const lines = content.every((node) => node.type === "paragraph" || node.type === "heading");
            // A table cell holds lines of text and nothing else.
            if (editor.isActive("table") && !lines) return false;
            // One line joins the line it is pasted into.
            if (content.length === 1 && content[0]!.type === "paragraph") content = content[0]!.content ?? [];
            if (!content.length || !editor.commands.insertContent(content)) return false;
            if (skipped) options.skipped(skipped);
            return true;
          },
          handleDrop(view, event, _slice, moved) {
            const files = [...(event.dataTransfer?.files ?? [])];
            if (moved || !files.length) return false;
            event.preventDefault();
            // The room around the document opens dropped files too. These are taken here.
            event.stopPropagation();
            options.files(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos);
            return true;
          },
        },
      }),
    ];
  },
});

/** A shortcut as the person's keyboard shows it: "Mod-Shift-8" is Ctrl+Shift+8, or ⇧⌘8 on a Mac. */
export function keysText(keys: string, mac: boolean): string {
  const parts = keys.split("-").map((part) => part || "-");
  const key = parts.pop()!;
  const name = key.length === 1 ? key.toUpperCase() : key;
  if (!mac) return [...parts.map((part) => (part === "Mod" ? "Ctrl" : part)), name].join("+");
  const signs: Record<string, string> = { Alt: "⌥", Shift: "⇧", Mod: "⌘" };
  return ["Alt", "Shift", "Mod"].filter((part) => parts.includes(part)).map((part) => signs[part]).join("") + name;
}
