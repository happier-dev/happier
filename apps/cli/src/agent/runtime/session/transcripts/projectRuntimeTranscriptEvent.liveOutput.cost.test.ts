import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LIVE_TOOL_OUTPUT_MAX_CHARS } from '@happier-dev/protocol/activity/liveToolOutput';

import { buildOutboundSessionMessagePayload } from '@/api/session/client/transport/outboundSessionMessagePayload';
import { registerTranscriptSecret } from '@/api/session/client/transport/transcriptSecretRedaction';
import { sendAgentMessageEphemeralViaPort } from '@/api/session/client/transcript/sendMessages';
import { decryptSessionPayload } from '@/session/transport/encryption/sessionStoredContentCodec';
import { projectRuntimeTranscriptEvent } from './projectRuntimeTranscriptEvent';

const LIVE_INTERVAL_MS = 100;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** The Session's real live sender and encryption; only the socket and the stored writer are stand-ins. */
function createEncryptedSession() {
  const ctx = { encryptionKey: new Uint8Array(32).fill(7), encryptionVariant: 'dataKey' as const };
  const wire: unknown[] = [];
  const stored: unknown[] = [];
  const port: Parameters<typeof sendAgentMessageEphemeralViaPort>[0] = {
    sessionId: 'session-1',
    socket: { connected: true, emit: (_event: string, payload: unknown) => { wire.push(payload); } },
    getEphemeralStreamConnectionEpoch: () => 1,
    outboundShapeLogger: { log: () => {} }, debug: () => {}, debugLargeJson: () => {}, getMetadataSnapshot: () => null,
    buildOutboundSessionMessagePayload: content => buildOutboundSessionMessagePayload({ mode: 'e2ee', ctx }, content),
    toolCallCanonicalNameByProviderAndId: new Map(), permissionToolCallRawInputByProviderAndId: new Map(),
    toolCallInputByProviderAndId: new Map(),
  };
  const shown = () => wire.map((entry) => {
    const { content } = (entry as { message: { content: string } }).message;
    const record = decryptSessionPayload({ ctx, ciphertextBase64: content }) as {
      content: { data: { name: string; input: { command?: string; _acp: { content: Array<{ text: string }> } } } } };
    return { name: record.content.data.name, command: record.content.data.input.command, text: record.content.data.input._acp.content[0]!.text };
  });
  return { wire, stored, shown, session: {
    sessionId: 'session-1',
    sendAgentMessageEphemeral: (provider: string, body: Parameters<typeof sendAgentMessageEphemeralViaPort>[2],
      opts: Parameters<typeof sendAgentMessageEphemeralViaPort>[3]) => sendAgentMessageEphemeralViaPort(port, provider, body, opts),
    enqueueAgentMessageCommitted: async (_provider: string, body: unknown) => {
      stored.push(body);
      return { persisted: true, delivered: true };
    },
  } };
}

it('sends the output of a busy command once per interval, bounded, encrypted and masked, and nothing after its result', async () => {
  const release = registerTranscriptSecret('made-up-credential');
  try {
    const { session, wire, stored, shown } = createEncryptedSession();
    let sequence = 0;
    const project = (event: Record<string, unknown>) => projectRuntimeTranscriptEvent({ session, provider: 'codex',
      event: { sessionId: 'session-1', turnId: 'turn-1', toolCallId: 'call-1', sequence: ++sequence, emittedAtMs: Date.now(), ...event } });
    let output = '';
    const print = (text: string) => {
      output += text;
      return project({ kind: 'tool-progress', progress: { toolName: 'Bash', rawInput: { command: 'build' }, content: [{ type: 'text', text: output }] } });
    };
    // 4,000 lines in one second.
    for (let ms = 0; ms < 1_000; ms += 1) {
      for (let line = 0; line < 4; line += 1) await print(`line ${ms}.${line} of a long build\n`);
      await vi.advanceTimersByTimeAsync(1);
    }
    await print('key made-up-cre');
    await vi.advanceTimersByTimeAsync(LIVE_INTERVAL_MS);

    expect(wire.length).toBeLessThanOrEqual(1_000 / LIVE_INTERVAL_MS + 2);
    expect(wire.length).toBeGreaterThan(5);
    expect(shown().every(({ text }) => text.length <= LIVE_TOOL_OUTPUT_MAX_CHARS + 1)).toBe(true);
    expect(shown().at(-1)).toMatchObject({ name: 'Bash', command: 'build', text: expect.stringMatching(/line 999\.3 of a long build\nkey $/) });
    expect(JSON.stringify(wire)).not.toContain('long build');
    expect(stored).toEqual([]);

    const sent = wire.length;
    await print('dential\n');
    await project({ kind: 'tool-result', output: { stdout: 'all of it', exit_code: 0 } });
    await vi.advanceTimersByTimeAsync(10 * LIVE_INTERVAL_MS);
    expect(wire.length - sent).toBeLessThanOrEqual(1);
    expect(JSON.stringify(shown())).not.toContain('credential');
    expect(stored).toEqual([expect.objectContaining({ type: 'tool-result', output: { stdout: 'all of it', exit_code: 0 } })]);
  } finally {
    release();
  }
});
