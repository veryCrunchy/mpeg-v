/**
 * A setting from the environment as it was meant. Hosting dashboards and
 * container env files keep quotes and a trailing `# note` as part of the
 * value, which turns `production # live` into something no check recognises.
 * Only for words and numbers: a secret or an address may hold a `#` of its own.
 */
export function settingValue(value: string | undefined): string {
  const text = (value ?? "").trim();
  const quoted = text.match(/^(["'])(.*?)\1\s*(?:#.*)?$/);
  return (quoted ? quoted[2]! : text.replace(/(?:^|\s+)#.*$/, "")).trim();
}

/** Whether a setting such as ENV names the live deployment. */
export function namesProduction(value: string | undefined): boolean {
  const word = settingValue(value).toLowerCase();
  return word === "production" || word === "prod";
}
