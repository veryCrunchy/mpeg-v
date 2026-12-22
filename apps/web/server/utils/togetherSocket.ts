import type { Hub, Peer, Session } from "./together";

/** The parts of a crossws connection the room uses. */
interface Socket {
  context: Record<string, unknown>;
  send(data: Uint8Array): unknown;
  close(code?: number, reason?: string): void;
  websocket: { bufferedAmount?: number };
}
const refuse = (status: number) =>
  new Response(null, { status, headers: { "Cache-Control": "no-store" } });

/**
 * WebSocket hooks for a shared room. A connection is only upgraded with a
 * ticket, so every socket belongs to a verified person in a known room, and
 * someone without one never gets to send a frame.
 */
export function togetherSocket(hub: () => Hub) {
  const peerOf = (socket: Socket) => socket.context.peer as Peer | undefined;
  return {
    upgrade(request: { url: string; context: Record<string, unknown> }) {
      const query = new URL(request.url).searchParams;
      const client = query.get("client") ?? "";
      const session = hub().redeem(query.get("ticket"));
      if (!session || !/^\d{1,10}$/.test(client)) return refuse(401);
      request.context.together = { session, client: Number(client) };
    },
    open(socket: Socket) {
      const { session, client } = socket.context.together as {
        session: Session;
        client: number;
      };
      socket.context.peer = hub().connect(session, client, {
        send: (data) => void socket.send(data),
        close: (code, reason) => socket.close(code, reason),
        queued: () => socket.websocket.bufferedAmount ?? 0,
      });
    },
    message(socket: Socket, message: { uint8Array(): Uint8Array }) {
      const peer = peerOf(socket);
      if (peer) hub().receive(peer, message.uint8Array());
    },
    close(socket: Socket) {
      const peer = peerOf(socket);
      if (peer) hub().leave(peer);
    },
    error(socket: Socket) {
      const peer = peerOf(socket);
      if (peer) hub().leave(peer);
    },
  };
}
