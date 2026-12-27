import { vi } from 'vitest';
import type { PluginWebSocketConnection } from '@happier-dev/plugin-sdk/http';

type Received = Awaited<ReturnType<PluginWebSocketConnection['receive']>>;

/** Discord is the external boundary; HELLO, READY and dispatches enter the real worker. */
export function gatewaySocket(sessionId: string) {
  const frames: Received[] = [];
  let receiver: ((frame: Received) => void) | undefined;
  let sequence = 1;
  let resolveClosed!: (close: { kind: 'generationRetired'; wasClean: true }) => void;
  const intents: number[] = [];
  function push(frame: Received) {
    if (receiver === undefined) frames.push(frame);
    else { const resolve = receiver; receiver = undefined; resolve(frame); }
  }
  function dispatch(event: string, payload: unknown) {
    push({ kind: 'text', text: JSON.stringify({ op: 0, s: sequence++, t: event, d: payload }) });
  }
  push({ kind: 'text', text: JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } }) });
  const close = vi.fn(() => {
    const close = { kind: 'generationRetired', wasClean: true } as const;
    push({ kind: 'closed', close });
    resolveClosed(close);
  });
  const socket: PluginWebSocketConnection = {
    url: 'wss://gateway.discord.gg/?v=10&encoding=json', protocol: '',
    closed: new Promise(resolve => { resolveClosed = resolve; }),
    async send(frame) {
      if (frame.kind !== 'text') return;
      const payload = JSON.parse(frame.text) as { op: number; d?: { intents?: number } };
      if (payload.op === 2) {
        intents.push(payload.d?.intents ?? 0);
        dispatch('READY', { session_id: sessionId, resume_gateway_url: 'wss://gateway.discord.gg' });
      }
      if (payload.op === 1) push({ kind: 'text', text: JSON.stringify({ op: 11, d: null }) });
    },
    async receive() { return frames.shift() ?? await new Promise<Received>(resolve => { receiver = resolve; }); },
    close, async dispose() {},
  };
  return { socket, dispatch, intents, close };
}
