import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { expect, it } from 'vitest';

import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { t } from '@/text';
import { describeQuestionResponseFailure } from './sendQuestionAnswer';

it.each([
    ['a request the browser could not send', new TypeError('Failed to fetch')],
    ['a closed socket', new RpcError('Socket not connected', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE)],
])('says the same about an answer that could not reach the Home: %s', (_case, rejection) => {
    let refused: unknown;
    try {
        requireActionSuccess({ ok: false, ...normalizeActionExecutorThrownError(rejection) });
    } catch (error) {
        refused = error;
    }
    expect(describeQuestionResponseFailure(refused)).toBe(t('tools.askUserQuestion.offlineRetry'));
});

it('omits a transcript row time from the answer occurrence', async () => {
    const { sendQuestionAnswer } = await import('./sendQuestionAnswer');
    let received: Record<string, unknown> | undefined;
    const result = await sendQuestionAnswer({
        answer: async input => {
            received = input;
        },
        request: { id: 'question-1', turnId: 'turn-1', createdAt: 1234, createdAtIsTranscriptOnly: true },
        requestKey: 'question-1',
        payload: { answers: { choice: ['yes'] }, answerDetails: {} },
        onAccepted: () => {},
    });
    expect(result).toBe('sent');
    expect(received).toMatchObject({ id: 'question-1', turnId: 'turn-1', answers: { choice: ['yes'] } });
    expect(received).not.toHaveProperty('requestCreatedAt');
});

