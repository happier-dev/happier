// @vitest-environment jsdom
import german from '../../../assets/i18n/de.json';
import * as React from 'react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import type { SelectActionInputResult } from '@happier-dev/plugin-sdk/ui';
import type { TriageEntryRepositoryRefV1 } from '@happier-dev/triage-protocol/v1';
import {
    REVIEW_TRIAGE_SOURCE_V1,
    reviewTriageLocalRefV1,
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
} from '@happier-dev/triage-protocol/v1';
import { TESTKIT_OBSERVED_REVISION, testkitConfiguredInstance, testkitTriageActionId } from '../../sessions/testkit/entrySessionTestkit.test-support.js';
import { testkitEntryRef, testkitLocator, testkitSnapshot, testkitViewer } from '../../corpus/testkit/observations.test-support.js';
import { TriageStartEntrySessionInputV1Schema, TriageStartEntrySessionResultV1Schema, type TriageStartEntrySessionInputV1 } from '../../actions/entrySessionProtocol.js';
import { readTriageActionsForSurface } from '../../actions/actionsCatalog.js';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { executeInternalTaskAction, type AccountJsonKvRow } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createTestkitCorpusCollections } from '../../corpus/testkit/corpusCollections.test-support.js';
import { administerConfiguredSourceInstance } from '../../corpus/configuration/administerConfiguredSourceInstance.js';
import { CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SOURCE_INSTANCES_COLLECTION_ID } from '../../corpus/collections/ids.js';
import { registeredTriageActionHandler, spawnSuccess, testkitReadOnlySourceSnapshot, testkitSourceInstanceDraft, TESTKIT_SPAWN_REQUEST } from '../../sessions/testkit/entrySessionTestkit.test-support.js';
import { TRIAGE_DEFAULT_ACTIONS_V1, TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } from '../../settings/actions.js';
import { createTestkitAccountKv } from '../../settings/testkit/accountKv.test-support.js';

/** Only host transport handlers are substituted; the public client and provider run for real. */
type BoundaryHost = Readonly<{
    presentActionFailure?: import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['presentActionFailure'];
    executeAction: (actionId: string, input: unknown, options?: Readonly<{
        signal?: AbortSignal;
        selectedActionInput?: unknown;
    }>) => Promise<unknown>;
    selectActionInput?: (request: unknown) => Promise<unknown>;
    openNewSession?: () => Promise<void>;
    notify?: (message: string) => Promise<void>;
}>;

import {
    resolveTriageBulkStartRouteV1,
    useTriageBulkEntrySessions,
    type TriageBulkSessionsControllerV1,
} from './useBulkEntrySessions.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('bulk authoring route', () => {
    it('lets an explicit direct destination override compose only when a real instruction exists', () => {
        expect(resolveTriageBulkStartRouteV1(
            'oneSessionForAllEntries',
            'Compare both entries.',
        )).toBe('direct');
        expect(resolveTriageBulkStartRouteV1(
            'oneSessionPerEntry',
            null,
        )).toBe('refusedCompose');
        expect(resolveTriageBulkStartRouteV1(
            'attachAllToNewSession',
            null,
        )).toBe('seedNewSession');
        expect(resolveTriageBulkStartRouteV1(
            'oneSessionPerEntry',
            'Fix this.',
        )).toBe('direct');
    });
});

const ENTRY = Object.freeze({
    key: 'entry-17',
    entryRef: {
        source: { pluginId: 'happier.example.source', localId: 'example-forge' },
        kindId: 'pull-request',
        collisionScope: 'example/repository',
        entryId: '17',
    },
    display: { scopeLabel: 'example/repository' },
    sourceInstance: {
        source: { pluginId: 'happier.example.source', localId: 'example-forge' },
        sourceInstanceId: '11111111-1111-4111-8111-111111111111',
    },
    presentation: { label: 'Entry 17' },
    workflowSubject: 'pullRequest' as const,
});

const REPOSITORY_A = Object.freeze({
    kind: 'github' as const,
    deployment: 'https://example.test',
    repository: 'example/repository-a',
});
const REPOSITORY_B = Object.freeze({
    kind: 'github' as const,
    deployment: 'https://example.test',
    repository: 'example/repository-b',
});

function repositoryEntry(
    entryId: string,
    repository: TriageEntryRepositoryRefV1,
) {
    return Object.freeze({
        ...ENTRY,
        key: `entry-${entryId}`,
        entryRef: { ...ENTRY.entryRef, entryId },
        repository,
    });
}

function action(profileId: string | null) {
    return Object.freeze({
        actionId: 'bulk-cancel',
        label: 'Bulk cancel',
        enabled: true,
        appliesTo: ['pullRequest' as const],
        profileId,
        workspaceMode: 'reference_only' as const,
        target: {
            kind: 'agent' as const,
            promptInvocationId: null,
            seededFallbackInstruction: 'Start this entry.',
            delivery: 'send' as const,
        },
    });
}

function repositoryAction() {
    return Object.freeze({
        ...action(null),
        workspaceMode: 'repository' as const,
    });
}

function deferredHost(deferredAction: 'sessions.spawn.profiles.list' | 'projects.list') {
    let observedSignal: AbortSignal | undefined;
    let release!: () => void;
    const host = {
        executeAction: async (
            actionId: string,
            _input: unknown,
            options?: Readonly<{ signal?: AbortSignal }>,
        ) => {
            if (actionId !== deferredAction) {
                throw new Error(`triage:test:unexpectedAction:${actionId}`);
            }
            observedSignal = options?.signal;
            await new Promise<void>((resolve, reject) => {
                release = resolve;
                options?.signal?.addEventListener('abort', () => reject(
                    Object.assign(new Error('aborted'), { name: 'AbortError' }),
                ), { once: true });
            });
            return deferredAction === 'projects.list' ? { items: [], truncated: false } : { items: [] };
        },
    } as unknown as BoundaryHost;
    return { host, readSignal: () => observedSignal, release: () => release() };
}

let fixture: PluginUiTestkit | null = null;
let controller: TriageBulkSessionsControllerV1 | null = null;
let nextCreationKey = 1;
const mintCreationKey = () => `creation-${nextCreationKey++}`;

