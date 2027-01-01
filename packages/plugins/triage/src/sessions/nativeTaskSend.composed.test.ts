import { expect, it } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext, PluginClientActionUi } from '@happier-dev/plugin-sdk/actions';
import { PLUGIN_ACTION_INPUT_SCHEMAS, projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { PluginUiSelectActionInputRequestV1Schema } from '@happier-dev/protocol/plugins/ui';
import {
    INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, TRIAGE_DEFAULT_FIX_ACTION_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
} from '@happier-dev/triage-protocol/v1';
import { createTriageRunConfiguredActionHandler } from '../actions/configuredActionRun.js';
import { TriageRunConfiguredActionInputV1Schema } from '../actions/configuredActionRunProtocol.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SOURCE_INSTANCES_COLLECTION_ID } from '../corpus/collections/ids.js';
import { testkitLocator, testkitSnapshot, testkitViewer } from '../corpus/testkit/observations.test-support.js';
import type { TriageActionV1 } from '../settings/actions.js';
import { createTriageEntrySessionStartController, type TriageStartHostV1 } from './entrySessionStartController.js';
import { testkitConfiguredInstance, testkitTriageActionId } from './testkit/entrySessionTestkit.test-support.js';

it('prepares a fresh outside Fix send to the same Session after the previous send settles', async () => {
    const entryRef = { source: { pluginId: 'example.tracker', localId: 'issues' },
        kindId: 'issue', collisionScope: 'project', entryId: 'ISSUE-15' };
    const session = { serverId: 'server-a', sessionId: 'chosen-session' };
    const action = { actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1, label: 'Fix', enabled: true, appliesTo: ['issue'],
        profileId: null, workspaceMode: 'repository',
        target: { kind: 'agent', promptInvocationId: null, seededFallbackInstruction: 'Repair this issue.', delivery: 'compose' },
    } as const satisfies TriageActionV1;
    const owner = createTriageEntrySessionStartController({
        selectActionInput: async () => { throw new Error('Already selected the Session'); },
        executeAction: async () => { throw new Error('No profiles or prompts are configured'); },
        version: () => ({ methods: [] }),
    });
    try {
        const request = { action, entryRef, workflowSubject: 'issue' as const,
            sourceInstance: { ...testkitConfiguredInstance().instance, source: entryRef.source },
            display: { locator: testkitLocator(), scopeLabel: 'Tracker' }, presentation: { label: 'An outside issue' } };
        const prepare = async () => TriageRunConfiguredActionInputV1Schema.parse(
            (await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal }, session))?.input,
        );
        const first = await prepare();
        expect(first.taskTake).toMatchObject({
            take: { kind: 'outside', title: 'An outside issue' },
            delivery: { kind: 'send', attachments: [{ entryRef }] },
        });
        owner.getSnapshot().settleAction({ status: 'outcomeUnknown', code: 'outcome_unknown', message: 'Send outcome unknown' });
        expect((await prepare()).taskTake).toEqual(first.taskTake);
        owner.getSnapshot().settleAction({ status: 'success', result: { v: 1, handoff: {
            kind: 'sendResult', session, result: { status: 'accepted', localId: 'sent-once' },
        } } });
        expect((await prepare()).taskTake?.delivery.idempotencyKey).not.toEqual(first.taskTake?.delivery.idempotencyKey);
    } finally { owner.dispose(); }
});