it('reopens the exact Bot memory, replaces its sentence in place and tells the Agent once', async () => {
    const { SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { SessionContextIntentV1Schema, writeSessionContextIntentV1ToMetadata } =
        await import('@happier-dev/protocol/sessions/context/sessionContextV1');
    const { MemoryDocBodyV1Schema } = await import('@happier-dev/protocol/prompts/library/memoryDocV1');
    const { buildSessionUserActionAnswerItems } = await import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1');
    const { createUiActionExecutorBoundary, createActionExecutorBoundaryFixture } =
        await import('@/dev/testkit/fixtures/actionExecutorBoundary');
    const { createQuestionMemoryDocumentActions } = await import('@/sync/ops/promptLibrary/memoryDocuments');
    const { readQuestionCorrectionDraft, send } = await import('@/sync/ops/questionCorrection/questionCorrection');
    const { createBotQuestionMemory, readBotQuestionMemoryDestination } = await import('./botQuestionMemory');
    const { normalizeAskUserQuestionInput } = await import('./askUserQuestionContent');
    const { sendQuestionAnswer } = await import('./sendQuestionAnswer');
    const scope = { serverId: 'home', accountId: 'person' };
    const source = { scope, sessionId: 'bot', messageId: 'question-row' };
    const sourceMessageRef = { kind: 'session', session: { serverId: scope.serverId, sessionId: source.sessionId }, messageId: source.messageId } as const;
    const ref = { kind: 'doc', artifactId: 'bot-memory', serverId: scope.serverId } as const;
    let metadata: Record<string, unknown> = { bot: { kind: 'bot' } };
    let metadataRevision = 1;
    let document: import('@happier-dev/protocol/prompts/library/promptLibraryActionOperations').PromptLibraryStoredArtifact | undefined;
    let nextFact = 0;
    const modelAnswers: unknown[] = [];
    const modelCorrections = new Map<string, { message: string; meta: unknown }>();
    const executor = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
        sessionUserActionAnswer: async ({ requestId, turnId, requestCreatedAt, answers }) => {
            modelAnswers.push({ requestId, turnId, requestCreatedAt, answers });
            return { ok: true };
        },
        sessionSendMessage: async ({ localId, message, messageMeta }) => {
            if (!localId || modelCorrections.has(localId)) throw new Error('Duplicate correction delivery');
            modelCorrections.set(localId, { message, meta: messageMeta });
            return { status: 'accepted', localId };
        },
        sessionStateFieldSet: async input => {
            expect(input.sessionId).toBe(source.sessionId);
            if (input.fieldId !== 'intent.context') throw new Error('Expected to write the Session context');
            expect(input.expectedMetadataRevision).toBe(metadataRevision);
            metadata = writeSessionContextIntentV1ToMetadata(metadata, SessionContextIntentV1Schema.parse(input.value));
            metadataRevision++;
            return { ok: true };
        },
        memoryLibrary: {
            serverId: scope.serverId, randomId: () => 'fact-' + ++nextFact,
            readSession: async () => ({ metadata, revision: metadataRevision }),
            store: {
                read: async id => document?.id === id ? document : null,
                create: async ({ header, body, memoryDecisionSource }) => {
                    expect(document).toBeUndefined();
                    expect(memoryDecisionSource).toEqual(sourceMessageRef);
                    const revision = { headerVersion: 1, bodyVersion: 1 };
                    document = { id: ref.artifactId, header, body, revision };
                    return { artifactId: ref.artifactId, revision };
                },
                update: async input => {
                    const before = document;
                    if (!before?.revision) throw new Error('Memory must exist before its revision is replaced');
                    expect(input.artifactId).toBe(before.id);
                    expect(input.expectedRevision).toEqual(before.revision);
                    const revision = { ...before.revision, bodyVersion: before.revision.bodyVersion + 1 };
                    document = { ...before, body: input.body, revision };
                    return { revision };
                },
            },
            readExposure: async () => ({ grants: { artifactId: ref.artifactId, ownerAccountId: scope.accountId,
                access: 'owner', grants: [] }, publicShares: { publicShares: [] } }),
        },
    }), scope.accountId);
    const open = () => createBotQuestionMemory(
        createQuestionMemoryDocumentActions((id, input, serverId, signal) =>
            executor.execute(id, input, { serverId, signal, surface: 'ui' })),
        (row, draft, retainedSentence) => send(row, draft, retainedSentence, (id, input) => executor.execute(id, input, { serverId: scope.serverId, surface: 'ui' })),
    );
    const decision = { text: 'Send the weekly digest on Monday.', reason: 'The weekly review is on Monday.' };
    const destination = readBotQuestionMemoryDestination(metadata);
    const first = open();
    const reviewed = await first.read(source, destination);
    expect(destination).toEqual({ kind: 'new' });
    expect(reviewed).toEqual({ kind: 'not_saved', document: null });
    const answer = { answers: { 'Which day?': ['Monday'] }, answerDetails: {} };
    const request = { id: 'question-1', turnId: 'turn-1', createdAt: 2 };
    let retention: unknown;
    expect(await sendQuestionAnswer({
        answer: async ({ id, turnId, requestCreatedAt, answers }) => {
            requireActionSuccess(await executor.execute(SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, {
                sessionId: source.sessionId, requestId: id, turnId, requestCreatedAt,
                answers: buildSessionUserActionAnswerItems(answers ?? {}),
            }, { serverId: scope.serverId, surface: 'ui' }));
        },
        request, requestKey: request.id, payload: answer, onAccepted: () => {},
        remember: { save: () => first.save(source, reviewed, decision, metadataRevision), onSettled: result => {
            retention = result;
            throw new Error('The caller lost its retained presentation');
        } },
    })).toBe('sent');
    expect(modelAnswers).toEqual([{ requestId: request.id, turnId: request.turnId, requestCreatedAt: request.createdAt,
        answers: [{ question: 'Which day?', values: ['Monday'] }] }]);
    expect(retention).toMatchObject({ ok: true, result: { ref, attachment: 'attached' } });

    const reopened = open();
    const saved = await reopened.read(source, readBotQuestionMemoryDestination(metadata));
    expect(saved).toMatchObject({ kind: 'saved', document: { ref, title: 'Bot memory' }, text: decision.text });
    const readBody = () => {
        if (typeof document?.body !== 'string') throw new Error('Missing Bot memory body');
        return MemoryDocBodyV1Schema.parse(JSON.parse(document.body));
    };
    expect(readBody().index).toMatchObject([{ text: decision.text, decision: { sourceMessageRef } }]);
    expect(await reopened.read({ ...source, messageId: 'a-different-question' }, readBotQuestionMemoryDestination(metadata)))
        .toMatchObject({ kind: 'not_saved' });
    if (saved.kind !== 'saved') throw new Error('Expected the retained sentence');
    const row = {
        kind: 'question',
        source: { scope, sessionId: source.sessionId },
        occurrence: { ...scope, sessionId: source.sessionId, requestId: request.id, turnId: request.turnId, requestCreatedAt: request.createdAt },
        questions: normalizeAskUserQuestionInput({ questions: [{ question: 'Which day?' }] })?.questions,
        answer: { values: answer.answers }, askingSession: { canWrite: true, machineId: 'machine' },
    } satisfies import('@/sync/ops/questionCorrection/questionCorrectionTypes').QuestionCorrectionTarget;
    const correctedText = 'Send the weekly digest on Monday after the review.';
    const draft = { answers: answer.answers };
    expect(await reopened.change(saved, { ...source, scope: { ...scope, accountId: 'other' } }, row, draft, correctedText, () => true))
        .toEqual({ kind: 'refused', reason: 'source_unknown' });
    expect(readBody().index).toMatchObject([{ text: decision.text }]);
    const corrected = await reopened.change(saved, source, row, draft, correctedText, () => true);
    expect(corrected).toMatchObject({ kind: 'corrected', memory: { document: { ref } }, delivery: { status: 'waiting_for_computer' } });
    const afterChange = await open().read(source, readBotQuestionMemoryDestination(metadata));
    expect(afterChange).toMatchObject({ kind: 'saved', document: { ref }, text: correctedText });
    if (afterChange.kind !== 'saved') throw new Error('Expected the same retained decision after Change');
    expect(await open().change(afterChange, source, row, draft, correctedText, () => true)).toMatchObject(corrected);
    expect(readBody().index).toMatchObject([{ text: correctedText, supersedes: saved.factId, decision: { sourceMessageRef } }]);
    expect(readBody().index).toHaveLength(1);
    let retained = afterChange;
    for (const text of [decision.text, correctedText]) {
        expect(await open().change(retained, source, row, draft, text, () => true)).toMatchObject({
            kind: 'corrected', memory: { document: { ref }, text }, delivery: { status: 'waiting_for_computer' },
        });
        const reopenedEdit = await open().read(source, readBotQuestionMemoryDestination(metadata));
        if (reopenedEdit.kind !== 'saved') throw new Error('Expected the edited sentence to survive a reopen');
        expect(reopenedEdit.factId).not.toBe(retained.factId);
        retained = reopenedEdit;
    }
    expect(readBody().index).toMatchObject([{ text: correctedText }]);
    expect(readBody().index).toHaveLength(1);
    expect([...modelCorrections.values()].map(({ message, meta }) => ({
        message, draft: readQuestionCorrectionDraft(row, meta),
    }))).toEqual([correctedText, decision.text, correctedText].map(message => ({ message, draft })));
});