function MountedController(): React.ReactElement | null {
    controller = useTriageBulkEntrySessions({
        mintCreationKey,
    });
    return null;
}

async function mount(host: BoundaryHost, targetedContributions?: ReturnType<typeof createSurfaceContextFixture>['targetedContributions'], actions = [action(null)] as readonly import('../../settings/actions.js').TriageActionV1[], locale?: 'de'): Promise<void> {
    const catalog = createTestkitAccountKv({ [TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1]: { v: 1, actions: [...actions] } });
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'bulk-controller-fixture', mountNonce: 'bulk-controller-mount' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: defineUiSurface(MountedController),
            surfaceContext: createSurfaceContextFixture({ ...(locale === undefined ? {} : { locale, translations: german }), targetedContributions: targetedContributions ?? {
                target: { pluginId: 'happier.triage', occurrenceId: 'triage-generation',
                    sourceCustody: { kind: 'development', registeredRootId: 'triage-root' } },
                points: [],
            } }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            handlers: {
                ...(host.presentActionFailure === undefined ? {} : { presentActionFailure: host.presentActionFailure }),
                executeAction: async ({ action, input, signal, selectedActionInput }) => testkitTriageActionId(action) === 'actions/read-v1'
                    ? await readTriageActionsForSurface({ v: 1 }, { catalog: catalog.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1) })
                    : await host.executeAction(testkitTriageActionId(action), input, { signal, selectedActionInput }) as JsonValue,
                ...(host.selectActionInput === undefined ? {} : {
                    selectActionInput: async ({ request }) => (
                        await host.selectActionInput!(request) as SelectActionInputResult
                    ),
                }),
                ...(host.openNewSession === undefined ? {} : { openNewSession: host.openNewSession }),
                ...(host.notify === undefined ? {} : { notify: async ({ message }) => host.notify!(message) }),
            },
        });
    });
}

async function flush(): Promise<void> {
    for (let turn = 0; turn < 8; turn += 1) {
        await act(async () => { await Promise.resolve(); });
    }
}

it.each(['oneSessionForAllEntries', 'oneSessionPerEntry'] as const)('keeps the spawn refusal code and cause for the bar, without a notice over it, for %s', async destination => {
    const failureCause = { phase: 'session.spawn_new', errorClass: 'Error', errorCode: 'SPAWN_VALIDATION_FAILED', httpStatus: null } as const;
    const notifications: string[] = [];
    await mount({
        executeAction: async id => id === 'projects.list' ? { items: [], truncated: false }
            : { v: 1, type: 'creationFailed', failureCode: 'spawn_failed', failureCause },
        selectActionInput: async () => ({ kind: 'serverStartDraft', draft: {
            executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } },
            directory: { kind: 'path', path: '/workspace' },
        } }),
        notify: async message => { notifications.push(message); },
    });
    await act(async () => { controller?.run({ action: action(null), destination, entries: [ENTRY] }); });
    await flush();
    expect(controller?.phase).toMatchObject({ kind: 'settled', results: [{ outcome: { start: { failureCode: 'spawn_failed', failureCause } } }] });
    expect(notifications).toEqual([]);
});

beforeEach(() => {
    controller = null;
    nextCreationKey = 1;
});

afterEach(async () => {
    await act(async () => { await fixture?.dispose(); });
    fixture = null;
});

