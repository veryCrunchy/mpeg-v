import { LimitError } from "./tools.ts";

/** `max` bounds both the pages in the PDF and the pages picked from it. */
export function pageSelection(value: string, count: number, max = 200) {
  if (!Number.isInteger(count) || count < 1 || count > max)
    throw new LimitError(`Choose a PDF with 1 to ${max} pages.`, "pages");
  if (!value.trim()) return Array.from({ length: count }, (_, index) => index);
  const result: number[] = [];
  for (const token of value.split(",")) {
    const match = token.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!match)
      throw new Error("Use page numbers and ranges, such as 1-3, 5, 8.");
    const start = Number(match[1]),
      end = Number(match[2] ?? match[1]);
    if (start < 1 || end < start || end > count)
      throw new Error(
        `Page numbers must be between 1 and ${count}, with ranges in ascending order.`,
      );
    if (result.length + end - start + 1 > max)
      throw new LimitError(`Select no more than ${max} pages.`, "pages");
    for (let page = start; page <= end; page++) result.push(page - 1);
  }
  return result;
}
