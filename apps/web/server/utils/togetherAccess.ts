import { validDiscordId } from "../../utils/core/audioVideo";
import { settingValue } from "../../utils/core/settingValue";
import {
  cleanName,
  createHub,
  TogetherError,
  type Hub,
  type TogetherUser,
} from "./together";
import { togetherKeeper } from "./togetherKeeping";
import { recordAction } from "./usage";

/** Who is in an Activity instance right now, by Discord's own record. */
export interface ActivityPeople {
  users: Set<string>;
  /** The server the Activity runs in; empty for a private chat. */
  guildId: string;
}

/**
 * Asks Discord, with the bot's token, who is taking part in an Activity
 * instance. Answers "ended" when Discord no longer knows the instance and
 * nothing when it gave no clear answer.
 */
export async function activityPeople(
  botToken: string,
  applicationId: string,
  instanceId: string,
  fetcher: typeof fetch = fetch,
): Promise<ActivityPeople | "ended" | undefined> {
  if (
    !botToken || !validDiscordId(applicationId) ||
    !/^[\w-]{1,128}$/.test(instanceId)
  ) return;
  let response: Response;
  try {
    response = await fetcher(
      `https://discord.com/api/v10/applications/${applicationId}/activity-instances/${instanceId}`,
      {
        headers: { Authorization: `Bot ${botToken}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
  } catch {
    return;
  }
  if (response.status === 404) {
    await response.body?.cancel();
    return "ended";
  }
  if (!response.ok) {
    await response.body?.cancel();
    return;
  }
  const instance = await response.json().catch(() => null);
  if (!Array.isArray(instance?.users)) return;
  const guildId = instance.location?.guild_id;
  return {
    users: new Set(instance.users.filter(validDiscordId)),
    guildId: validDiscordId(guildId) ? guildId : "",
  };
}

/**
 * Decides whether a verified person may join the shared room of an Activity
 * instance: they must be taking part in it by Discord's own record, and neither
 * they nor the server may be blocked. Refusals carry an HTTP status.
 */
export async function admitToActivity(input: {
  instanceId: unknown;
  userId: string;
  botToken: string;
  applicationId: string;
  /** Left out where no block list is configured. */
  blocked?: (scope: "user" | "guild", id: string) => Promise<boolean>;
  fetcher?: typeof fetch;
}): Promise<{ instanceId: string; guildId: string }> {
  const { instanceId, userId } = input;
  if (typeof instanceId !== "string" || !/^[\w-]{1,128}$/.test(instanceId)) {
    throw new TogetherError(400, "Open this from a Discord call.");
  }
  if (!input.botToken || !validDiscordId(input.applicationId)) {
    throw new TogetherError(503, "Shared rooms are not set up here.");
  }
  const people = await activityPeople(
    input.botToken,
    input.applicationId,
    instanceId,
    input.fetcher,
  );
  if (people === "ended") {
    throw new TogetherError(404, "This Activity could not be found.");
  }
  if (!people) {
    throw new TogetherError(503, "Discord could not be reached. Try again shortly.");
  }
  if (!validDiscordId(userId) || !people.users.has(userId)) {
    throw new TogetherError(403, "Open this from the call you want to work in.");
  }
  if (input.blocked) {
    if (await input.blocked("user", userId)) {
      throw new TogetherError(403, "Your account cannot use shared rooms.");
    }
    if (people.guildId && await input.blocked("guild", people.guildId)) {
      throw new TogetherError(403, "This server cannot use shared rooms.");
    }
  }
  return { instanceId, guildId: people.guildId };
}

/** The name and picture to show for a signed-in person. Never fails: a plain name is the fallback. */
export async function discordProfile(
  userId: string,
  authorization: string,
  fetcher: typeof fetch = fetch,
): Promise<TogetherUser> {
  const fallback: TogetherUser = { id: userId, name: "Someone", avatar: null };
  try {
    const response = await fetcher("https://discord.com/api/v10/users/@me", {
      headers: { Authorization: authorization },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return fallback;
    }
    const user = await response.json();
    if (user?.id !== userId) return fallback;
    const hash = typeof user.avatar === "string" && /^(a_)?[a-f\d]{32}$/.test(user.avatar)
      ? user.avatar
      : "";
    return {
      id: userId,
      name: cleanName(user.global_name || user.username),
      avatar: hash
        ? `https://cdn.discordapp.com/avatars/${userId}/${hash}.webp?size=64`
        : null,
    };
  } catch {
    return fallback;
  }
}

/** Rooms that need no sign-in, for trying the feature on a test machine. Off unless set. */
export const openRoomsAllowed = () =>
  /^(1|true|on|yes)$/i.test(settingValue(process.env.NUXT_TOGETHER_OPEN_ROOMS));

let hub: Hub | undefined;
/** The one relay of this server process. */
export function togetherHub(config: {
  discordBotToken: string;
  preferencesUrl: string;
  preferencesToken: string;
  public: { discordClientId: string };
}): Hub {
  if (hub) return hub;
  hub = createHub({
    // Time in a room is usage like any other the server takes part in. Only
    // how long and for whom: the room and what is in it are never sent.
    visit: (visit) =>
      void recordAction(config, {
        tool: "together",
        userId: visit.userId,
        guildId: visit.guildId,
        origin: visit.origin,
        milliseconds: visit.milliseconds,
      }),
    // Rooms kept in a message are saved by the keeper, which the relay tells
    // about changes and asks whether the room was ended in chat.
    changed: (room) => togetherKeeper(config).changed(room),
    emptied: (room) => togetherKeeper(config).emptied(room),
    over: (room) => togetherKeeper(config).over(room),
    membership: async (room) => {
      if (!room.startsWith("d:")) return;
      const people = await activityPeople(
        config.discordBotToken,
        config.public.discordClientId,
        room.slice(2),
      );
      return people === "ended" ? "ended" : people?.users;
    },
  });
  hub.start();
  return hub;
}
