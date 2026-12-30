import '../../../../ui/sources/dev/vitestSetup';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectSettledSessionInputMeta, readSessionInputRequest, settleSessionInputRequest } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readMessageDisplayText } from '@happier-dev/session-core/messages';
import { normalizeRawMessages } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';

import type { StoredCredentials } from '@/persistence';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { encryptSessionPayload, openSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { resolvePendingMessageContentPresentation } from '../../../../ui/sources/components/sessions/pending/pendingMessageVisualState';
import { pendingMessageAsUserText } from '../../../../ui/sources/components/sessions/pending/pendingMessageUserText';
import { prepareUserTextMessageBody } from '../../../../ui/sources/components/sessions/transcript/messageDisplayText';
import { serializeTranscript } from '../../../../ui/sources/sync/api/session/serializeTranscript';
import { resolveForkFromMessageSemantics } from '../../../../ui/sources/sync/domains/sessionFork/forkFromMessageSemantics';
import { storage } from '../../../../ui/sources/sync/domains/state/storage';
import { fetchAndApplyPendingMessagesV2 } from '../../../../ui/sources/sync/engine/pending/pendingQueueV2';
import { registerSessionQuestionAnswerDelivery } from './sessionQuestionAnswerDelivery';

type Delivery = Parameters<typeof registerSessionQuestionAnswerDelivery>[0];
type Dispatch = Parameters<Parameters<Delivery['store']['registerResponseTargetHandler']>[1]>[0];

const sessionId = 'c'.repeat(25);
const secret = new Uint8Array(32).fill(7);
const question = { title: 'Failing test', questions: [
    { id: 'plan', question: 'How should I go on?', selection: 'single', required: true, allowCustom: true, allowNote: true,
        options: [{ id: 'keep', label: 'Leave total() as it is' }, { id: 'fix', label: 'Fix total() too' }] },
    { id: 'checks', question: 'What should I run?', selection: 'multiple', required: false, allowCustom: true,
        options: [{ id: 'unit', label: 'Unit tests' }, { id: 'lint', label: 'Lint' }] },
] };
const context = { mode: 'wait', lasting: false } as const;

afterEach(() => vi.restoreAllMocks());

/** Answers the question through the real delivery; only Home's HTTP reads and the Machine's admission call are fixtures. */
async function deliverAnswer(mode: 'plain' | 'e2ee', requestId: string,
    answered: Readonly<{ answers: Record<string, string[]>; answerDetails?: Record<string, { freeText?: string; note?: string }> }>) {
    const credentials: StoredCredentials = { token: 'token', encryption: mode === 'plain' ? null : { type: 'legacy', secret } };
    const snapshot = mode === 'plain' ? null
        : createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } });
    const metadata = createTestMetadata({ path: '/repo', machineId: 'machine-a' });
    const envelopes = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
        credentials, accountEncryptionMode: mode, metadata, agentState: null,
        ...(mode === 'plain' ? { storedContentMode: 'plain' } : { storedContentMode: 'e2ee', encryptionKey: secret, encryptionVariant: 'legacy' }) });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode, version: 1, signingKeyFingerprint: null,
            contentKeyFingerprint: snapshot ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint) : null,
            updatedAt: 1, recipientEnvelopeReadiness: mode === 'plain' ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' } } };
        if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
            ...createSessionNotificationContextFixture(sessionId), encryptionMode: mode, active: true, metadataLayoutVersion: 1, metadata: envelopes.sharedMetadata.ciphertext,
            ownerMetadata: envelopes.ownerMetadata, machineId: 'machine-a', dataEncryptionKey: null, metadataVersion: 4 }) } };
        throw new Error(`Unexpected Home read: ${url}`);
    });
    let answer: ((dispatch: Dispatch) => Promise<boolean>) | undefined;
    const admitted: Parameters<NonNullable<Delivery['machineAdmissionTransport']>>[0][] = [];
    registerSessionQuestionAnswerDelivery({
        store: { registerResponseTargetHandler: (_kind, handler) => { answer = async dispatch => await handler(dispatch); return () => {}; } },
        sessionId, serverUrl: 'https://home.test', readCredentials: async () => credentials, readAdmittedCause: async () => undefined,
        machineAdmissionTransport: async request => { admitted.push(request); return { status: 'accepted', localId: request.localId }; },
        signal: new AbortController().signal,
    });
    await expect(answer!({ requestId, responseTarget: { kind: 'session_question_answer', sessionId },
        completedRequest: { tool: 'AskUserQuestion', kind: 'user_action', arguments: question, questionV1: context, status: 'approved', turnId: 'turn-answered', createdAt: 123,
            structuredAnswersV1: answered.answers, answerDetails: answered.answerDetails, answeredBy: { kind: 'person', accountId: 'ana' },
        } } as unknown as Dispatch)).resolves.toBe(true);
    const request = admitted[0]!;
    const crypto = mode === 'plain' ? { mode, ctx: null } as const
        : { mode, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' } } as const;
    const open = (content: unknown) => openSessionStoredContent({ ...crypto, content: content as never }) as
        { role: 'user'; content: { type: 'text'; text: string }; meta: Record<string, unknown> };
    return { request, open, crypto };
}

