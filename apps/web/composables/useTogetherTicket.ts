import type { TogetherTicket } from "./useTogetherRoom";
import { INVITE_ENDED } from "~/utils/together/protocol";

/**
 * The ticket request for the Activity this page runs in. `api` is the
 * signed-in request helper of `useDiscordWorkspace`; the instance comes from
 * the launch query Discord opened the Activity with. `invite` is the code of
 * an invite into another Activity's shared room, for someone who came in
 * through one; once that room is gone, `ended` is told and this Activity's
 * own room opens.
 */
export function useTogetherTicket(
  api: (path: string, method?: string, body?: unknown) => Promise<unknown>,
  instanceId?: string,
  invite?: { code: () => string; ended: () => void },
): TogetherTicket {
  const route = useRoute();
  const ask = (code?: string) =>
    api("/api/together/ticket", "POST", {
      instanceId: instanceId ?? String(route.query.instance_id ?? ""),
      ...(code ? { invite: code } : {}),
    }) as Promise<{ ticket: string; path: string }>;
  return async () => {
    const code = invite?.code();
    if (!code) return ask();
    try {
      return await ask(code);
    } catch (error) {
      if ((error as Error).message !== INVITE_ENDED) throw error;
      invite!.ended();
      return ask();
    }
  };
}

/**
 * The ticket request for a room by name, with no sign-in. The server only
 * grants it where open rooms are switched on. Room and name are what the
 * person chose on the way in; without a choice they come from the page's
 * query: `?room=test&name=Ada`.
 */
export function useGuestTicket(
  chosen?: () => { room: string; name: string } | undefined,
): TogetherTicket {
  const route = useRoute();
  const text = (value: unknown, fallback: string) =>
    typeof value === "string" && value ? value : fallback;
  return async () => {
    const choice = chosen?.();
    const response = await fetch("/api/together/ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        room: choice?.room ?? text(route.query.room, "test"),
        name: choice?.name ?? text(route.query.name, "Guest"),
        // `?keep=board` or `?keep=doc` tries a room that is saved, as one
        // started in chat is; `?limit=` sets how much a save may weigh.
        ...(route.query.keep ? { keep: route.query.keep } : {}),
        ...(Number(route.query.limit) ? { limit: Number(route.query.limit) } : {}),
      }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.statusMessage || "This room cannot be opened.");
    return body as { ticket: string; path: string };
  };
}

/** Whether this server has open rooms switched on. Asked once the page is in the browser. */
export function useOpenRooms() {
  const open = ref(false);
  async function ask() {
    try {
      const response = await fetch("/api/together/open");
      open.value = response.ok && (await response.json()).open === true;
    } catch {
      open.value = false;
    }
  }
  return { open, ask };
}

/**
 * The board or document this person should be in: the one they pressed Join
 * for in chat, or the one someone else in the same Activity is working on.
 * Asked once connected and again whenever the Activity comes back into view,
 * since a Join pressed while it is already open only brings it forward.
 */
export function useMessageRoom(
  workspace: Pick<ReturnType<typeof useDiscordWorkspace>, "api" | "connected">,
) {
  const route = useRoute();
  const room = shallowRef<{ id: string; kind: "board" | "doc"; name: string } | null>(null);
  /**
   * Set when the plain shared room is where this person should be on arrival:
   * others are in it, or an invite link led here. `invite` is the code of a
   * room that belongs to another Activity.
   */
  const shared = shallowRef<{ invite?: string } | null>(null);
  // The code of the invite link this Activity was opened from, until it is used.
  let invite = typeof route.query.custom_id === "string" ? route.query.custom_id : "";
  let arrived = false;
  /** Counts up each time the room has to be mounted afresh. */
  const opening = ref(0);
  /** True when that was because the server opened it again from its last save. */
  const reopened = ref(false);
  const instanceId = () => String(route.query.instance_id ?? "");
  let asking = false;
  async function ask() {
    if (!workspace.connected.value || asking) return;
    asking = true;
    try {
      const answer = await workspace.api("/api/together/waiting", "POST", {
        instanceId: instanceId(),
        ...(invite ? { invite } : {}),
      });
      invite = "";
      const next = answer?.room;
      // Only on the way in. Later looks do not pull someone out of what they are doing.
      if (!arrived && !next && answer?.shared) {
        const code = answer.shared.invite;
        shared.value = { ...(typeof code === "string" ? { invite: code } : {}) };
      }
      arrived = true;
      if (next && next.id !== room.value?.id) {
        reopened.value = false;
        opening.value++;
        room.value = next;
      }
    } catch { /* The toolbox works without it; the next look asks again. */ } finally {
      asking = false;
    }
  }
  const ticket: TogetherTicket = () =>
    workspace.api("/api/together/ticket", "POST", {
      instanceId: instanceId(),
      message: room.value?.id,
    }) as Promise<{ ticket: string; path: string }>;
  /** The copy held here went out of date: open the room again from what the server has. */
  function reset() {
    reopened.value = true;
    opening.value++;
  }
  const seen = () => {
    if (document.visibilityState === "visible") void ask();
  };
  watch(workspace.connected, (now) => now && void ask(), { immediate: true });
  onMounted(() => {
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("focus", seen);
  });
  onBeforeUnmount(() => {
    document.removeEventListener("visibilitychange", seen);
    window.removeEventListener("focus", seen);
  });
  return { room, shared, ticket, reset, opening, reopened };
}