describe('bulk cancellation ownership', () => {
    it('presents an unavailable exact Stop without losing the ongoing bulk result', async () => {
        let finish!: () => void;
        const completion = new Promise<void>(resolve => { finish = resolve; });
        const notices: string[] = [];
        let starts = 0;
        await mount({ executeAction: async id => {
            if (id === 'projects.list') return { items: [], truncated: false };
            if (id === 'sessions/start-entry-v1') {
                starts += 1;
                await completion;
                return { v: 1, type: 'creationFailed' };
            }
            if (id === 'action.operations.list') return { items: [], nextCursor: null };
            throw new Error(`unexpected Action ${id}`);
        }, notify: async message => { notices.push(message); } });
        await act(async () => { controller?.run({ action: action(null), destination: 'oneSessionPerEntry',
            entries: [ENTRY], settlementForEntries: () => ({
                executionTarget: { serverId: 'server-a', machineId: 'destination-machine' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } },
                directory: { kind: 'path', path: '/workspace' },
            }) }); });
        await flush();
        expect(starts).toBe(1);
        await act(async () => { await controller?.cancel(); });
        expect(notices).toHaveLength(1);
        expect(controller?.phase.kind).toBe('starting');
        finish();
        await flush();
        expect(controller?.phase).toMatchObject({ kind: 'settled', results: [{ status: 'settled' }] });
    });
    it('acquires source get facts before authoring a single PR whose list projection has no review revision', async () => {
        const reads: string[] = [];
        const selections: unknown[] = [];
        let opened = false;
        const instance = testkitConfiguredInstance();
        const operation = {
            point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol: {
                id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
            } },
            contributor: { pluginId: ENTRY.entryRef.source.pluginId, contributionId: ENTRY.entryRef.source.localId,
                occurrenceId: 'source-generation', sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' } },
            role: 'prepareReviewWorkspace', action: { pluginId: ENTRY.entryRef.source.pluginId, localId: 'prepare-review-workspace' },
        };
        await mount({
            executeAction: async (id) => {
                reads.push(id);
                if (id === 'projects.list') return { items: [{
                    projectKey: { id: 'project-a' }, serverId: 'server-a', machineId: 'machine-a', rootPath: '/workspace',
                    forge: REPOSITORY_A, worktrees: [], reachable: true,
                }], truncated: false };
                if (id === 'entries/reobserve-v1') return { kind: 'observed', entryRef: ENTRY.entryRef, observation: {
                    sourceInstanceId: ENTRY.sourceInstance.sourceInstanceId, observedAtMs: 4_000,
                    outcome: { kind: 'present', repository: REPOSITORY_A, locator: testkitLocator(), snapshot: testkitSnapshot({
                        reviewRevision: { baseSha: 'base', headSha: 'head', nativeRevision: 'rev' },
                    }), viewer: testkitViewer() },
                } };
                if (id === 'entries/read-detail-v1') return { kind: 'read', instance, linkedSessions: [] };
                throw new Error(`Unexpected effect: ${id}`);
            },
            selectActionInput: async (request) => {
                selections.push(request);
                return { kind: 'cancelled' };
            },
            openNewSession: async () => { opened = true; },
        }, {
            target: { pluginId: 'happier.triage', occurrenceId: 'triage-generation', sourceCustody: { kind: 'development', registeredRootId: 'triage-root' } },
            points: [{ pointId: operation.point.pointId, protocols: [{ protocol: operation.point.protocol, contributions: [{
                contributor: operation.contributor, protocol: operation.point.protocol,
                descriptor: { v: 1, purpose: 'triage-source', displayName: 'External forge', kinds: [{ id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request' }] },
                operations: [operation], surfaces: [],
            }] }] }],
        });
        await act(async () => { controller?.run({
            action: { ...action(null), workspaceMode: 'pull_request' },
            destination: 'attachAllToNewSession', entries: [ENTRY],
        }); });
        await flush();
        expect(reads).toContain('entries/reobserve-v1');
        expect(selections).toEqual([expect.objectContaining({ operation, draft: expect.objectContaining({
            observed: { baseSha: 'base', headSha: 'head', nativeRevision: 'rev', observedAtMs: 4_000 },
        }) })]);
        expect(controller?.phase).toEqual({ kind: 'idle' });
        expect(opened).toBe(false);
    });

    it('leaves bulk authoring idle when the host declines its New Session seed', async () => {
        await mount({
            executeAction: async (actionId) => {
                if (actionId === 'projects.list') return { items: [], truncated: false };
                throw new Error(`Unexpected effect after declined seed: ${actionId}`);
            },
            openNewSession: async () => {
                throw new PluginError({ code: 'denied', diagnostics: [{ code: 'plugin_action_current_intent_rejected', severity: 'error' }] });
            },
        });
        await act(async () => {
            controller?.run({ action: action(null), destination: 'attachAllToNewSession', entries: [ENTRY] });
        });
        await flush();
        expect(controller?.phase).toEqual({ kind: 'idle' });
    });

    for (const deferredAction of [
        'sessions.spawn.profiles.list',
        'projects.list',
    ] as const) {
        it(`stops after the in-flight ${deferredAction} read without aborting its subscriber`, async () => {
            const deferred = deferredHost(deferredAction);
            await mount(deferred.host);
            await act(async () => {
                controller?.run({
                    action: action(deferredAction === 'sessions.spawn.profiles.list' ? 'profile-1' : null),
                    destination: 'oneSessionPerEntry',
                    entries: [ENTRY],
                });
            });
            await flush();

            expect(deferred.readSignal()).toBeDefined();
            await act(async () => { await controller?.cancel(); });
            expect(deferred.readSignal()?.aborted).toBe(false);
            deferred.release();
            await flush();
            expect(controller?.phase).toEqual({ kind: 'idle' });
        });
    }

    it('does not let reset hide an in-flight read before it settles', async () => {
        const deferred = deferredHost('projects.list');
        await mount(deferred.host);
        await act(async () => {
            controller?.run({
                action: action(null),
                destination: 'oneSessionPerEntry',
                entries: [ENTRY],
            });
        });
        await flush();

        await act(async () => { await controller?.reset(); });
        expect(deferred.readSignal()?.aborted).toBe(false);
        expect(controller?.phase.kind).toBe('resolving');
        deferred.release();
        await flush();
        expect(controller?.phase).toEqual({ kind: 'idle' });
    });
});

describe('bulk placement ownership', () => {
    it.each(['lostReply', 'cancelledSelection', 'stopDuringSelection'] as const)('starts ordinary PR repairs through selected preparation and preserves per-unit recovery: %s', async (recovery) => {
        const starts: TriageStartEntrySessionInputV1[] = [];
        const selections: unknown[] = [];
        const carriers: unknown[] = [];
        let authorizationCalls = 0;
        const source = ENTRY.entryRef.source;
        const operation = {
            point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol: { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 } },
            contributor: { pluginId: source.pluginId, contributionId: source.localId, occurrenceId: 'source-generation', sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' } },
            role: 'prepareReviewWorkspace',
            action: { pluginId: source.pluginId, localId: 'prepare-review-workspace' },
        };
        const entries = (recovery === 'cancelledSelection' ? ['17', '18', '19'] : ['17', '18']).map((id) => {
            const entry = repositoryEntry(id, REPOSITORY_A);
            return { ...entry, reviewWorkspace: { operation, preparation: {
                instance: testkitConfiguredInstance(), entryRef: entry.entryRef,
                lastKnownLocator: testkitLocator(), observed: TESTKIT_OBSERVED_REVISION,
            } } };
        });
        const host = {
            version: () => ({ methods: ['selectActionInput'] }),
            selectActionInput: async (request: { operation?: typeof operation; draft?: unknown }) => {
                if (request.operation !== undefined) {
                    authorizationCalls += 1;
                    if (recovery === 'stopDuringSelection') await controller?.cancel();
                    if (recovery === 'cancelledSelection' && authorizationCalls === 2) return { kind: 'cancelled' };
                    const result = {
                        kind: 'submitted', action: operation.action, input: request.draft,
                        selection: { target: { pluginId: 'happier.triage', sourceCustody: { kind: 'development', registeredRootId: 'triage-root' } }, point: operation.point,
                            contributor: { pluginId: operation.contributor.pluginId, contributionId: operation.contributor.contributionId, sourceCustody: operation.contributor.sourceCustody } },
                        connectedAccount: { kind: 'selected', fieldPath: 'instance.binding.account', ref: testkitConfiguredInstance().binding.account },
                        presentation: { connectedAccountLabel: 'Example forge', machineDisplayName: 'Development machine' },
                    };
                    selections.push(result);
                    return result;
                }
                return { kind: 'serverStartDraft', draft: {
                    executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } },
                    directory: { kind: 'path', path: '/workspace' },
                } };
            },
            executeAction: async (actionId: string, input: TriageStartEntrySessionInputV1, options?: { selectedActionInput?: unknown }) => {
                if (actionId === 'projects.list') return { truncated: false, items: [{
                    projectKey: { id: 'project-a' }, serverId: 'server-a', machineId: 'machine-a', rootPath: '/workspace',
                    forge: REPOSITORY_A, reachable: true, worktrees: [],
                }] };
                if (actionId !== 'sessions/start-entry-v1') throw new Error('unexpected action');
                starts.push(input);
                carriers.push(options?.selectedActionInput);
                if (recovery === 'lostReply' && starts.length === 2) throw new Error('lost reply');
                return { v: 1, type: 'linked', sessionId: `session-${input.entryRef.entryId}`, disposition: starts.length === 1 ? 'created' : 'rejoined', delivery: 'accepted', finalOpen: 'suppressed' };
            },
        } as unknown as BoundaryHost;
        await mount(host);
        await act(async () => { controller?.run({ action: { ...repositoryAction(), workspaceMode: 'pull_request' }, destination: 'oneSessionPerEntry', entries }); });
        await flush();
        if (recovery === 'stopDuringSelection') {
            expect(starts).toEqual([]);
            expect(controller?.phase).toMatchObject({ kind: 'settled', results: [
                { status: 'notStarted' }, { status: 'notStarted' },
            ] });
            return;
        }
        if (recovery === 'cancelledSelection') {
            expect(starts).toHaveLength(1);
            expect(controller?.phase).toMatchObject({ kind: 'settled', results: [
                { status: 'settled' }, { status: 'settled', outcome: { start: { type: 'workspacePreparationFailed' } } }, { status: 'notStarted' },
            ] });
            expect(controller?.retryable).toBe(true);
            await act(async () => { controller?.retry(); });
            await flush();
            expect(starts.map((start) => start.entryRef.entryId)).toEqual(['17', '18', '19']);
            expect(carriers).toEqual(selections.map((result) => ({ operation, result })));
            return;
        }
        expect(starts).toHaveLength(2);
        expect(starts.map((start) => start.entryRef.entryId)).toEqual(['17', '18']);
        expect(starts.map((start) => start.destination)).toEqual(entries.map((entry) => expect.objectContaining({
            materialization: { kind: 'reviewWorkspace', request: expect.objectContaining({ entryRef: entry.entryRef, workspace: { serverId: 'server-a', machineId: 'machine-a', rootPath: '/workspace' } }) },
        })));
        expect(starts[0]?.destination).not.toEqual(starts[1]?.destination);
        expect(controller?.retryable).toBe(true);
        await act(async () => { controller?.retry(); });
        await flush();
        expect(starts).toHaveLength(3);
        expect(starts[2]?.destination).toEqual(starts[1]?.destination);
        expect(starts[2]?.delivery).toEqual(starts[1]?.delivery);
        expect(selections).toHaveLength(3);
        expect(carriers).toEqual(selections.map((result) => ({ operation, result })));
    });

    it('rejoins the original start after response loss and an early offline retry refusal', async () => {
        const starts: Array<Readonly<{ destination: { creationKey: string }; delivery: { idempotencyKey: string } }>> = [];
        const sessions = new Set<string>();
        const inputs = new Set<string>();
        let choices = 0;
        const host = {
            version: () => ({ methods: ['selectActionInput'] }),
            selectActionInput: async () => {
                choices += 1;
                return {
                    kind: 'serverStartDraft',
                    draft: {
                        executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } },
                        directory: { kind: 'path', path: '/workspace' },
                    },
                };
            },
            executeAction: async (actionId: string, input: typeof starts[number]) => {
                if (actionId === 'projects.list') return { items: [], truncated: false };
                if (actionId !== 'sessions/start-entry-v1') throw new Error('unexpected action');
                starts.push(input);
                if (starts.length === 2) return { v: 1, type: 'creationFailed' };
                sessions.add(input.destination.creationKey);
                inputs.add(input.delivery.idempotencyKey);
                if (starts.length === 1) throw new Error('reply lost after admission');
                return { v: 1, type: 'linked', sessionId: 'session-original', disposition: 'rejoined', delivery: 'alreadyAccepted', finalOpen: 'suppressed' };
            },
        } as unknown as BoundaryHost;
        await mount(host);
        await act(async () => { controller?.run({ action: action(null), destination: 'oneSessionPerEntry', entries: [ENTRY] }); });
        await flush();
        expect(controller?.retryable).toBe(true);
        await act(async () => { controller?.retry(); });
        await flush();
        expect(controller?.retryable).toBe(true);
        await act(async () => { controller?.retry(); });
        await flush();
        expect(starts).toHaveLength(3);
        expect(starts[1]).toEqual(starts[0]);
        expect(starts[2]).toEqual(starts[0]);
        expect(sessions.size).toBe(1);
        expect(inputs.size).toBe(1);
        expect(choices).toBe(1);
        expect(controller?.phase).toMatchObject({ kind: 'settled', results: [{ status: 'settled', outcome: { start: { sessionId: 'session-original' } } }] });
    });

    it('keeps promptless Ask on the authoring destination instead of sending attachments alone', async () => {
        let hostCalls = 0;
        const host = {
            executeAction: async () => {
                hostCalls += 1;
                throw new Error('triage:test:shouldNotCallHost');
            },
        } as unknown as BoundaryHost;
        await mount(host);
        await act(async () => {
            controller?.run({
                action: {
                    actionId: 'ask',
                    label: 'Ask',
                    enabled: true,
                    appliesTo: ['pullRequest'],
                    profileId: null,
                    workspaceMode: 'reference_only',
                    target: { kind: 'agent', promptInvocationId: null, delivery: 'compose' },
                },
                destination: 'oneSessionPerEntry',
                entries: [ENTRY],
            });
        });
        await flush();

        expect(hostCalls).toBe(0);
        expect(controller?.phase).toEqual({ kind: 'unavailable', reason: 'instructionMissing' });
    });

    it('settles each one-per-entry destination against that entry\'s own placement candidates', async () => {
        const draftSeeds: unknown[] = [];
        const startInputs: unknown[] = [];
        let selection = 0;
        const host = {
            version: () => ({ methods: ['selectActionInput'] }),
            selectActionInput: async (request: Readonly<{ draft?: unknown }>) => {
                draftSeeds.push(request.draft);
                selection += 1;
                return {
                    kind: 'serverStartDraft',
                    draft: {
                        executionTarget: { serverId: 'server-a', machineId: `machine-${selection}` },
                        agentTarget: {
                            kind: 'agent',
                            identity: { pluginId: 'happier.test.agent', localId: 'agent' },
                        },
                        directory: { kind: 'path', path: `/workspaces/repository-${selection}` },
                    },
                };
            },
            executeAction: async (actionId: string, input: unknown) => {
                if (actionId === 'projects.list') {
                    return {
                        truncated: false,
                        items: [
                            {
                                projectKey: { id: 'project-a' },
                                serverId: 'server-a',
                                machineId: 'machine-1',
                                rootPath: '/workspaces/repository-1',
                                forge: REPOSITORY_A,
                                reachable: true,
                                worktrees: [],
                            },
                            {
                                projectKey: { id: 'project-b' },
                                serverId: 'server-a',
                                machineId: 'machine-2',
                                rootPath: '/workspaces/repository-2',
                                forge: REPOSITORY_B,
                                reachable: true,
                                worktrees: [],
                            },
                        ],
                    };
                }
                if (actionId === 'sessions/start-entry-v1') {
                    startInputs.push(input);
                    return {
                        v: 1,
                        type: 'linked',
                        sessionId: `session-${startInputs.length}`,
                        disposition: 'created',
                        delivery: 'accepted',
                        finalOpen: 'suppressed',
                    };
                }
                throw new Error(`triage:test:unexpectedAction:${actionId}`);
            },
        } as unknown as BoundaryHost;
        await mount(host);
        await act(async () => {
            controller?.run({
                action: repositoryAction(),
                destination: 'oneSessionPerEntry',
                entries: [
                    repositoryEntry('17', REPOSITORY_A),
                    repositoryEntry('18', REPOSITORY_B),
                ],
            });
        });
        await flush();

        expect(draftSeeds).toEqual([
            expect.objectContaining({
                executionTarget: { serverId: 'server-a', machineId: 'machine-1' },
                directory: '/workspaces/repository-1',
            }),
            expect.objectContaining({
                executionTarget: { serverId: 'server-a', machineId: 'machine-2' },
                directory: '/workspaces/repository-2',
            }),
        ]);
        // The Agent chosen for the first entry is offered for the next; its place stays the next entry's own.
        expect(draftSeeds[0]).not.toHaveProperty('existingDraft');
        expect(draftSeeds[1]).toMatchObject({ existingDraft: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } } } });
        expect(startInputs).toHaveLength(2);
        expect(controller?.phase.kind).toBe('settled');
    });

    it('asks once for all entries that start in the same place, and names how many the answer is for', async () => {
        const labels: unknown[] = [];
        const starts: Array<Readonly<{ entryRef: { entryId: string }; destination: { creationKey: string; materialization: unknown } }>> = [];
        await mount({
            executeAction: async (id: string, input: typeof starts[number]) => {
                if (id === 'projects.list') return { items: [], truncated: false };
                starts.push(input);
                return { v: 1, type: 'linked', sessionId: `session-${starts.length}`, disposition: 'created', delivery: 'accepted', finalOpen: 'suppressed' };
            },
            selectActionInput: async (request: Readonly<{ draft?: Readonly<{ subjectLabel?: string }> }>) => {
                labels.push(request.draft?.subjectLabel);
                return { kind: 'serverStartDraft', draft: {
                    executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } },
                    directory: { kind: 'path', path: `/workspaces/answer-${labels.length}` },
                } };
            },
        } as unknown as BoundaryHost);
        const named = <T extends object>(entry: T, label: string) => ({ ...entry, presentation: { label } });
        const task = (entryId: string) => named({ ...ENTRY, key: `entry-${entryId}`, entryRef: { ...ENTRY.entryRef, entryId } }, `Task ${entryId}`);
        await act(async () => { controller?.run({ action: { ...action(null), appliesTo: ['pullRequest', 'issue'] }, destination: 'oneSessionPerEntry',
            entries: [task('1'), named(repositoryEntry('2', REPOSITORY_A), 'Task 2'), task('3'), task('4')] }); });
        await flush();

        expect(labels).toEqual(['Task 1 +2', 'Task 2']);
        expect(starts.map((start) => [start.entryRef.entryId, start.destination.materialization])).toEqual([
            ['1', { kind: 'referenceOnly', directory: '/workspaces/answer-1' }],
            ['2', { kind: 'referenceOnly', directory: '/workspaces/answer-2' }],
            ['3', { kind: 'referenceOnly', directory: '/workspaces/answer-1' }],
            ['4', { kind: 'referenceOnly', directory: '/workspaces/answer-1' }],
        ]);
        expect(new Set(starts.map((start) => start.destination.creationKey)).size).toBe(4);
    });

    it('offers the first Agent and model again without carrying a different repository or Review folder', async () => {
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } };
        const modelSelection = { v: 1, updatedAt: 12, ref: {
            agentTargetKey: 'agent:happier.test.agent/agent', providerConnectionId: null, modelId: 'chosen-model',
        } };
        const seedsFor = async (entries: Parameters<NonNullable<typeof controller>['run']>[0]['entries']) => {
            const seeds: unknown[] = [];
            await mount({
                executeAction: async (id: string) => id === 'projects.list' ? { items: [], truncated: false }
                    : { v: 1, type: 'linked', sessionId: 'session-a', disposition: 'created', delivery: 'accepted', finalOpen: 'suppressed' },
                selectActionInput: async (request: Readonly<{ draft?: unknown }>) => {
                    seeds.push(request.draft);
                    return { kind: 'serverStartDraft', draft: {
                        executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                        agentTarget,
                        modelSelection,
                        directory: { kind: 'path', path: '/workspaces/chosen' },
                        organizationPlacement: { folderId: 'chosen-folder', tagIds: [] },
                    } };
                },
            } as unknown as BoundaryHost);
            await act(async () => { controller?.run({ action: { ...action(null), appliesTo: ['pullRequest', 'issue'] },
                destination: 'oneSessionPerEntry', entries }); });
            await flush();
            await act(async () => { await fixture?.dispose(); });
            return seeds;
        };
        const task = (entryId: string) => ({ ...ENTRY, key: `entry-${entryId}`, entryRef: { ...ENTRY.entryRef, entryId } });
        const [, second] = await seedsFor([repositoryEntry('17', REPOSITORY_A), task('18')]);
        expect(second).toMatchObject({ existingDraft: { directory: { kind: 'path', path: '/workspaces/chosen' } } });
        // The Session folder belongs to the first choice's workspace, so each row places its own.
        expect(second).not.toHaveProperty('existingDraft.organizationPlacement');
        const [, other] = await seedsFor([repositoryEntry('17', REPOSITORY_A), repositoryEntry('18', REPOSITORY_B)]);
        expect(other).toMatchObject({ previousAgentChoice: { serverId: 'server-a', agentTarget, modelSelection } });
        expect(other).not.toHaveProperty('existingDraft');
        expect(other).not.toHaveProperty('directory');
        // A Review names no repository, but its code has a folder: where that isn't known, another Review's is no answer.
        const review = (reviewId: string) => ({ ...ENTRY, key: `review-${reviewId}`, workflowSubject: 'issue' as const,
            entryRef: { source: REVIEW_TRIAGE_SOURCE_V1, ...reviewTriageLocalRefV1(reviewId) } });
        const reviews = await seedsFor([review('first'), review('second')]);
        expect(reviews).toHaveLength(2);
        expect(reviews[1]).toMatchObject({ previousAgentChoice: { serverId: 'server-a', agentTarget, modelSelection } });
        expect(reviews[1]).not.toHaveProperty('existingDraft');
        expect(reviews[1]).not.toHaveProperty('directory');
    });

    it.each(['differentRepositories', 'mixedErrorAndRepository'] as const)('asks for an explicit shared project without inferring one from mismatched identities: %s', async (selection) => {
        let selected = false;
        let started = false;
        const host = {
            version: () => ({ methods: ['selectActionInput'] }),
            selectActionInput: async () => {
                selected = true;
                return { kind: 'serverStartDraft', draft: {
                    executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } },
                    directory: { kind: 'path', path: '/user-selected-project' },
                } };
            },
            executeAction: async (actionId: string) => {
                if (actionId === 'projects.list') return { items: [], truncated: false };
                if (actionId === 'sessions/start-entry-v1') {
                    started = true;
                    return { v: 1, type: 'opened', sessionId: 'shared-session', disposition: 'created', delivery: 'accepted' };
                }
                return null;
            },
        } as unknown as BoundaryHost;
        await mount(host);
        await act(async () => {
            controller?.run({
                action: { ...repositoryAction(), appliesTo: ['pullRequest', 'errorIssue'] },
                destination: 'oneSessionForAllEntries',
                entries: [
                    repositoryEntry('17', REPOSITORY_A),
                    selection === 'differentRepositories' ? repositoryEntry('18', REPOSITORY_B) : {
                        ...ENTRY, key: 'error-18', entryRef: { ...ENTRY.entryRef, entryId: 'error-18' }, workflowSubject: 'errorIssue',
                    },
                ],
            });
        });
        await flush();

        expect(selected).toBe(true);
        expect(started).toBe(true);
        expect(controller?.phase.kind).toBe('settled');
    });
});


