import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { configurationMock } = vi.hoisted(() => ({
    configurationMock: {
        activeServerDir: '',
    },
}));

vi.mock('@/configuration', () => ({
    configuration: configurationMock,
}));

import { createRegisteredSessionStateFieldMutation } from './sessionClientDurableMutationTypes';
import { applyRegisteredSessionStateFieldMutationToMetadata } from './applyRegisteredSessionStateFieldMutation';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import {
    loadSessionClientDurableMutationDeadLetters,
    loadSessionClientDurableMutationOutbox,
    recoverAuthoritativeSessionClientDurableMutationDeadLetters,
    resolveSessionClientDurableMutationDeadLetterPath,
    createSessionClientDurableMutationPersistenceContext,
    parseRuntimeSessionClientDurableMutation,
    parseDaemonSessionClientDurableMutation,
    saveSessionClientDurableMutationOutbox,
} from './sessionClientDurableMutationPersistence';

const runtimeState = {
    v: 1,
    sessionId: 'sess-1',
    machineId: 'machine-1',
    daemonId: 'daemon-1',
    observedAtMs: 100,
    runner: {
        pid: 4242,
        runtimeId: 'version:1.2.3',
        cliVersion: '1.2.3',
        entrypointVersion: '1.2.3',
        processCommandHash: 'hash-1',
        entrypointSource: 'process_command',
        startedBy: 'daemon',
        startingMode: 'remote',
    },
    daemon: {
        cliVersion: '1.2.4',
        startedWithCliVersion: '1.2.4',
        currentEntrypointVersion: 'version:1.2.4',
        currentEntrypointSource: 'launch_spec',
    },
    versionState: 'stale',
    statusSource: 'process_command_inferred',
    plannedRestart: {
        supported: true,
        eligible: true,
        disabledReason: null,
    },
} as const;

const runtimeActivityProjection = {
    state: 'active',
    activeCount: 1,
} as const;