describe.each(['plain', 'e2ee'] as const)('a person\'s answer to the Agent\'s question (%s)', mode => {
    it.each([
        { name: 'one choice', answered: { answers: { plan: ['fix'] } },
            shown: 'How should I go on?\nFix total() too\n\nWhat should I run?\n-' },
        { name: 'choices, own words and a note', answered: { answers: { plan: [], checks: ['unit', 'lint'] },
            answerDetails: { plan: { freeText: 'Ask Ana first', note: 'She wrote it.' }, checks: { freeText: 'the smoke test' } } },
            shown: 'How should I go on?\nAsk Ana first\nShe wrote it.\n\nWhat should I run?\nUnit tests, Lint, the smoke test' },
    ])('reads as question and answer while it waits, once delivered and after reopening: $name', async ({ answered, shown }) => {
        const requestId = 'request-1';
        const { request, open, crypto } = await deliverAnswer(mode, requestId, answered);
        expect(request.content.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
        const waiting = open(request.content);
        // The Agent's text is its payload, byte for byte.
        expect(JSON.parse(waiting.content.text)).toEqual({ requestId, question, context, ...answered,
            reportsOccurrence: { kind: 'question_answer', requestId, turnId: 'turn-answered', createdAt: 123 },
        });

        // Waiting: the App reads Home's Pending row.
        const outboxScope = { serverId: 'home', accountId: 'ana' };
        await fetchAndApplyPendingMessagesV2({ sessionId, outboxScope, isOutboxScopeCurrent: () => true,
            encryption: { getSessionEncryption: () => ({ decryptRaw: async (c: string) => open({ t: 'encrypted', c }) }) as never },
            request: async () => Response.json({ pending: [{ localId: request.localId, messageRole: 'user', content: request.content,
                status: 'queued', position: 0, createdAt: 1, updatedAt: 1 }] }) });
        const row = storage.getState().sessionPending[sessionId]!.messages[0]!;
        expect(prepareUserTextMessageBody(pendingMessageAsUserText(row)).text).toBe(shown);
        expect(resolvePendingMessageContentPresentation(row).returnedAnswer).toBe(true);

        // Delivered: the Session's host replaces the request with its authority and stores the message again.
        const protectedRequest = readSessionInputRequest(waiting.meta, 'stored')!;
        const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
        const settled = { ...waiting, meta: projectSettledSessionInputMeta({ meta: waiting.meta, request: protectedRequest, inputAdmissionReceipt,
            authority: settleSessionInputRequest({ request: protectedRequest, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt }) }) };
        const stored = crypto.mode === 'plain' ? { t: 'plain', v: settled }
            : { t: 'encrypted', c: encryptSessionPayload({ ctx: crypto.ctx, payload: settled }) };
        // Reopening reads the same stored bytes into an empty transcript.
        for (const _opening of ['first', 'again']) {
            const [message] = reducer(createReducer(), normalizeRawMessages([
                { id: 'message-1', localId: request.localId, seq: 4, createdAt: 2, raw: open(JSON.parse(JSON.stringify(stored))) as never }])).messages;
            if (message?.kind !== 'user-text') throw new Error('Expected the delivered answer');
            expect(prepareUserTextMessageBody(message).text).toBe(shown);
            // Message box history, rewind and the public link share this reader; fork and export have their own.
            expect(readMessageDisplayText(message)).toBe(shown);
            expect(resolveForkFromMessageSemantics({ message, messageSeqInclusive: 4 }).restoredDraftText).toBe(shown);
            expect(serializeTranscript([message], 'markdown')).toContain(shown);
        }
    });
});
