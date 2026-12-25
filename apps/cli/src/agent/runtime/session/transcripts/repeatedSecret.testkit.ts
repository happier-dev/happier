import { expect } from 'vitest';
import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { buildDurableOutboundSessionMessagePayload } from '@/api/session/client/transport/outboundSessionMessagePayload';
import { createRuntimeFailureTranscriptProjector } from './runtimeFailureTranscript';

/** How an Agent prints a key it was given: alone, or in the header it sends. */
export const PRINTED_KEY_FORMS: readonly ((key: string) => string)[] = [
  key => key,
  key => `Authorization: Bearer ${key}`,
  key => `x-api-key: ${key}`,
  key => JSON.stringify({ headers: { authorization: `Bearer ${key}`, 'x-api-key': key } }),
];

/** The Agent repeats a text in its answer, a tool's output and an error, and a log has it too. Goes through the runner's
 *  own transcript writer and log redaction, with whatever the current Session has registered. */
export async function storeWhatAgentRepeats(text: string): Promise<string> {
  const sessionId = 'agent-repeats-a-secret';
  const rows: unknown[] = [];
  const store: Parameters<typeof createRuntimeFailureTranscriptProjector>[0]['session']['enqueueAgentMessageCommitted'] =
    async (provider, body, { localId, meta }) => {
      rows.push(buildDurableOutboundSessionMessagePayload({ mode: 'plain', ctx: null },
        { content: buildAcpAgentMessageEnvelope({ provider, body, meta }), sessionId, localId }));
      return { persisted: true, delivered: true, committedSequence: rows.length };
    };
  const provenance = { kind: 'non_dependent', source: 'external' } as const;
  await store('claude', { type: 'message', message: `answer ${text} end` }, { localId: 'answer', provenance });
  await store('claude', { type: 'tool-result', callId: 'env', id: 'env', output: { stdout: `tool ${text} end` } }, { localId: 'tool', provenance });
  await createRuntimeFailureTranscriptProjector({ provider: 'claude', providerName: 'Claude',
    session: { sessionId, enqueueAgentMessageCommitted: store } })(AgentSessionRuntimeEventV1Schema.parse({ kind: 'turn-failed',
    sessionId, sequence: 1, emittedAtMs: 1, turnId: 'turn', diagnostic: { code: 'agent_session_error', severity: 'error',
      message: `error ${text} end`, details: { failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error',
        providerErrorMessage: `error ${text} end` } } } }));
  return [...rows.map(row => JSON.stringify(row)), redactBugReportSensitiveText(`log ${text} end`)].join('\n');
}

/** A kept value shows as <kept>, so that a failure never prints it. */
export function expectSecretMaskedEverywhere(stored: string, secret: string): void {
  const seen = stored.replaceAll(secret, '<kept>');
  expect(seen).not.toContain('<kept>');
  for (const place of ['answer', 'tool', 'error', 'log']) expect(seen).toMatch(new RegExp(`${place} .*\\[redacted\\]`, 'iu'));
}
