/**
 * Component and modal ids are "mv:<route>:<argument>...". Everything a handler
 * needs travels in the id, so any bot worker can answer and nothing is kept
 * between clicks.
 */
const PREFIX = "mv";

export function cid(route: string, ...parts: (string | number)[]): string {
  const id = [PREFIX, route, ...parts].join(":");
  if (id.length > 100) throw new Error("Component id is too long.");
  return id;
}
export function parseCid(
  value: string,
): { route: string; args: string[] } | undefined {
  const [prefix, route, ...args] = value.split(":");
  return prefix === PREFIX && route ? { route, args } : undefined;
}
/** Matches every id this bot creates. */
export const ownId = /^mv:[a-z]+(?::|$)/;
