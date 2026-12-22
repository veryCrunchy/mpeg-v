import type { EntryPointCommand } from "seyfert";

/**
 * An application with Activities switched on has an Entry Point command: the
 * "Launch" entry in Discord's app launcher. Discord creates it by itself and
 * refuses any update of the command list that leaves it out. So where this
 * bot is not told to provide its own, the one the application already has is
 * sent back as it is.
 */
const PRIMARY_ENTRY_POINT = 4;

export interface RegisteredCommand {
  type?: number;
  name: string;
  description?: string;
  handler?: number;
  nsfw?: boolean;
  contexts?: number[] | null;
  integration_types?: number[];
  name_localizations?: Record<string, string> | null;
  description_localizations?: Record<string, string> | null;
  default_member_permissions?: string | null;
}

/** The application's Entry Point command among its registered commands, if it has one. */
export function entryPointOf(commands: unknown): RegisteredCommand | undefined {
  if (!Array.isArray(commands)) return undefined;
  return commands.find((command): command is RegisteredCommand =>
    Boolean(command) && typeof command === "object" &&
    (command as RegisteredCommand).type === PRIMARY_ENTRY_POINT &&
    typeof (command as RegisteredCommand).name === "string"
  );
}

/** What to send so that the command stays exactly as Discord has it. */
export function keptBody(existing: RegisteredCommand) {
  return {
    type: PRIMARY_ENTRY_POINT,
    name: existing.name,
    description: existing.description ?? "",
    handler: existing.handler,
    nsfw: existing.nsfw,
    contexts: existing.contexts ?? undefined,
    integration_types: existing.integration_types,
    name_localizations: existing.name_localizations ?? undefined,
    description_localizations: existing.description_localizations ?? undefined,
    default_member_permissions: existing.default_member_permissions ?? null,
  };
}

/**
 * Makes `entry` stand for the command the application already has: it is
 * uploaded unchanged, and still answers if Discord hands a press to the bot.
 */
export function keepAs<T extends EntryPointCommand>(
  entry: T,
  existing: RegisteredCommand,
): T {
  const body = keptBody(existing);
  entry.name = body.name;
  entry.description = body.description;
  entry.toJSON = () => body as unknown as ReturnType<T["toJSON"]>;
  return entry;
}