it.each([undefined, false, true])('takes native and outside Tasks only when a custom repository Action opts in (%s)', async (takesTask) => {
    const session = { serverId: 'server-a', sessionId: 'chosen-session' };
    const action = { actionId: 'repair-context', label: 'Repair this', enabled: true, appliesTo: ['issue'], takesTask,
        profileId: null, workspaceMode: 'repository',
        target: { kind: 'agent', promptInvocationId: null, seededFallbackInstruction: 'Repair this.', delivery: 'compose' },
    } as const satisfies TriageActionV1;
    const task = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-a', 'account-a') };
    const issue = { source: { pluginId: 'happier.github', localId: 'github-issues' },
        kindId: 'issue', collisionScope: 'project', entryId: 'ISSUE-15' };
    const error = { ...issue, kindId: 'error', entryId: 'ERROR-15' };
    for (const entryRef of [task, issue, error]) {
        const owner = createTriageEntrySessionStartController({
            selectActionInput: async () => { throw new Error('Already selected the Session'); },
            executeAction: async () => { throw new Error('No profiles or prompts are configured'); },
            version: () => ({ methods: [] }),
        });
        try {
            const prepared = await owner.getSnapshot().prepareAction({ action, entryRef, workflowSubject: entryRef === error ? 'errorIssue' : 'issue', taskVersion: 4,
                sourceInstance: { ...testkitConfiguredInstance().instance, source: entryRef.source },
                display: { locator: testkitLocator(), scopeLabel: 'Tracker' }, presentation: { label: 'Work item' } },
            { signal: new AbortController().signal }, session);
            expect(prepared).not.toBeNull();
            const { taskTake } = TriageRunConfiguredActionInputV1Schema.parse(prepared?.input);
            if (takesTask !== true || entryRef === error) expect(taskTake).toBeUndefined();
            else expect(taskTake).toMatchObject({ take: entryRef === task ? { expectedVersion: 4 } : { kind: 'outside' } });
        } finally { owner.dispose(); }
    }
});

