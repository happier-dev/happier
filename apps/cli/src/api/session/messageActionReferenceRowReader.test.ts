import axios from 'axios';
import { buildReviewCommentsOutboundMessage } from '@happier-dev/protocol/messages/structured/reviewCommentsInput';
import { resolveSubagentLaunchStructuredSend } from '@happier-dev/protocol/messages/structured/subagentLaunchV1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { encodeBase64, encrypt } from '@/api/encryption';
import { createAccountEncryptionCurrentnessRequestFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { readCurrentMessageActionReferenceRowV1, resolveMessageActionReferenceSnapshotV1 } from './messageActionReference';

const secret = new Uint8Array(32).fill(3);
const credentials = { token: 'account-token', encryption: { type: 'legacy' as const, secret } };
const plainCredentials = { token: credentials.token, encryption: null };
const reference = {
  v: 1, sessionId: 'c1234567890123456789012345', messageId: 'message_1',
  observedRevision: 'message-updated-at:10',
} as const;
const durableMessage = {
  sessionId: reference.sessionId, messageId: reference.messageId,
  observedRevision: reference.observedRevision, seq: 7, messageRole: 'agent' as const,
};
const decryptedContent = { role: 'agent', content: { type: 'text', text: 'Fresh text' } };

function serveRow(mode: 'plain' | 'e2ee', content: unknown, messageRole: 'user' | 'agent' = 'agent') {
  // Only HTTP is substituted; Session resolution, envelope parsing and crypto remain real.
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') {
      return await createAccountEncryptionCurrentnessRequestFixture(mode === 'plain' ? plainCredentials : credentials)();
    }
    if (path === `/v2/sessions/${reference.sessionId}`) {
      return { status: 200, data: { session: createSessionRecordFixture({
        id: reference.sessionId, encryptionMode: mode,
      }) } };
    }
    if (path === `/v1/sessions/${reference.sessionId}/messages`) {
      return { status: 200, data: { messages: [{
        id: reference.messageId, seq: durableMessage.seq,
        createdAt: 10, updatedAt: 10,
        messageRole,
        messageActionReference: reference, content,
      }], hasMore: false } };
    }
    throw new Error(`Unexpected HTTP request: ${path}`);
  });
}

describe('readCurrentMessageActionReferenceRowV1', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(['plain', 'e2ee'] as const)('reads exact %s content through the real Session owner', async (mode) => {
    serveRow(mode, mode === 'plain'
      ? { t: 'plain', v: decryptedContent }
      : { t: 'encrypted', c: encodeBase64(encrypt(secret, 'legacy', decryptedContent)) });
    await expect(readCurrentMessageActionReferenceRowV1({
      credentials: mode === 'plain' ? plainCredentials : credentials,
      token: credentials.token, reference, durableMessage,
    })).resolves.toEqual({ ...durableMessage, decryptedContent });
  });

  it.each(['review', 'routed'] as const)('discloses the visible %s user text through the CLI host', async (kind) => {
    const outbound = kind === 'review'
      ? buildReviewCommentsOutboundMessage({ sessionId: reference.sessionId, drafts: [],
        additionalMessage: 'Please check this. '.repeat(2_000) })
      : resolveSubagentLaunchStructuredSend({
        kind: 'agent_team_create', teamId: 'qa-team', description: 'Coordinate QA work.',
      });
    vi.spyOn(axios, 'post').mockResolvedValue({
      status: 200, data: { status: 'available', message: { ...durableMessage, messageRole: 'user' } },
    });
    serveRow('plain', { t: 'plain', v: { role: 'user', content: { type: 'text', text: outbound.text },
      meta: { displayText: outbound.displayText,
        ...('metaOverrides' in outbound ? outbound.metaOverrides : outbound.messageMeta) } } }, 'user');

    await expect(resolveMessageActionReferenceSnapshotV1({
      token: plainCredentials.token,
      reference,
      readCurrentMessage: (input) => readCurrentMessageActionReferenceRowV1({
        ...input, token: plainCredentials.token, credentials: plainCredentials,
      }),
    })).resolves.toMatchObject({ status: 'available', snapshot: { role: 'user', visibleText: outbound.displayText } });
  });

  it.each(['plain', 'e2ee'] as const)('does not disclose a mismatched envelope under %s mode', async (mode) => {
    serveRow(mode, mode === 'e2ee'
      ? { t: 'plain', v: decryptedContent }
      : { t: 'encrypted', c: encodeBase64(encrypt(secret, 'legacy', decryptedContent)) });
    await expect(readCurrentMessageActionReferenceRowV1({
      credentials: mode === 'plain' ? plainCredentials : credentials,
      token: credentials.token, reference, durableMessage,
    })).resolves.toBeNull();
  });
});
