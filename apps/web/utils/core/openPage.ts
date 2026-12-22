/**
 * Pages of this site that "Open in MPEG-V" may show inside the Activity: the
 * ones MPEG-V's own messages link to. Anything else is refused, so a handoff
 * can never send someone to an address of another's choosing.
 */
const openable = [
  /^\/share$/,
  /^\/f\/[\w-]{1,64}$/,
  /^\/stats$/,
  /^\/together$/,
];

/**
 * The path and query of an openable page, or undefined. Takes a path
 * ("/share?r=1") or a full address; `origin` is then the only one accepted.
 */
export function openablePage(
  value: unknown,
  origin?: string,
): string | undefined {
  if (typeof value !== "string" || !value || value.length > 600) return undefined;
  const base = "https://page.invalid";
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return undefined;
  }
  const expected = value.startsWith("/") && !value.startsWith("//")
    ? base
    : origin;
  if (
    !expected || url.origin !== expected || url.username || url.password ||
    !openable.some((page) => page.test(url.pathname)) || url.search.length > 400
  ) return undefined;
  return `${url.pathname}${url.search}`;
}
