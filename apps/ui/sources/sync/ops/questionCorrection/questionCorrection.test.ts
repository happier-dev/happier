import { describe, expect, it } from 'vitest';
import { SessionSendMessageInputSchema } from '@happier-dev/protocol/actions/specs/session/messages';
import { withParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { SessionUserMessageSendRequestSchema } from '@happier-dev/protocol/sessions/userMessageRpc';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { DecisionHistoryRow } from '@/activity/history/decisionHistoryTypes';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { readAddressedSessionInputs } from '@/sync/api/session/sessionMessageInvocationApi';
import { readStoredSessionRawRecordSync } from '@/sync/runtime/readStoredSessionContent';
import {
    canCorrect, describeQuestionCorrection, questionCorrectionLocalId, questionCorrectionMessageMeta, readQuestionCorrectionDraft, send,
} from './questionCorrection';

const scope = { serverId: 'home', accountId: 'person' };
const prompt = { questions: [{ question: 'Where?' }, { question: 'When?' }] };
const row = {
    key: 'first', kind: 'question', status: 'approved', tool: 'AskUserQuestion',
    source: { scope, sessionId: 'session' },
    occurrence: { ...scope, sessionId: 'session', requestId: 'request', requestCreatedAt: 15 },
    prompt, questions: normalizeAskUserQuestionInput(prompt)?.questions,
    answer: { values: { 'Where?': ['Here'], 'When?': ['Today'] } },
    askingSession: { canWrite: true, machineId: 'machine' },
    memorySeed: { kind: 'absent', reason: 'transcript_required' },
} satisfies DecisionHistoryRow;

describe('question corrections', () => {
    it('passes the matching occurrence and draft through ordinary authored message metadata', () => {
        const draft = { answers: { 'Where?': ['There'] }, answerDetails: { 'Where?': { note: 'A note' } } };
        const input = SessionSendMessageInputSchema.parse({
            sessionId: row.source.sessionId, localId: questionCorrectionLocalId(row, draft),
            message: 'A correction in plain text', messageMeta: questionCorrectionMessageMeta(row, draft),
            requestedAction: { v: 1, kind: 'send_now' }, reply: 'none',
        });
        expect('messageMeta' in input).toBe(true);
        const meta = 'messageMeta' in input ? input.messageMeta : undefined;
        expect(readQuestionCorrectionDraft(row, meta)).toEqual(draft);
        expect(readQuestionCorrectionDraft({ ...row, occurrence: { ...row.occurrence, requestCreatedAt: 16 } }, meta)).toBeUndefined();
    });

    it('retains the correction through the Run recipient and ordinary stored message codecs', () => {
        const runId = 'run_aaaa1111bb';
        const runRow: DecisionHistoryRow = { ...row, occurrence: { ...scope, runId, requestId: 'request', requestCreatedAt: 15 } };
        const draft = { answers: { 'Where?': ['There'] } };
        const sendMeta = withParticipantRecipientV1(questionCorrectionMessageMeta(runRow, draft), { kind: 'execution_run', runId });
        const text = 'Correction to my answer. Where? First answer: Here. Now: There.';
        const input = SessionUserMessageSendRequestSchema.parse({ text, meta: sendMeta });
        const stored = readStoredSessionRawRecordSync({ t: 'plain', v: {
            role: 'user', content: { type: 'text', text: input.text }, meta: input.meta,
        } });
        expect(stored?.content).toEqual({ type: 'text', text });
        expect(readQuestionCorrectionDraft(runRow, stored?.meta)).toEqual(draft);
    });

    it('keeps the first answer through further corrections and includes only changed questions', () => {
        const previous = { answers: { 'Where?': ['There'], 'When?': ['Today'] } };
        const draft = { answers: { 'When?': ['Today'], 'Where?': ['Here'] } };
        expect(describeQuestionCorrection(row, previous)).toEqual([{ question: 'Where?', first: 'Here', next: 'There' }]);
        expect(describeQuestionCorrection(row, draft, previous)).toEqual([{ question: 'Where?', first: 'Here', next: 'Here' }]);
        expect(describeQuestionCorrection(row, draft)).toEqual([]);
        expect(questionCorrectionLocalId(row, draft))
            .toBe(questionCorrectionLocalId(row, { answers: { 'Where?': ['Here'], 'When?': ['Today'] } }));
        expect(questionCorrectionLocalId(row, draft)).not.toBe(questionCorrectionLocalId(row, previous));
    });

    it('uses recorded write, computer and lifetime facts', () => {
        expect(canCorrect(row)).toEqual({ ok: true });
        expect(canCorrect({ ...row, kind: 'approval' })).toEqual({ ok: false, reason: 'source_unknown' });
        expect(canCorrect({ ...row, askingSession: { ...row.askingSession, archivedAt: 32 } })).toEqual({ ok: false, reason: 'work_over' });
        expect(canCorrect({ ...row, askingSession: { ...row.askingSession, canWrite: false } })).toEqual({ ok: false, reason: 'write_forbidden' });
        expect(canCorrect({ ...row, askingSession: { canWrite: true } })).toEqual({ ok: false, reason: 'computer_unknown' });
    });

    it('sends a typed correction refusal rather than display text', async () => {
        const result = await send({ ...row, askingSession: { ...row.askingSession, canWrite: false } }, {
            answers: { 'Where?': ['There'] },
        });
        expect(result).toMatchObject({ status: 'failed', reason: { kind: 'refusal', code: 'write_forbidden' } });
    });

    it('reopens retained drafts with the ordinary delivery owner’s waiting, refusal and arrival states', async () => {
        const draft = { answers: { 'Where?': ['There'] } };
        const home = await serveAccountHomes({
            homes: [{ key: 'a', serverUrl: 'https://correction-reopen.test', accountId: 'person' }],
            route(request) {
                if (request.path === '/v2/sessions/session') {
                    return Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'session' })));
                }
                if (request.path === '/v2/sessions/session/pending') {
                    return Response.json({ pending: [
                        { localId: 'correction-waiting', status: 'queued', deliveryStatus: { status: 'queued' } },
                        { localId: 'correction-blocked', status: 'queued', deliveryStatus: { status: 'blocked', reason: 'runtime_config_blocked' } },
                    ] });
                }
                if (request.path.includes('/messages/by-local-id/')) {
                    const localId = request.path.split('/').at(-1);
                    return Response.json({ message: { id: `message-${localId}`, localId,
                        seq: 1, createdAt: 30, updatedAt: 30,
                        ...(localId === 'correction-arrived' ? { turnStartWitnessId: 'turn' } : {}),
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'A correction' },
                            meta: questionCorrectionMessageMeta(row, draft) } },
                    } });
                }
                return undefined;
            },
        });
        try {
            const details = await readAddressedSessionInputs({ scope: { serverId: home.homes.a!.id, accountId: 'person' },
                sessionId: 'session', isCurrent: () => true, localIds: ['correction-arrived'],
                matchesPendingId: localId => localId.startsWith('correction-') });
            expect(details.map(detail => [detail.localId, detail.delivery, readQuestionCorrectionDraft(row, detail.meta)]))
                .toEqual([
                    ['correction-arrived', { status: 'arrived' }, draft],
                    ['correction-waiting', { status: 'waiting_for_computer' }, draft],
                    ['correction-blocked', { status: 'failed', reason: 'runtime_config_blocked' }, draft],
                ]);
        } finally {
            await home.dispose();
        }
    });
});