describe('shared Session from a mounted bulk work command', () => {
    it.each(['partly held', 'all held', 'lost reply', 'review',
        'refused send', 'refused send with failed release', 'unknown send', 'unknown take once', 'unknown take twice'] as const)('settles %s at the qualified Task and Session boundaries', async (scenario) => {
        const { collections } = createTestkitCorpusCollections();
        const configured = testkitConfiguredInstance();
        const draft = testkitSourceInstanceDraft(configured);
        await administerConfiguredSourceInstance({ collections, source: configured.instance.source,
            declaredPurpose: draft.binding.purpose, request: { kind: 'create', draft }, nowMs: 1,
            mintSourceInstanceId: () => configured.instance.sourceInstanceId });
        const rows = new Map<string, AccountJsonKvRow>();
        const events: string[] = [];
        const port = {
            read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
            list: async () => [...rows.values()],
            mutate: async (changes: readonly { key: string; value: unknown; version: number }[]) => {
                const results = changes.map(({ key, value, version }) => {
                    expect(rows.get(key)?.version ?? -1).toBe(version);
                    rows.set(key, { key, value, version: version + 1 });
                    return { key, version: version + 1 };
                });
                return { success: true as const, results };
            },
        };
        const refusedSend = scenario === 'refused send' || scenario === 'refused send with failed release';
        const checksSend = refusedSend || scenario === 'unknown send';
        const unknownTakeReplies = scenario === 'unknown take twice' ? 2 : scenario === 'unknown take once' ? 1 : 0;
        let nextTask = 0;
        const writeTask = (input: unknown, claimant?: { sessionId: string }, actionId: 'tasks.internal.create' | 'tasks.internal.transition' = 'tasks.internal.create') => executeInternalTaskAction({
            actionId, input, scope: { serverId: 'server-a', accountId: 'requester' }, port,
            ...(claimant === undefined ? {} : { claimant }),
            requireCurrent() {}, createId: () => `task-${++nextTask}`,
        });
        const entries = ['17', '18', ...(checksSend || unknownTakeReplies > 0 ? ['19'] : []), ...(checksSend ? ['20'] : [])].map(entryId => ({ ...ENTRY, key: entryId,
            entryRef: testkitEntryRef({ kindId: scenario === 'review' ? 'pull-request' : 'issue', entryId }),
            sourceInstance: configured.instance,
            display: { ...ENTRY.display, locator: testkitLocator({ displayPath: `example/repository #${entryId}` }) },
            presentation: { label: `Ticket ${entryId}` },
            workflowSubject: scenario === 'review' ? 'pullRequest' as const : 'issue' as const,
        }));
        for (const entry of scenario === 'review' ? [] : entries.slice(0, scenario === 'all held' ? 2 : 1)) {
            expect(await writeTask({ fields: { title: entry.presentation.label, about: entry.entryRef },
                claim: { kind: 'take', takeKey: `other-${entry.key}`, attemptBinding: { sessionId: 'other-session' } },
            }, { sessionId: 'other-session' })).toMatchObject({ status: 'applied' });
        }
        if (checksSend) {
            expect(await writeTask({ fields: { title: 'Prior work', about: entries[3]!.entryRef },
                claim: { kind: 'take', takeKey: 'prior-press', attemptBinding: { sessionId: 'session-a' } },
            }, { sessionId: 'session-a' })).toMatchObject({ status: 'applied', todo: { id: 'task-2' } });
        }
        const attempts: Array<{ key: string; entryId: string }> = [];
        const giveBacks: unknown[] = [];
        const sends = new Map<string, unknown>();
        const creations = new Set<string>();
        const starts: TriageStartEntrySessionInputV1[] = [];
        const answers: unknown[] = [];
        const runStart = registeredTriageActionHandler('sessions/start-entry-v1');
        const host = {
            selectActionInput: async () => ({ kind: 'serverStartDraft', draft: {
                ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/workspace' },
            } }),
            executeAction: async (id: string, input: unknown): Promise<unknown> => {
                if (id === 'projects.list') return { items: [], truncated: false };
                if (id === 'session.open') { events.push('open'); return null; }
                try {
                    if (id !== 'sessions/start-entry-v1') throw new Error(`Unexpected surface action ${id}`);
                    // The paired surface and Action normally cross a JSON transport.
                    const checked = TriageStartEntrySessionInputV1Schema.parse(JSON.parse(JSON.stringify(input)));
                    starts.push(checked);
                    const raw = await runStart(normalizeStrictJsonValue(checked), invocation);
                    answers.push(raw);
                    const answer = TriageStartEntrySessionResultV1Schema.parse(raw);
                    if (scenario === 'lost reply' && starts.length === 1) throw new Error('Reply lost after the start settled');
                    return answer;
                } catch (cause) {
                    answers.push({
                        action: id, error: String(cause),
                        ...(cause instanceof Error && 'issues' in cause ? { issues: cause.issues, input } : {}),
                    });
                    throw cause;
                }
            },
        } satisfies BoundaryHost;
        const invocation = {
            signal: new AbortController().signal,
            services: {
                storage: { account: { collection: ({ id }: { id: string }) => id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID
                    ? collections.sourceInstances : id === CORPUS_SESSION_LINKS_COLLECTION_ID ? collections.sessionLinks : collections.userMarks } },
                targetedContributions: { observeForSelf: () => ({
                    readCurrent: async () => ({ contributions: testkitReadOnlySourceSnapshot().contributions.map(contribution =>
                        ({ ...contribution, descriptor: { ...contribution.descriptor, kinds: contribution.descriptor.kinds.map(kind => kind.id === 'issue' ? { ...kind, task: true } : kind) },
                            operations: { ...contribution.operations, get: 'get-issue' } })) }),
                    dispose() {},
                }) },
                actions: {
                    executeAdmittedTargetedOperation: async (_operation: unknown, { localRef }: { localRef: unknown }) =>
                        ({ kind: 'present', localRef, locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer() }),
                    execute: async (ref: unknown, input: Record<string, unknown>) => {
                        const id = testkitTriageActionId(ref);
                        if (id === 'session.spawn_new') {
                            const key = String(input.creationKey);
                            const disposition = creations.has(key) ? 'rejoined' : 'created';
                            creations.add(key);
                            return spawnSuccess({ disposition });
                        }
                        if (id === 'tasks.internal.create') {
                            const fields = input.fields as { about: { entryId: string } };
                            const claim = input.claim as { takeKey: string };
                            const entryId = fields.about.entryId;
                            attempts.push({ key: claim.takeKey, entryId });
                            const result = await writeTask(input);
                            events.push(result.status);
                            if (entryId === '18' && attempts.filter(attempt => attempt.entryId === '18').length <= unknownTakeReplies) {
                                throw new PluginError({ code: 'action_outcome_unknown', effectAttempted: true });
                            }
                            return result;
                        }
                        if (id === 'tasks.internal.transition') {
                            giveBacks.push(input);
                            if (scenario === 'refused send with failed release' && input.taskId === 'task-4') {
                                return { status: 'refused', reason: 'task_claim_lost' };
                            }
                            return await writeTask(input, undefined, 'tasks.internal.transition');
                        }
                        if (id === 'session.archive') { events.push('archive'); return { success: true, sessionId: 'session-a' }; }
                        if (id === 'session.message.send') {
                            const key = String(input.idempotencyKey);
                            if (sends.has(key)) return { status: 'alreadyAccepted', localId: 'input' };
                            events.push('send');
                            sends.set(key, input);
                            if (scenario === 'refused send with failed release') {
                                throw new PluginError({ code: 'session_access_forbidden', effectAttempted: false });
                            }
                            if (refusedSend) return { status: 'rejected', code: 'session_input_archived' };
                            if (scenario === 'unknown send') return { status: 'outcomeUnknown', localId: 'input', code: 'action_outcome_unknown' };
                            return { status: 'accepted', localId: 'input' };
                        }
                        throw new Error(`Unexpected Action ${id}`);
                    },
                },
            },
        } as unknown as PluginInvocationContext; // Only the external host ports are supplied here.
        const configuredAction = scenario === 'review'
            ? TRIAGE_DEFAULT_ACTIONS_V1.find(candidate => candidate.actionId === 'review')!
            : { ...TRIAGE_DEFAULT_ACTIONS_V1.find(candidate => candidate.actionId === 'fix')!,
                workspaceMode: 'reference_only' as const };
        await mount(host, undefined, [configuredAction], scenario === 'partly held' ? 'de' : undefined);
        await act(async () => { controller?.run({ action: configuredAction, destination: 'oneSessionForAllEntries', entries }); });
        await flush();
        if (scenario === 'review') {
            expect(controller?.phase).toMatchObject({ kind: 'unavailable', reason: 'reviewStartUnsupported' });
            expect(events).toEqual([]);
            expect(rows.size).toBe(0);
            return;
        }
        if (checksSend) {
            expect(sends.size, JSON.stringify(answers)).toBe(1);
            expect(events).not.toContain('open');
            expect(rows.get('todo.task-1')?.value).toMatchObject({ attemptBinding: { sessionId: 'other-session' } });
            expect(rows.get('todo.task-2')?.value).toMatchObject({ attemptBinding: { sessionId: 'session-a' } });
            if (refusedSend) {
                expect(giveBacks).toEqual(['task-3', 'task-4'].map(taskId => expect.objectContaining({ taskId,
                    claim: expect.objectContaining({ kind: 'release', attemptBinding: { sessionId: 'session-a' } }),
                })));
                expect(rows.get('todo.task-3')?.value).not.toHaveProperty('attemptBinding');
                if (scenario === 'refused send with failed release') {
                    expect(rows.get('todo.task-4')?.value).toMatchObject({ attemptBinding: { sessionId: 'session-a' } });
                    expect(controller?.phase).toMatchObject({ kind: 'settled', results: [{ outcome: {
                        start: { delivery: 'rejected', deliveryFailure: { diagnostic: { codes: ['session_access_forbidden'] } } },
                        entries: [expect.anything(), expect.anything(), expect.objectContaining({ entryRef: entries[2]!.entryRef,
                            taskReleaseFailure: { codes: ['task_claim_lost'] } }), expect.anything()],
                    } }] });
                } else {
                    expect(rows.get('todo.task-4')?.value).not.toHaveProperty('attemptBinding');
                    expect(controller?.phase).toMatchObject({ kind: 'settled', results: [{ outcome: {
                        start: { deliveryResult: { status: 'rejected', code: 'session_input_archived' } },
                    } }] });
                }
            } else {
                expect(giveBacks).toEqual([]);
                for (const id of ['task-3', 'task-4']) {
                    expect(rows.get(`todo.${id}`)?.value).toMatchObject({ attemptBinding: { sessionId: 'session-a' } });
                }
            }
            return;
        }
        if (unknownTakeReplies > 0) {
            if (unknownTakeReplies === 2) {
                expect(sends.size, JSON.stringify(answers)).toBe(0);
                expect(events).not.toContain('open');
                expect(controller?.retryable).toBe(true);
                expect(controller?.phase).toMatchObject({ kind: 'settled', results: [{ outcome: { start: {
                    type: 'linkPending', outsideTakeRefusals: [
                        { entryRef: entries[0]!.entryRef, refusal: { status: 'task_claimed' } },
                        { entryRef: entries[1]!.entryRef, refusal: { status: 'uncertain' } },
                    ],
                } } }] });
                await act(async () => { controller?.retry(); });
                await flush();
                expect(attempts.filter(attempt => attempt.entryId === '17')).toHaveLength(1);
                expect(starts[1]?.resume).toMatchObject({ phase: 'linkPending', sessionId: 'session-a' });
            }
            const uncertain = attempts.filter(attempt => attempt.entryId === '18');
            expect(uncertain).toHaveLength(unknownTakeReplies + 1);
            expect(new Set(uncertain.map(attempt => attempt.key)).size).toBe(1);
            expect(creations.size).toBe(1);
            expect(nextTask).toBe(3);
            expect(sends.size, JSON.stringify(answers)).toBe(1);
            const [sent] = sends.values();
            // Each issue is followed by the Task taken for it, so the Agent can return the right one.
            expect(sent).toMatchObject({ sessionId: 'session-a', attachments: [{ value: { value: { entryRef: { entryId: '18' } } } }, { value: { value: { entryRef: { entryId: 'task-2' } } } }, { value: { value: { entryRef: { entryId: '19' } } } }, { value: { value: { entryRef: { entryId: 'task-3' } } } }] });
            expect(JSON.stringify(sent)).toContain('"entryId":"18"');
            expect(JSON.stringify(sent)).toContain('"entryId":"19"');
            expect(JSON.stringify(sent)).not.toContain('"entryId":"17"');
            return;
        }
        if (scenario === 'lost reply') {
            expect(controller?.retryable).toBe(true);
            await act(async () => { controller?.retry(); });
            await flush();
            expect(starts, JSON.stringify(answers)).toHaveLength(2);
            expect(starts[1]?.destination).toEqual(starts[0]?.destination);
            expect(starts[1]?.delivery).toEqual(starts[0]?.delivery);
            expect(creations.size).toBe(1);
            expect(nextTask, JSON.stringify(answers)).toBe(2);
        }
        if (scenario === 'all held') {
            expect(events, JSON.stringify(answers)).toEqual(['task_claimed', 'task_claimed', 'archive']);
            expect(sends.size).toBe(0);
            expect(controller?.retryable).toBe(false);
        } else {
            expect(events.slice(0, 3), JSON.stringify(answers)).toEqual(['task_claimed', 'applied', 'send']);
            // The page stays where the left-out issue is named.
            expect(events).not.toContain('open');
            expect(sends.size).toBe(1);
            const [sent] = sends.values();
            if (scenario === 'partly held') {
                expect(sent).toMatchObject({
                    message: 'Behebe das.',
                    attachments: [expect.anything(), { value: { presentation: { description: 'Happier-Aufgaben' } } }],
                });
            }
            // Each issue is followed by the Task taken for it, so the Agent can return the right one.
            expect(sent).toMatchObject({ sessionId: 'session-a', attachments: [{ value: { value: { entryRef: { entryId: '18' } } } }, { value: { value: { entryRef: { entryId: 'task-2' } } } }] });
            expect(JSON.stringify(sent)).toContain('"entryId":"18"');
            expect(JSON.stringify(sent)).not.toContain('"entryId":"17"');
        }
        expect(controller?.phase).toMatchObject({ kind: 'settled', results: [{
            status: 'settled', outcome: { entries: [expect.objectContaining({
                entryRef: entries[0]!.entryRef, takeRefusal: { status: 'task_claimed',
                    task: { ownerAccountId: 'requester', taskId: 'task-1' }, holder: { sessionId: 'other-session' } },
                attachment: 'refused', link: 'notAttempted',
            }), expect.objectContaining({ entryRef: entries[1]!.entryRef,
                attachment: scenario === 'all held' ? 'refused' : 'carried',
            })], start: {
                outsideTakeRefusals: [{ entryRef: entries[0]!.entryRef, refusal: { status: 'task_claimed' } },
                    ...(scenario === 'all held' ? [{ entryRef: entries[1]!.entryRef, refusal: { status: 'task_claimed' } }] : [])],
            } },
        }] });
    });
});