describe('registered session-state durable mutation persistence', () => {
    beforeEach(async () => {
        configurationMock.activeServerDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-mutations-'));
    });

    afterEach(async () => {
        await rm(configurationMock.activeServerDir, { recursive: true, force: true });
    });

    it.each(['runtime', 'daemon'] as const)('opens retained %s turn mutations and preserves live admission rules', async (custody) => {
        const sessionId = 'sess-retained-turn';
        const parseQueuedMutation = custody === 'runtime' ? parseRuntimeSessionClientDurableMutation : parseDaemonSessionClientDurableMutation;
        const context = createSessionClientDurableMutationPersistenceContext({
            custody, sessionId, activeServerDir: configurationMock.activeServerDir, parseQueuedMutation,
        });
        const payload = { v: 1, sessionId, mutationId: 'retained-turn', turnId: 'turn-1', observedAt: 100,
            action: custody === 'runtime' ? 'begin' : 'end_session' } as const;
        const queued = { kind: 'session_turn_mutation', mutationId: payload.mutationId,
            payload: { ...payload, retiredField: true }, createdAt: 100, attempts: 0, nextAttemptAt: 0 };
        const live = parseQueuedMutation(queued, sessionId);
        expect(live.mutations).toEqual(custody === 'runtime' ? [{ ...queued, payload }] : []);
        await mkdir(dirname(context.paths.queuePath), { recursive: true });
        await writeFile(context.paths.queuePath, JSON.stringify({ v: 1, retiredField: true, mutations: [queued] }));
        const restored = await loadSessionClientDurableMutationOutbox(sessionId, context);
        expect(restored).toMatchObject([{ kind: 'session_turn_mutation', payload }]);
        expect(restored[0]?.payload).not.toHaveProperty('retiredField');
        await expect(loadSessionClientDurableMutationDeadLetters(sessionId, context)).resolves.toEqual([]);
    });

    it('opens retained transcript envelopes and provenance without losing the pending message', async () => {
        const sessionId = 'sess-retained-transcript';
        const payload = { v: 1, sessionId, mutationId: `transcript:${sessionId}:message-1`, source: 'transcript_message_append',
            localId: 'message-1', createdAt: 100, updatedAt: 100,
            content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Retained output' } }, retiredField: true },
            provenance: { kind: 'non_dependent', source: 'history', retiredField: true } };
        const context = createSessionClientDurableMutationPersistenceContext({ custody: 'runtime', sessionId,
            activeServerDir: configurationMock.activeServerDir, parseQueuedMutation: parseRuntimeSessionClientDurableMutation });
        await mkdir(dirname(context.paths.queuePath), { recursive: true });
        await writeFile(context.paths.queuePath, JSON.stringify({ v: 1, mutations: [{ kind: 'transcript_message_append',
            mutationId: payload.mutationId, payload, createdAt: 100, attempts: 0, nextAttemptAt: 0 }] }));
        const restored = await loadSessionClientDurableMutationOutbox(sessionId, context);
        expect(restored).toHaveLength(1);
        expect(restored[0]?.payload).toMatchObject({ content: { t: 'plain', v: payload.content.v },
            provenance: { kind: 'non_dependent', source: 'history' } });
        const opened = restored[0]?.payload as Record<string, unknown>;
        expect(opened.content).not.toHaveProperty('retiredField');
        expect(opened.provenance).not.toHaveProperty('retiredField');
        await expect(loadSessionClientDurableMutationDeadLetters(sessionId, context)).resolves.toEqual([]);
    });

    it('loads queued runtime.sessionRunner set mutations instead of dead-lettering them', async () => {
        const sessionId = 'sess-runtime-runner';
        const mutation = createRegisteredSessionStateFieldMutation({
            sessionId,
            fieldId: 'runtime.sessionRunner',
            deliveryClass: 'durable_best_effort',
            source: 'daemon',
            observedAt: 100,
            op: { kind: 'set', value: { ...runtimeState, retiredField: true,
                runner: { ...runtimeState.runner, retiredField: true } } },
        });

        await saveSessionClientDurableMutationOutbox(sessionId, [{
            kind: 'registered_session_state_field',
            mutationId: mutation.mutationId,
            payload: mutation,
            createdAt: 100,
            attempts: 0,
            nextAttemptAt: 0,
        }]);

        const loaded = await loadSessionClientDurableMutationOutbox(sessionId);

        expect(loaded).toHaveLength(1);
        expect(loaded[0]).toEqual(expect.objectContaining({
            kind: 'registered_session_state_field',
            payload: expect.objectContaining({
                fieldId: 'runtime.sessionRunner',
                op: { kind: 'set', value: runtimeState },
            }),
        }));
        await expect(loadSessionClientDurableMutationDeadLetters(sessionId)).resolves.toEqual([]);
    });

    it('loads stored role configuration with additive fields without dead-lettering the edit', async () => {
        const sessionId = 'sess-role-configuration';
        const configuration = { overrides: { builder: { roleId: 'builder', instructionsOverride: roleInstructionsFromTextV1('Keep this') } },
            sessionRoles: {}, notes: 'Stored notes' };
        const mutation = createRegisteredSessionStateFieldMutation({ sessionId, fieldId: 'intent.sessionRoles',
            deliveryClass: 'durable_required', source: 'ui', observedAt: 100, op: { kind: 'set', value: {
                ...configuration, future: true,
                overrides: { builder: { ...configuration.overrides.builder, future: true } },
            } } });
        await saveSessionClientDurableMutationOutbox(sessionId, [{ kind: 'registered_session_state_field',
            mutationId: mutation.mutationId, payload: mutation, createdAt: 100, attempts: 0, nextAttemptAt: 0 }]);
        const loaded = await loadSessionClientDurableMutationOutbox(sessionId);
        expect(loaded).toHaveLength(1);
        expect(loaded[0]).toMatchObject({ payload: { fieldId: 'intent.sessionRoles', op: { kind: 'set', value: configuration } } });
        await expect(loadSessionClientDurableMutationDeadLetters(sessionId)).resolves.toEqual([]);
    });

    it.each([
        { actionId: 'session.notes.set', input: { sessionId: 'sess-role-edit', notes: 'New Notes' } },
        { actionId: 'session.role.set', input: { sessionId: 'sess-role-edit', answersWorkerQuestions: false } },
    ] as const)('round trips a $actionId edit intent and preserves newer neighboring fields at replay', async (sessionRoleEdit) => {
        const sessionId = 'sess-role-edit';
        const mutation = { ...createRegisteredSessionStateFieldMutation({ sessionId, fieldId: 'intent.sessionRoles',
            source: 'ui', op: { kind: 'set', value: { overrides: {}, sessionRoles: {}, notes: 'New Notes' } } }),
            sessionRoleEdit };
        await saveSessionClientDurableMutationOutbox(sessionId, [{ kind: 'registered_session_state_field',
            mutationId: mutation.mutationId, payload: mutation, createdAt: 100, attempts: 0, nextAttemptAt: 0 }]);
        const [loaded] = await loadSessionClientDurableMutationOutbox(sessionId);
        expect(loaded?.kind).toBe('registered_session_state_field');
        if (loaded?.kind !== 'registered_session_state_field') throw new Error('Role edit journal was not restored');
        const replayed = applyRegisteredSessionStateFieldMutationToMetadata({ ...createTestMetadata(), work: {
            sessionRolesV1: { roleId: 'builder', inheritedFrom: 'lead',
                overrides: { scout: { roleId: 'scout', workspaceWrites: 'deny' } }, sessionRoles: {}, notes: 'Newer notes' },
        } }, loaded.payload);
        expect(replayed.work?.sessionRolesV1).toEqual({ roleId: 'builder', inheritedFrom: 'lead',
            overrides: { scout: { roleId: 'scout', workspaceWrites: 'deny' } }, sessionRoles: {},
            notes: sessionRoleEdit.actionId === 'session.notes.set' ? 'New Notes' : 'Newer notes',
            ...(sessionRoleEdit.actionId === 'session.role.set' ? { answersWorkerQuestions: false } : {}),
        });
        await expect(loadSessionClientDurableMutationDeadLetters(sessionId)).resolves.toEqual([]);
    });

    it.each(['foreign-session', 'foreign-field', 'unknown-edit'])('rejects a misbound %s Role edit journal', kind => {
        const sessionId = 'sess-role-edit';
        const mutation = createRegisteredSessionStateFieldMutation({ sessionId, fieldId: 'intent.sessionRoles',
            source: 'ui', op: { kind: 'set', value: { overrides: {}, sessionRoles: {}, notes: 'New Notes' } } });
        const payload = { ...mutation, ...(kind === 'foreign-field' ? { fieldId: 'intent.role', op: { kind: 'set', value: 'builder' } } : {}),
            sessionRoleEdit: { actionId: kind === 'unknown-edit' ? 'session.unknown' : 'session.notes.set',
                input: { sessionId: kind === 'foreign-session' ? 'another-session' : sessionId, notes: 'New Notes' } } };
        expect(parseRuntimeSessionClientDurableMutation({ kind: 'registered_session_state_field', mutationId: mutation.mutationId,
            payload, createdAt: 100, attempts: 0, nextAttemptAt: 0 }, sessionId, true).mutations).toEqual([]);
    });

    it('preserves a retained queued Role memory reference in the canonical Session stack on replay', async () => {
        const sessionId = 'sess-retained-role-context';
        // 68edc1dab944 roleActions.ts persisted this carrier on notes/configuration edits.
        const mutation = createRegisteredSessionStateFieldMutation({ sessionId, fieldId: 'intent.sessionRoles',
            deliveryClass: 'durable_required', source: 'ui', observedAt: 100, op: { kind: 'set', value: {
                overrides: {}, sessionRoles: {}, notes: 'Queued notes', memoryDocRef: { kind: 'doc', artifactId: 'retained-doc' },
            } } });
        await saveSessionClientDurableMutationOutbox(sessionId, [{ kind: 'registered_session_state_field',
            mutationId: mutation.mutationId, payload: mutation, createdAt: 100, attempts: 0, nextAttemptAt: 0 }]);
        const loaded = await loadSessionClientDurableMutationOutbox(sessionId);
        await saveSessionClientDurableMutationOutbox(sessionId, loaded);
        const restored = await loadSessionClientDurableMutationOutbox(sessionId);
        const queued = restored[0];
        if (!queued || queued.kind !== 'registered_session_state_field') throw new Error('Retained Role edit was not restored');
        const neighbor = { id: 'neighbor', ref: { kind: 'doc' as const, artifactId: 'neighbor' },
            enabled: true, placement: 'system_append' as const };
        const replayed = applyRegisteredSessionStateFieldMutationToMetadata(
            createTestMetadata({ work: { promptStack: [neighbor], memoryEnabled: false } }), queued.payload);
        expect(replayed).toMatchObject({ work: { memoryEnabled: false,
            sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Queued notes' },
            promptStack: [neighbor, { id: 'session.legacy-role-memory', ref: { kind: 'doc', artifactId: 'retained-doc' },
                enabled: true, placement: 'system_append' }],
        } });
        expect(replayed.work?.sessionRolesV1).not.toHaveProperty('memoryDocRef');
        await expect(loadSessionClientDurableMutationDeadLetters(sessionId)).resolves.toEqual([]);
    });

    it('loads queued runtime.activity set mutations instead of dead-lettering them', async () => {
        const sessionId = 'sess-runtime-activity';
        const mutation = createRegisteredSessionStateFieldMutation({
            sessionId,
            fieldId: 'runtime.activity',
            deliveryClass: 'durable_best_effort',
            source: 'runtime',
            observedAt: 100,
            op: { kind: 'set', value: runtimeActivityProjection },
        });

        await saveSessionClientDurableMutationOutbox(sessionId, [{
            kind: 'registered_session_state_field',
            mutationId: mutation.mutationId,
            payload: mutation,
            admissionOrder: 37,
            createdAt: 100,
            attempts: 0,
            nextAttemptAt: 0,
        }]);

        const loaded = await loadSessionClientDurableMutationOutbox(sessionId);

        expect(loaded).toHaveLength(1);
        expect(loaded[0]).toEqual(expect.objectContaining({
            kind: 'registered_session_state_field',
            mutationId: `runtime-activity-snapshot:${sessionId}`,
            admissionOrder: 37,
            payload: expect.objectContaining({
                fieldId: 'runtime.activity',
                op: { kind: 'set', value: runtimeActivityProjection },
            }),
        }));
        await expect(loadSessionClientDurableMutationDeadLetters(sessionId)).resolves.toEqual([]);
    });

    it.each([0, -1, Number.MAX_SAFE_INTEGER + 1, 1.5])(
        'quarantines a present invalid registered-field admission order (%s)',
        async (admissionOrder) => {
            const sessionId = `sess-invalid-admission-${String(admissionOrder).replaceAll('.', '-')}`;
            const mutation = createRegisteredSessionStateFieldMutation({
                sessionId,
                fieldId: 'runtime.activity',
                deliveryClass: 'durable_best_effort',
                source: 'runtime',
                observedAt: 100,
                op: { kind: 'set', value: runtimeActivityProjection },
            });

            await saveSessionClientDurableMutationOutbox(sessionId, [{
                kind: 'registered_session_state_field',
                mutationId: mutation.mutationId,
                payload: mutation,
                admissionOrder,
                createdAt: 100,
                attempts: 0,
                nextAttemptAt: 0,
            }]);

            await expect(loadSessionClientDurableMutationOutbox(sessionId)).resolves.toEqual([]);
            await expect(loadSessionClientDurableMutationDeadLetters(sessionId)).resolves.toEqual([
                expect.objectContaining({
                    kind: 'registered_session_state_field',
                    mutationId: mutation.mutationId,
                    reason: 'invalid_registered_session_state_field_admission_order',
                }),
            ]);
        },
    );

    it('loads queued canonical display-title mutations instead of dead-lettering them', async () => {
        const sessionId = 'sess-display-title';
        const value = {
            title: 'Persisted title',
            updatedAt: 123,
            staleBehavior: 'bump-if-value-changed',
        } as const;
        const mutation = createRegisteredSessionStateFieldMutation({
            sessionId,
            fieldId: 'display.title',
            deliveryClass: 'durable_best_effort',
            source: 'runtime',
            observedAt: 100,
            op: { kind: 'set', value },
        });

        await saveSessionClientDurableMutationOutbox(sessionId, [{
            kind: 'registered_session_state_field',
            mutationId: mutation.mutationId,
            payload: mutation,
            createdAt: 100,
            attempts: 0,
            nextAttemptAt: 0,
        }]);

        const loaded = await loadSessionClientDurableMutationOutbox(sessionId);

        expect(loaded).toHaveLength(1);
        expect(loaded[0]).toEqual(expect.objectContaining({
            kind: 'registered_session_state_field',
            payload: expect.objectContaining({
                fieldId: 'display.title',
                deliveryClass: 'durable_best_effort',
                op: { kind: 'set', value },
            }),
        }));
        await expect(loadSessionClientDurableMutationDeadLetters(sessionId)).resolves.toEqual([]);
    });

    it('does not consume authoritative dead-letter recovery before the outbox commit', async () => {
        const sessionId = 'sess-authoritative-recovery-order';
        const deadLetterPath = resolveSessionClientDurableMutationDeadLetterPath(sessionId);
        await mkdir(dirname(deadLetterPath), { recursive: true });
        await writeFile(deadLetterPath, JSON.stringify({
            v: 1,
            entries: [{
                v: 1,
                kind: 'session_end',
                sessionId,
                mutationId: 'recover-session-end',
                reason: 'retry_exhausted',
                deadLetteredAt: 100,
                queuedMutation: {
                    kind: 'session_end',
                    mutationId: 'recover-session-end',
                    payload: {
                        v: 1,
                        sessionId,
                        mutationId: 'recover-session-end',
                        source: 'session_end',
                        observedAt: 100,
                    },
                    createdAt: 100,
                    attempts: 1,
                    nextAttemptAt: 0,
                },
            }],
        }), 'utf8');

        await expect(recoverAuthoritativeSessionClientDurableMutationDeadLetters(sessionId)).resolves.toEqual([
            expect.objectContaining({ mutationId: 'recover-session-end' }),
        ]);

        const persisted = JSON.parse(await readFile(deadLetterPath, 'utf8')) as { entries: unknown[] };
        expect(persisted.entries).toEqual([
            expect.not.objectContaining({ recoveryAttemptedAt: expect.any(Number) }),
        ]);
    });
});
