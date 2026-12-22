import type { AnyExtension, Extensions } from "@tiptap/core";
import Highlight from "@tiptap/extension-highlight";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyle } from "@tiptap/extension-text-style";
import StarterKit from "@tiptap/starter-kit";
import {
  alignment,
  alignments,
  HEADING_LEVELS,
  imageSrc,
  linkHref,
  markColour,
  textColour,
} from "./markdown";

/** What is read from a pasted element. Named here because the server shares this list and has no page types. */
interface Pasted {
  style: { color: string; backgroundColor: string; textAlign: string };
  getAttribute(name: string): string | null;
}

/** A colour as the browser reports it from a style, in the form the offered colours are kept in. */
function hexOf(value: string | null | undefined): string {
  const parts = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(value ?? "");
  return parts
    ? `#${parts.slice(1, 4).map((part) => Number(part).toString(16).padStart(2, "0")).join("")}`
    : value ?? "";
}

// What one person sets is drawn on everyone's screen. Each of these keeps only
// values the document offers, so nothing else can reach a style or an address.

/** Text colour: one of the offered colours, or none. */
const Colour = TextStyle.extend({
  parseHTML() {
    return [{
      tag: "span",
      getAttrs: (element) => textColour(hexOf(element.style.color)) ? {} : false,
    }];
  },
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element: Pasted) => textColour(hexOf(element.style.color)) ?? null,
        renderHTML: (attrs: { color?: unknown }) => {
          const colour = textColour(attrs.color);
          return colour ? { style: `color: ${colour}` } : {};
        },
      },
    };
  },
});
/** Highlight: the page's own tint, or one of the offered ones. The page mixes it with the background. */
const Marker = Highlight.extend({
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element: Pasted) =>
          markColour(element.getAttribute("data-color") ?? hexOf(element.style.backgroundColor)) ?? null,
        renderHTML: (attrs: { color?: unknown }) => {
          const colour = markColour(attrs.color);
          return colour ? { "data-color": colour, style: `--mark: ${colour}` } : {};
        },
      },
    };
  },
});
/** Centre, right or justified. Left is how text sits anyway and is not kept. */
const Align = TextAlign.extend({
  addGlobalAttributes() {
    return [{
      types: ["heading", "paragraph"],
      attributes: {
        textAlign: {
          default: null,
          parseHTML: (element: Pasted) => alignment(element.style.textAlign) ?? null,
          renderHTML: (attrs: { textAlign?: unknown }) => {
            const side = alignment(attrs.textAlign);
            return side ? { style: `text-align: ${side}` } : {};
          },
        },
      },
    }];
  },
});

export interface DocOptions {
  /** The editor's own code block, with colours and a language picker. Same content either way. */
  codeBlock?: AnyExtension;
  /** The largest picture taken from pasted content, in bytes. */
  imageBytes?: number;
}
/**
 * What a shared document can contain. The editor, the Markdown import and the
 * tests all build on this one list, so a file that imports is a file the
 * editor can show. History is left out: undo comes from the shared document.
 */
export function docExtensions(options: DocOptions = {}): Extensions {
  // Base64 writes three bytes as four letters.
  const most = options.imageBytes ? Math.ceil(options.imageBytes / 3) * 4 + 64 : undefined;
  /** A picture the document carries itself. An address elsewhere is never loaded. */
  const Picture = Image.extend({
    parseHTML() {
      return [{
        tag: "img[src]",
        getAttrs: (element) => imageSrc(element.getAttribute("src"), most) ? {} : false,
      }];
    },
    addAttributes() {
      return {
        src: {
          default: null,
          parseHTML: (element: Pasted) => imageSrc(element.getAttribute("src"), most) ?? null,
          renderHTML: (attrs: { src?: unknown }) => {
            const src = imageSrc(attrs.src);
            return src ? { src } : {};
          },
        },
        alt: {
          default: null,
          parseHTML: (element: Pasted) => element.getAttribute("alt")?.slice(0, 300) || null,
          renderHTML: (attrs: { alt?: unknown }) =>
            typeof attrs.alt === "string" && attrs.alt ? { alt: attrs.alt.slice(0, 300) } : {},
        },
      };
    },
  });
  return [
    StarterKit.configure({
      undoRedo: false,
      heading: {
        levels: Array.from({ length: HEADING_LEVELS }, (_, index) => index + 1) as (1 | 2 | 3 | 4)[],
      },
      ...(options.codeBlock ? { codeBlock: false as const } : {}),
      link: {
        openOnClick: false,
        autolink: true,
        defaultProtocol: "https",
        isAllowedUri: (url) => Boolean(linkHref(url)),
        HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
      },
    }),
    ...(options.codeBlock ? [options.codeBlock] : []),
    Colour,
    Marker.configure({ multicolor: true }),
    Subscript,
    Superscript,
    Align.configure({
      types: ["heading", "paragraph"],
      alignments: [...alignments],
      defaultAlignment: null,
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    // Cells hold lines of text. Lists and pictures stay outside tables, where a file can keep them.
    Table.configure({ resizable: false, renderWrapper: true }),
    TableRow,
    TableHeader.extend({ content: "paragraph+" }),
    TableCell.extend({ content: "paragraph+" }),
    Picture.configure({ allowBase64: true }),
  ];
}
