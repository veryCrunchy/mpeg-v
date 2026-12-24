import type { MetricCount, MetricSummary } from "./metrics.ts";

/** What the admin workspace shows. The worker fills these; the website passes them on to an admin. */

export interface AdminStatus {
  worker: {
    started: string;
    /** Whether usage is recorded, with the reason in words when it is not. */
    usage: { on: boolean; note: string };
    /** Where settings are kept: "cms", "sqlite" or "memory". */
    settings: string;
    memoryMb: number;
  };
  cms: { ok: boolean; ms: number };
  /** Missing when file sharing could not be read. */
  shares?: {
    storedBytes: number;
    maxStoredBytes: number;
    files: number;
    requests: number;
    reports: number;
  };
  /** Voice translation sessions that have not ended. Never their caption links. */
  sessions: {
    guildId: string;
    status: string;
    started: string | null;
    startedBy?: string;
  }[];
  /** Jobs and distinct accounts since midnight UTC. */
  today: { jobs: number; people: number };
  /** Errors counted in the last day and week. */
  errors: { day: number; week: number };
}

/** One account or server among the busiest of a period. */
export interface AdminHeavy {
  id: string;
  count: number;
  inputBytes: number;
  /** Time the jobs took, in milliseconds. */
  ms: number;
  /** Its part of all jobs in the period, from 0 to 1. */
  share: number;
  /** Why it stands out, in words. Empty for ordinary use. */
  flags: string[];
  blocked: boolean;
}
export interface AdminHeavyWindow {
  key: "day" | "week";
  label: string;
  total: number;
  users: AdminHeavy[];
  guilds: AdminHeavy[];
}
export interface AdminUsage {
  /** Only what was recorded. Modelled days are left out here. */
  from: string;
  total: number;
  people: number;
  servers: number;
  inputBytes: number;
  outputBytes: number;
  ms: number;
  days: MetricCount[];
  tools: MetricCount[];
  sources: MetricCount[];
  formats: MetricCount[];
  heavy: AdminHeavyWindow[];
}

export interface AdminInstallDay {
  key: string;
  /** Servers the bot was added to and removed from. */
  added: number;
  removed: number;
  /** Accounts that installed the app, and that withdrew its access. */
  userAdded: number;
  userRemoved: number;
}
export interface AdminInstallEvent {
  at: string;
  install: boolean;
  user: boolean;
  guildId?: string;
  userId?: string;
}
export interface AdminInstalls {
  from: string;
  /** The first install record ever kept. */
  first: string | null;
  days: AdminInstallDay[];
  /** Every month since the first record, keyed as YYYY-MM. */
  months: AdminInstallDay[];
  /** Sums over the shown days. */
  totals: Omit<AdminInstallDay, "key">;
  recent: AdminInstallEvent[];
}

export interface AdminErrorGroup {
  mark: string;
  app: string;
  area: string;
  name: string;
  message: string;
  /** How often it happened, repeats within ten minutes included. */
  count: number;
  first: string;
  last: string;
}
export interface AdminErrorRow {
  id: string;
  at: string;
  app: string;
  area: string;
  name: string;
  message: string;
  code?: string;
  count: number;
  mark: string;
  userId?: string;
  guildId?: string;
  channelId?: string;
  host?: string;
  /** Only when one row is asked for. */
  detail?: string;
  context?: Record<string, unknown>;
}
export interface AdminErrors {
  from: string;
  total: number;
  apps: MetricCount[];
  groups: AdminErrorGroup[];
  recent: AdminErrorRow[];
}

export interface AdminJob {
  at: string;
  tool: string;
  type: string;
  format: string;
  userId: string;
  guildId?: string;
  channelId?: string;
  inputBytes: number;
  outputBytes: number;
  ms: number;
}
export interface AdminBlock {
  scope: "user" | "guild";
  id: string;
  reason: string;
  /** Milliseconds since the epoch. */
  createdAt: number;
}
export interface AdminSubject {
  scope: "user" | "guild";
  id: string;
  summary: MetricSummary;
  block: AdminBlock | null;
  jobs: AdminJob[];
  installs: AdminInstallEvent[];
  errors: AdminErrorRow[];
}