it.each(['unbound', 'draft', 'matching', 'mismatch', 'workspaceMissing', 'workspaceMissingDraft', 'canSteer', 'canView', 'project', 'shared', 'outside', 'unknown', 'noInstruction'] as const)(
    'applies native Send workspace eligibility and preserves the handoff (%s)', async (scenario) => {
    const accountScope = { accountId: 'account-a', serverId: 'server-a' };
    const entryRef = scenario === 'outside'
        ? { source: { pluginId: 'example.tracker', localId: 'issues' }, kindId: 'issue', collisionScope: 'project', entryId: 'ISSUE-15' }
        : { source: INTERNAL_TASK_SOURCE_V1,
            ...internalTaskLocalRefV1('db4dac1b-d60f-42f0-980f-54a1a19d6627', scenario === 'shared' ? 'account-b' : accountScope.accountId) };
    const startWorkspaceRefId = scenario === 'project' ? 'project-a' : undefined;
    const detailData = scenario === 'outside' || scenario === 'unknown' ? undefined : {
        state: 'ready',
        ...(startWorkspaceRefId === undefined ? {} : { startWorkspaceRefId }),
        ...(scenario === 'shared' ? { access: 'edit' } : {}),
    };
    const plainWorkspaceMissing = scenario === 'workspaceMissing' || scenario === 'workspaceMissingDraft'
        || scenario === 'canSteer' || scenario === 'canView';
    const compose = scenario === 'draft' || scenario === 'workspaceMissingDraft';
    const workspaceMissing = plainWorkspaceMissing || scenario === 'project' || scenario === 'shared'
        || scenario === 'outside' || scenario === 'unknown';
    const workspaceRefused = workspaceMissing && !plainWorkspaceMissing;
    const instance = { ...testkitConfiguredInstance(), instance: {
        source: entryRef.source, sourceInstanceId: '469228ab-360b-45c2-8b89-9b7ce0505797',
    } };
    const selected = { entryRef, sourceInstanceId: instance.instance.sourceInstanceId };
    const session = { serverId: 'server-a', sessionId: 'session-a' };
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'happier-dev/triage-qa-sandbox' } as const;
    const acceptedWorkspace = { checkout: { serverId: session.serverId, workspaceId: 'workspace-a', machineId: 'machine-a', rootPath: '/workspaces/qa' }, repository };
    const action = { actionId: 'repair-context', label: 'Send task context', enabled: true, appliesTo: ['issue'], takesTask: true,
        profileId: null, workspaceMode: 'repository',
        target: { kind: 'agent', promptInvocationId: null, seededFallbackInstruction: 'Repair this issue.', delivery: 'compose' },
    } as const satisfies TriageActionV1;
    const request = { action, entryRef, sourceInstance: instance.instance,
        display: { locator: testkitLocator(), scopeLabel: 'Personal tasks' }, presentation: { label: 'Task context' },
        workflowSubject: 'issue' as const, taskVersion: 4,
        ...(detailData === undefined || scenario === 'shared' ? {} : { ownedTaskProject: { startWorkspaceRefId } }),
    };
    const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
    const handler = createTriageRunConfiguredActionHandler();

    // Only host RPC transports are substituted. Native operand construction,
    // registered handler, workspace admission, orchestration and delivery are real.
        const sent: JsonValue[] = [];
        const claims: JsonValue[] = [];
        const drafts: unknown[] = [];
        const host = {
            version: () => ({ methods: [] }),
            context: async () => ({ accountScope, targetedContributions: {
                target: { pluginId: 'happier.triage', immutableGenerationId: 'triage-1' },
                points: [{ pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocols: [{ protocol, contributions: [{
                    contributor: { pluginId: entryRef.source.pluginId, contributionId: entryRef.source.localId, immutableGenerationId: 'source-1' },
                    protocol, descriptor: { v: 1, purpose: 'triage-source', displayName: 'Happier tasks',
                        kinds: [{ id: entryRef.kindId, displayName: 'Task', workflowSubject: 'issue' }] }, operations: [], surfaces: [],
                }] }] }],
            } }),
            readSession: async () => ({ ...session,
                ...(workspaceMissing ? {} : { acceptedWorkspace }) }),
            ...(compose ? {
                readComposer: async () => ({ status: 'ready', snapshot: {
                    revision: 1, ref: { kind: 'session', sessionId: session.sessionId }, text: 'My draft',
                    selection: { start: 0, end: 0 }, references: [], attachments: [], layout: 'wrap',
                    capabilities: { text: true, references: true, attachments: true, submit: true },
                    state: { focused: true, editable: true, submittable: true, submitting: false, running: false },
                } }),
                applyComposer: async (_ref: unknown, transaction: unknown) => {
                    drafts.push(transaction);
                    return { status: 'applied' };
                },
            } : {}),
            selectActionInput: async (payload: unknown) => {
                const parsed = PluginUiSelectActionInputRequestV1Schema.parse(payload);
                expect.soft('sessionCandidateQuery' in parsed ? parsed.sessionCandidateQuery : undefined).toEqual(
                    plainWorkspaceMissing || scenario === 'unbound' || scenario === 'draft'
                        ? { workspace: 'any' }
                        : { workspace: 'accepted', ...(scenario === 'matching' ? { repository } : {}) },
                );
                // Return the address even for excluded rows to exercise admission's refusal as well.
                return { kind: 'sessionAddress', session };
            },
            executeAction: async (ref: unknown, input: JsonValue) => {
                const id = testkitTriageActionId(ref);
                if (id === 'actions/read-v1') {
                    const { seededFallbackInstruction: _instruction, ...instructionless } = action.target;
                    return { v: 1, availability: 'parsed', revision: '1', actions: [scenario === 'noInstruction'
                        ? { ...action, target: instructionless } : action] };
                }
                if (id === 'entries/reobserve-v1') return { kind: 'observed', entryRef, ...(detailData === undefined ? {} : { detailData }), observation: {
                    sourceInstanceId: selected.sourceInstanceId, observedAtMs: 1,
                    outcome: { kind: 'present', locator: testkitLocator(), snapshot: { ...testkitSnapshot({ title: 'Send this Task' }), version: 4 }, viewer: testkitViewer(),
                        ...(scenario === 'matching' ? { repository } : scenario === 'mismatch'
                            ? { repository: { ...repository, repository: 'another/repository' } } : {}) },
                } };
                if (id === 'entries/read-detail-v1') return { kind: 'read', instance, linkedSessions: [] };
                if (id === 'sessions/link-entry-v1') return { v: 1, status: 'linked' };
                if (id === 'session.status.get') {
                    const level = scenario === 'canSteer' ? 'edit' : scenario === 'canView' ? 'view' : 'owner';
                    const capabilities = projectSessionAccessCapabilitiesV1({
                        owner: level === 'owner', grants: level === 'owner' ? [] : [{ accessLevel: level, canApprovePermissions: false }],
                    });
                    return { ok: true, session: {
                        id: session.sessionId, createdAt: 1, updatedAt: 1, active: true, activeAt: 1, encryption: null,
                        effectiveAccess: { v: 1, level, capabilities,
                            sources: level === 'owner' ? [{ kind: 'owner' }] : [{ kind: 'direct', shareId: 'owner-share' }] },
                    } };
                }
                if (id === 'session.message.send') {
                    PLUGIN_ACTION_INPUT_SCHEMAS['session.message.send'].parse(input);
                    sent.push(input);
                    return { status: 'accepted', localId: 'native-task-input' };
                }
                throw new Error(`Unexpected host RPC ${id}`);
            },
        };
        const { collections } = createTestkitCorpusCollections();
        const context = { ui: host, accountScope, signal: new AbortController().signal,
            sessionTargetsV1: { targets: [session] },
            services: {
                storage: { account: { collection: ({ id }: { id: string }) => id === CORPUS_SESSION_LINKS_COLLECTION_ID
                    ? collections.sessionLinks : id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID ? collections.sourceInstances : collections.userMarks } },
                actions: { execute: async (id: string, input: JsonValue) => {
                    if (id !== 'tasks.internal.transition') return host.executeAction(id, input);
                    claims.push(input);
                    expect(input).toMatchObject({ taskId: entryRef.entryId, expectedVersion: 4,
                        claim: { kind: 'take', attemptBinding: { sessionId: session.sessionId } } });
                    return { status: 'applied', scope: { serverId: session.serverId, accountId: 'account-a' },
                        todo: { id: entryRef.entryId, title: 'Send this Task', createdAt: 1, done: false,
                            version: 5, state: 'started', attemptBinding: { sessionId: session.sessionId } } };
                } },
            },
        } as unknown as PluginAccountActionContext & { ui: PluginClientActionUi };
        const owner = createTriageEntrySessionStartController(host as unknown as TriageStartHostV1);
        try {
            const find = scenario !== 'mismatch' && scenario !== 'noInstruction';
            const prepared = await owner.getSnapshot().prepareAction(find ? {
                ...request, destinationChoice: 'existingSession',
                ...(compose ? { launchMode: 'review' } : {}),
                ...(scenario === 'matching' ? { repository } : {}),
            } : request, { signal: context.signal }, find ? undefined : session);
            expect(prepared).not.toBeNull();
            const result = await handler(TriageRunConfiguredActionInputV1Schema.parse(prepared?.input), context);
            if (compose) {
                expect(result).toMatchObject({ handoff: { kind: 'composed', destination: { kind: 'existing', session } },
                    result: { taskClaim: { version: 5, attempt: { sessionId: session.sessionId } }, delivery: 'notRequested' } });
                expect(sent).toEqual([]);
                expect(drafts).toMatchObject([{ expectedRevision: 1, operations: [
                    { kind: 'text.insert', position: { offset: 'My draft'.length }, text: '\n\nRepair this issue.' },
                    { kind: 'attachment.add', attachmentLocalId: 'entry' },
                ] }]);
            } else if (scenario === 'noInstruction') {
                expect(result).toMatchObject({ handoff: { kind: 'unavailable', reason: 'configuredActionUnavailable' } });
                expect(sent).toEqual([]);
            } else if (scenario === 'canView') {
                expect(result.handoff).toEqual({ kind: 'unavailable', reason: 'sessionUnavailable' });
                expect(claims).toEqual([]);
                expect(sent).toEqual([]);
            } else if (scenario === 'mismatch' || workspaceRefused) {
                expect(result, `${scenario}`).toMatchObject({ handoff: scenario === 'mismatch'
                    ? { kind: 'unavailable', reason: 'repositoryMismatch' }
                    : { kind: 'unavailable', reason: 'targetUnavailable', detail: { reason: 'existing_session_workspace_missing' } } });
                expect(sent).toEqual([]);
            } else {
                expect(result, `${scenario}: ${JSON.stringify(result ?? owner.getSnapshot().phase)}`).toMatchObject({ handoff: { kind: 'sendResult', session,
                    result: { status: 'accepted' } } });
                expect(claims).toHaveLength(1);
                expect(sent).toHaveLength(1);
                expect(sent[0]).toMatchObject({ sessionId: session.sessionId, message: 'Repair this issue.' });
                expect(JSON.stringify(sent[0])).toContain(entryRef.entryId);
            }
            if (workspaceRefused || scenario === 'mismatch') expect(claims).toEqual([]);
        } finally { owner.dispose(); }
    },
);
