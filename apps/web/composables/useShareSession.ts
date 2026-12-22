import { activityLaunch, linkOrigin } from "~/utils/shareSession";
import { browserTransport, type ShareTransport, workspaceTransport } from "~/utils/shareUpload";

/**
 * Who is signed in on a share page, and how its requests leave it. On the
 * website that is this browser's Discord sign-in. Inside the Discord Activity
 * it is the Activity's own connection: no redirect and no cookie, since a
 * frame inside Discord can rely on neither.
 */
export function useShareSession() {
  const route = useRoute(), router = useRouter(), config = useRuntimeConfig();
  const account = useDiscordAccount();
  // Costs nothing until it is asked to connect.
  const workspace = useDiscordWorkspace();
  const embedded = ref(false), ready = ref(false), refused = ref("");
  const launch = shallowRef<Record<string, string>>();
  const site = browserTransport({ authorization: account.authorization, renew: () => account.restore(true) });
  const inside = workspaceTransport(workspace);
  // Until the Activity is connected, requests leave unsigned, as from any
  // visitor: what a link shows before sign-in can still be read.
  const through = () => (embedded.value && workspace.connected.value ? inside : site);
  const transport: ShareTransport = {
    json: (...call) => through().json(...call),
    piece: (...call) => through().piece(...call),
  };
  async function connect() {
    refused.value = "";
    try {
      await workspace.connect();
    } catch (cause) {
      refused.value = (cause as Error).message;
    }
  }
  /** Settles who is signed in. `ready` turns true once that is known. */
  async function start() {
    const found = activityLaunch(route.query, history.state?.back);
    if (!found) {
      await account.start();
      ready.value = true;
      return;
    }
    launch.value = found;
    embedded.value = true;
    // Discord's connection is made from its own launch query, so it comes along.
    if (!route.query.frame_id) await router.replace({ query: { ...route.query, ...found } });
    await connect();
    ready.value = true;
  }
  return {
    /** True inside the Discord Activity. */
    embedded,
    /** Discord's launch query there, for links back into the Activity. */
    launch,
    ready,
    available: account.available,
    connected: computed(() => (embedded.value ? workspace.connected.value : account.connected.value)),
    connecting: computed(() => (embedded.value ? workspace.connecting.value : account.connecting.value)),
    failure: computed(() => (embedded.value ? refused.value : account.failure.value)),
    signIn: () => (embedded.value ? connect() : account.signIn()),
    signOut: account.signOut,
    start,
    transport,
    /** What links that people pass on start with. */
    origin: () => linkOrigin(location, config.public.siteUrl),
  };
}