/** A stored file, or the place waiting for one. Never its upload ticket. */
export interface AdminShareFile {
  id: string;
  name: string;
  state: string;
  size: number;
  ownerId: string;
  uploaderId?: string;
  guildId?: string;
  requestId?: string;
  /** Milliseconds since the epoch, as are the other times here. */
  createdAt: number;
  expiresAt?: number;
}
export interface AdminShareRequest {
  id: string;
  ownerId: string;
  guildId?: string;
  createdAt: number;
  closesAt: number;
  closed?: string;
  /** Files that answer it and are still stored. */
  files: number;
}
export interface AdminShareReport {
  at: string;
  shareId: string;
  reason: string;
  detail: string;
  reporterId?: string;
  ownerId: string;
  uploaderId?: string;
  guildId?: string;
  size: number;
  /** Whether the reported file is still stored. */
  stored: boolean;
}
export interface AdminShares {
  storedBytes: number;
  maxStoredBytes: number;
  /** How many there are in all; the lists hold the newest. */
  counts: { files: number; requests: number; reports: number };
  files: AdminShareFile[];
  requests: AdminShareRequest[];
  reports: AdminShareReport[];
}

/** What stands out, and from where. Servers hold many people, so their marks are higher. */
export const heavyLimits = {
  day: { jobs: 200, bytes: 5 * 1024 ** 3, share: 0.1, shareFrom: 50 },
  week: { jobs: 1000, bytes: 20 * 1024 ** 3, share: 0.1, shareFrom: 250 },
  /** A server's marks are this many times an account's. */
  server: 3,
} as const;

/** Why an account or server stands out in a period, in words. Empty for ordinary use. */
export function heavyFlags(
  window: "day" | "week",
  kind: "user" | "guild",
  item: { count: number; inputBytes: number; share: number },
): string[] {
  const limit = heavyLimits[window], times = kind === "guild" ? heavyLimits.server : 1;
  const flags: string[] = [];
  const period = window === "day" ? "a day" : "a week";
  if (item.count >= limit.jobs * times) {
    flags.push(`${(limit.jobs * times).toLocaleString("en-US")} or more jobs in ${period}`);
  }
  if (item.inputBytes >= limit.bytes * times) {
    flags.push(`${Math.round(limit.bytes * times / 1024 ** 3)} GB or more sent in`);
  }
  if (item.share >= limit.share && item.count >= limit.shareFrom * times) {
    flags.push(`${Math.round(item.share * 100)}% of all jobs`);
  }
  return flags;
}

/** A count with its noun: "1 job", "2,400 jobs". */
export function counted(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}
/** How long ago something happened, in a few characters. Older than a month reads as its date. */
export function ago(when: string | number | null | undefined, now = Date.now()): string {
  const time = typeof when === "number" ? when : Date.parse(when ?? "");
  if (!Number.isFinite(time)) return "–";
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  if (minutes < 31 * 24 * 60) return `${Math.floor(minutes / 1440)} d ago`;
  return new Date(time).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
/** A moment as day, month and time in UTC, the clock every record here is kept in. */
export function moment(when: string | number | null | undefined): string {
  const time = typeof when === "number" ? when : Date.parse(when ?? "");
  if (!Number.isFinite(time)) return "–";
  return new Date(time).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
}

/** One bar of the added-and-removed chart. */
export interface AdminBalanceItem {
  key: string;
  /** The last day the bar covers, when it covers more than one. */
  until?: string;
  up: number;
  down: number;
}
/**
 * Days as bars: one a day, or one a week when there are too many days to tell
 * apart. Weeks are counted back from the last day, so the newest bar is whole.
 * Months stay as they are.
 */
export function balanceBars(
  days: AdminInstallDay[],
  kind: "servers" | "accounts",
  most = 120,
): AdminBalanceItem[] {
  const one = (day: AdminInstallDay): AdminBalanceItem =>
    kind === "servers"
      ? { key: day.key, up: day.added, down: day.removed }
      : { key: day.key, up: day.userAdded, down: day.userRemoved };
  if (days.length <= most || days[0]?.key.length === 7) return days.map(one);
  const bars: AdminBalanceItem[] = [];
  for (let end = days.length; end > 0; end -= 7) {
    const week = days.slice(Math.max(0, end - 7), end).map(one);
    bars.unshift({
      key: week[0]!.key,
      until: week.at(-1)!.key,
      up: week.reduce((sum, day) => sum + day.up, 0),
      down: week.reduce((sum, day) => sum + day.down, 0),
    });
  }
  return bars;
}
