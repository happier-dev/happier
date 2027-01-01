import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance as waitForRequests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { PROJECT_ACTION_INPUT_SCHEMAS_V1 } from '@happier-dev/protocol/actions/projectActionFamily';
import { ManagedMachineActionInputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ActionOperationActionInputSchemasV1 } from '@happier-dev/protocol/actions/specs/actionOperations';
import { createActionExecutorBoundaryFixture, createUiActionExecutorBoundary } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createManagedMachineSelectionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { getServerProfileById, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { ManagedMachineV1, ManagedMachinePublicFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { projectSharedSetupDigestV1 } from '@happier-dev/protocol/projects/projectSetupV1';
import { ProjectDefinitionInspectOutputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';


import { createDeferred } from '@/dev/testkit';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createDelegatedManagedPresetFixture, createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';

const rpc = vi.hoisted(() => ({ machine: vi.fn() }));
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// Authenticated remote daemon RPC is a genuine system boundary.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc.machine }));
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
// Cold loading of the real Sync graph belongs to collection, not the behavior test's budget.
await loadSyncSingletonForTests();

function waitForHomeGovernance(assertion: () => void) {
    return waitForRequests(async () => { await flushHookEffects(); assertion(); });
}

function operation(serverId: string): ActionOperationProjection {
    return { serverId, observation: 'available', isUnavailableProjection: false,
        snapshot: { version: 1, operationId: 'operation-1', revision: 1, actionId: 'projects.prepare',
            state: 'running', scope: { accountId: 'alice', machineId: 'machine-1' },
            title: 'Setup', createdAt: 1, startedAt: 2, cancellation: 'supported' } };
}

describe('Project Scripts Setup controls', () => {
    beforeEach(async () => { await harness.reset(); actionOperationStore.reset(); rpc.machine.mockReset(); });
    afterEach(() => standardCleanup());

    it('settles an already admitted shared requester Setup without a custodian push', async () => {
        const { useProjectScriptsController } = await import('./useProjectScriptsController');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { useActiveActionOperations } = await import('@/sync/domains/actionOperations/useActionOperations');
        const home = await harness.addHome({ name: 'Member Setup', serverUrl: 'https://member-setup.test', accountId: 'member' });
        const serverId = resolveServerProfileScopeIdForIdentifier(home);
        const workspace = { serverId, workspaceId: 'checkout', machineId: 'guest', rootPath: '/srv/member/checkout' };
        // The live shared-member projects.prepare receipt: accepted projectCommand for its Source checkout.
        const accepted = { ...operation(serverId).snapshot, operationId: 'member-setup', state: 'accepted' as const,
            scope: { accountId: 'member', machineId: 'guest' },
            domainRef: { kind: 'projectCommand' as const, purpose: 'setup' as const, serverId, machineId: 'guest',
                workspaceRefId: workspace.workspaceId, cwd: workspace.rootPath, sourceWorkspace: workspace } };
        const terminal = createDeferred<unknown>();
        rpc.machine.mockReturnValue(terminal.promise);
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [accepted] });
        const homes = [serverId];
        const hook = await renderHook(() => ({
            controller: useProjectScriptsController(workspace, () => {},
                useServerCredentialAccountScopeBindings(homes).get(serverId) ?? null),
            active: useActiveActionOperations(),
        }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().controller.ready).toBe(true));
            expect(hook.getCurrent().controller.setupOperation?.snapshot.state, JSON.stringify(hook.getCurrent().controller.failure)).toBe('accepted');
            expect(hook.getCurrent().active.map(operation => operation.snapshot.operationId)).toContain(accepted.operationId);
            await waitForHomeGovernance(() => expect(rpc.machine).toHaveBeenCalledTimes(1));
            expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId, accountId: 'member', machineId: 'guest',
                method: 'actionOperation.get.v2', payload: { operationId: accepted.operationId, waitForTerminal: true } }));
            await act(async () => { terminal.resolve({ kind: 'found', operation: { ...accepted, revision: 12,
                state: 'succeeded', settledAt: 3, result: { success: true } } }); });
            await waitForHomeGovernance(() => expect(hook.getCurrent().controller.setupOperation).toMatchObject({
                snapshotComplete: true, snapshot: { revision: 12, state: 'succeeded' },
            }));
            expect(hook.getCurrent().active).toEqual([]);
            expect(rpc.machine).toHaveBeenCalledTimes(1);
        } finally { await hook.unmount(); }
    });

    it.each(['named', 'native'] as const)('settles a shared requester %s Script through its custody Machine without a push', async kind => {
        const { useProjectScriptsController } = await import('./useProjectScriptsController');
        const { useProjectScriptRun } = await import('./projectScriptRuns');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const home = await harness.addHome({ name: 'Member Scripts', serverUrl: 'https://member-scripts.test', accountId: 'member' });
        const serverId = resolveServerProfileScopeIdForIdentifier(home);
        const workspace = { serverId, workspaceId: 'checkout', machineId: 'source', rootPath: '/srv/member/checkout' };
        const source = { kind: 'native' as const, tool: 'package_script' as const, file: 'package.json', target: 'build' };
        const selection = kind === 'named' ? { kind: 'named' as const, name: 'build' } : { kind: 'native' as const, source };
        const accepted = { ...operation(serverId).snapshot, operationId: 'member-script', actionId: 'projects.script.run', state: 'accepted' as const,
            scope: { accountId: 'member', machineId: 'custody' },
            domainRef: { kind: 'projectCommand' as const, purpose: 'script' as const, serverId, machineId: 'worker',
                workspaceRefId: 'execution', cwd: '/execution', sourceWorkspace: workspace,
                script: { ...(kind === 'named' ? { name: 'build' } : {}), source } } };
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [accepted] });
        const terminal = createDeferred<unknown>();
        rpc.machine.mockReturnValue(terminal.promise);
        const homes = [serverId];
        const hook = await renderHook(() => {
            const controller = useProjectScriptsController(workspace, () => {},
                useServerCredentialAccountScopeBindings(homes).get(serverId) ?? null);
            return useProjectScriptRun(workspace, selection, controller.accountId, controller.operationLifetime);
        });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent()?.snapshot.state).toBe('accepted'));
            await waitForHomeGovernance(() => expect(rpc.machine).toHaveBeenCalledTimes(1));
            expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId, accountId: 'member', machineId: 'custody',
                payload: { operationId: accepted.operationId, waitForTerminal: true } }));
            await act(async () => { terminal.resolve({ kind: 'found', operation: { ...accepted, revision: 12,
                state: 'succeeded', settledAt: 3 } }); });
            await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({
                snapshotComplete: true, snapshot: { revision: 12, state: 'succeeded' },
            }));
            expect(rpc.machine).toHaveBeenCalledTimes(1);
        } finally { await hook.unmount(); }
    });

    it.each(['thisTime', 'untilChanged'] as const)('accepts and consents to a shared update with one %s decision', async decision => {
        const { useProjectScriptsController } = await import('./useProjectScriptsController');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const home = await harness.addHome({ name: 'Shared update', serverUrl: 'https://shared-update.test', accountId: 'alice' });
        const serverId = resolveServerProfileScopeIdForIdentifier(home);
        const workspace = { serverId, workspaceId: 'checkout', machineId: 'machine-1', rootPath: '/repo' };
        const projectRef = { serverId, projectKey: 'project' };
        const selection = { sourceId: 'shared', contentRevision: { headerVersion: 1, bodyVersion: 2 }, digest: projectSharedSetupDigestV1({ version: 1 }) };
        const review = { kind: 'changed' as const, selection,
            before: { effectiveManifest: null, origins: [] }, after: { effectiveManifest: null, origins: [] },
            setupReadiness: { kind: 'needsReview' as const, code: 'project_setup_consent_required' as const },
            setupReview: { reviewedEffectDigest: 'effect', reviewedEffect: { commands: ['updated'] } } };
        const initial = { ...operation(serverId).snapshot, state: 'accepted' as const,
            domainRef: { kind: 'projectCommand' as const, purpose: 'setup' as const, serverId,
                machineId: workspace.machineId, workspaceRefId: workspace.workspaceId, cwd: workspace.rootPath, sourceWorkspace: workspace } };
        const held = { ...initial, revision: 10, state: 'running' as const,
            setupReview: { kind: 'pendingApproval' as const, code: 'project_setup_consent_required' as const, ...review.setupReview } };
        const requests: Array<{ id: string; input: unknown }> = [];
        const execute = createFrontDoorActionExecute(createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
            // The native confirmation presenter is the real UI boundary; approval policy stays active.
            presentUserActionConfirmation: async () => true,
            // Passive native inspection and retained-operation refresh are daemon RPC boundaries.
            projectDefinitionAction: async () => ProjectDefinitionInspectOutputSchema.parse({
                definition: { basis: { kind: 'absent' }, document: null },
                detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
                importCandidates: [],
                setupReadiness: review.setupReadiness, setupReview: review.setupReview,
            }),
            actionOperationAction: async () => ({ kind: 'found', operation: held }),
            // Protected Account writes and native preparation are the process boundaries.
            projectsSetupSet: async ({ input }) => {
                requests.push({ id: 'projects.setup.set', input });
                return { ok: true, row: { setupSelection: selection }, revision: 4, effectiveDefinition: review.after };
            },
            projectAction: async ({ actionId, input }) => {
                requests.push({ id: actionId, input });
                return { operation: { ...initial, revision: requests.length === 2 ? 2 : 11, state: 'running' as const } };
            },
        }), 'alice'));
        const homes = [serverId];
        const hook = await renderHook(() => useProjectScriptsController(workspace, () => {},
            useServerCredentialAccountScopeBindings(homes).get(serverId) ?? null, { execute }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
            await act(async () => {
                const result = await hook.getCurrent().decideSharedSetupUpdate({ projectRef, expectedRevision: 3, review }, decision);
                expect(result?.kind, JSON.stringify(result)).toBe('accepted');
                expect(result).toMatchObject({ kind: 'accepted', preparation: { operation: { operationId: initial.operationId } } });
            });
            expect(requests).toEqual([
                { id: 'projects.setup.set', input: { projectRef, workspace, expectedRevision: 3,
                    intent: { kind: 'accept', sourceId: selection.sourceId, expectedSelection: selection } } },
                { id: 'projects.prepare', input: { workspace, phase: 'setup', expectedEffectDigest: 'effect',
                    ...(decision === 'thisTime' ? { consentScope: decision } : {}) } },
            ]);
            if (decision === 'untilChanged') {
                expect(hook.getCurrent().sharedSetupUpdatePending).toBe(true);
                // The native owner holds the exact setup before the single saved choice is consumed.
                await act(async () => { actionOperationStore.mergeSnapshots({ serverId, snapshots: [held] }); });
                await waitForHomeGovernance(() => expect(requests, JSON.stringify(hook.getCurrent().failure)).toHaveLength(3));
                expect(requests[2]).toEqual({ id: 'projects.prepare', input: { workspace, phase: 'setup',
                    heldOperationId: initial.operationId, expectedEffectDigest: 'effect', consentScope: decision } });
            }
            expect(hook.getCurrent().sharedSetupUpdatePending).toBe(false);
        } finally { await hook.unmount(); }
    });

    it('keeps shared content and consent unchanged, and refuses acceptance without a lifecycle review', async () => {
        const { decideProjectSharedSetupUpdate } = await import('./projectSetupConsentDecision');
        const workspace = { serverId: 'home', workspaceId: 'checkout', machineId: 'machine', rootPath: '/repo' };
        const review = { kind: 'changed' as const,
            selection: { sourceId: 'shared', contentRevision: { headerVersion: 1, bodyVersion: 2 }, digest: projectSharedSetupDigestV1({ version: 1 }) },
            before: { effectiveManifest: null, origins: [] }, after: { effectiveManifest: null, origins: [] },
            setupReadiness: { kind: 'unknown' as const, code: 'project_setup_review_unavailable' } };
        let effects = 0;
        const input = { scope: { serverId: 'home', accountId: 'alice' }, workspace,
            projectRef: { serverId: 'home', projectKey: 'project' }, expectedRevision: 3 as const, review,
            execute: async () => { effects++; throw new Error('No Action may be issued'); } };
        expect(await decideProjectSharedSetupUpdate({ ...input, decision: 'keep' })).toEqual({ kind: 'kept' });
        expect(await decideProjectSharedSetupUpdate({ ...input, decision: 'untilChanged' }))
            .toEqual({ kind: 'unavailable', code: 'project_setup_review_unavailable' });
        expect(effects).toBe(0);
    });

    it('accepts a canonically empty lifecycle without creating a consent operation', async () => {
        const { decideProjectSharedSetupUpdate } = await import('./projectSetupConsentDecision');
        const home = await harness.addHome({ name: 'Empty lifecycle', serverUrl: 'https://empty-lifecycle.test', accountId: 'alice' });
        const serverId = resolveServerProfileScopeIdForIdentifier(home);
        const workspace = { serverId, workspaceId: 'checkout', machineId: 'machine', rootPath: '/repo' };
        const review = { kind: 'changed' as const,
            selection: { sourceId: 'shared', contentRevision: { headerVersion: 1, bodyVersion: 2 }, digest: projectSharedSetupDigestV1({ version: 1 }) },
            before: { effectiveManifest: null, origins: [] }, after: { effectiveManifest: null, origins: [] },
            setupReadiness: { kind: 'notRequired' as const, reviewedEffectDigest: 'empty-lifecycle' } };
        let accepted = 0;
        const execute = createFrontDoorActionExecute(createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({ projectsSetupSet: async () => {
            accepted++;
            return { ok: true, row: { setupSelection: review.selection }, revision: 4, effectiveDefinition: review.after };
        } }), 'alice'));
        const result = await decideProjectSharedSetupUpdate({ scope: { serverId, accountId: 'alice' }, workspace,
            projectRef: { serverId, projectKey: 'project' }, expectedRevision: 3, review, decision: 'untilChanged', execute });
        expect(result).toMatchObject({ kind: 'accepted', preparation: { kind: 'notRequired', reviewedEffectDigest: 'empty-lifecycle' } });
        expect(accepted).toBe(1);
    });

    it.each([true, false])('accepts content-only shared changes without preparing a current lifecycle (review details: %s)', async withReview => {
        const { useProjectScriptsController } = await import('./useProjectScriptsController');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { ProjectSetupSetInputV1Schema } = await import('@happier-dev/protocol/projects/projectSetupSetV1');
        const home = await harness.addHome({ name: 'Current lifecycle', serverUrl: 'https://current-lifecycle.test', accountId: 'alice' });
        const serverId = resolveServerProfileScopeIdForIdentifier(home);
        const workspace = { serverId, workspaceId: 'checkout', machineId: 'machine', rootPath: '/repo' };
        const before = { version: 1 as const, workspace: { setup: [{ kind: 'command' as const, command: './bootstrap.sh' }] } };
        const after = { ...before, environmentVariables: [{ name: 'OPTIONAL', kind: 'config' as const, required: false }] };
        const selection = { sourceId: 'shared', contentRevision: { headerVersion: 1, bodyVersion: 4 }, digest: projectSharedSetupDigestV1(after) };
        let acceptedSelection = { ...selection, contentRevision: { headerVersion: 1, bodyVersion: 3 }, digest: projectSharedSetupDigestV1(before) };
        let completedAtMs = 1795355077257;
        const readiness = { kind: 'current' as const, reviewedEffectDigest: 'unchanged-lifecycle', completedAtMs };
        const review = { kind: 'changed' as const, selection,
            before: { effectiveManifest: before, origins: [] }, after: { effectiveManifest: after, origins: [] },
            setupReadiness: readiness,
            ...(withReview ? { setupReview: { reviewedEffectDigest: readiness.reviewedEffectDigest,
                reviewedEffect: { commands: ['./bootstrap.sh'] } } } : {}) };
        const confirm = vi.fn(async () => true);
        const prepare = vi.fn(async () => {
            completedAtMs++;
            return { kind: 'success' as const, reviewedEffectDigest: readiness.reviewedEffectDigest };
        });
        const execute = createFrontDoorActionExecute(createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
            // Home content CAS, passive daemon facts, native effects and the confirmation presenter are boundaries.
            projectsSetupSet: async ({ input }) => {
                const request = ProjectSetupSetInputV1Schema.parse(input);
                if (request.intent.kind !== 'accept' || !request.intent.expectedSelection) throw new Error('Expected reviewed content acceptance');
                acceptedSelection = request.intent.expectedSelection;
                return { ok: true, row: { setupSelection: acceptedSelection }, revision: 4, effectiveDefinition: review.after };
            },
            projectDefinitionAction: async () => ProjectDefinitionInspectOutputSchema.parse({
                definition: { basis: { kind: 'absent' }, document: null },
                detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] }, importCandidates: [],
                setupReadiness: readiness, ...(withReview ? { setupReview: review.setupReview } : {}),
            }),
            projectAction: prepare,
            presentUserActionConfirmation: confirm,
        }), 'alice'));
        const homes = [serverId];
        const hook = await renderHook(() => useProjectScriptsController(workspace, () => {},
            useServerCredentialAccountScopeBindings(homes).get(serverId) ?? null, { execute }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
            await act(async () => {
                expect(await hook.getCurrent().decideSharedSetupUpdate({ projectRef: { serverId, projectKey: 'project' },
                    expectedRevision: 3, review }, 'thisTime')).toMatchObject({ kind: 'accepted', setup: { row: { setupSelection: selection } },
                    preparation: { kind: 'success', reviewedEffectDigest: readiness.reviewedEffectDigest } });
            });
            expect(acceptedSelection).toEqual(selection);
            expect(completedAtMs).toBe(readiness.completedAtMs);
            expect(confirm).not.toHaveBeenCalled();
            expect(prepare).not.toHaveBeenCalled();
            expect(hook.getCurrent().sharedSetupUpdatePending).toBe(false);
            expect(hook.getCurrent().failure).toBeNull();
        } finally { await hook.unmount(); }
    });

    it('discards picker intent for another checkout, Account, or a removed portable Script', async () => {
        const { useProjectScriptsController } = await import('./useProjectScriptsController');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const home = await harness.addHome({ name: 'Picker scope', serverUrl: 'https://picker-scope.test', serverIdentityId: 'srv_picker_scope', accountId: 'alice' });
        const serverId = resolveServerProfileScopeIdForIdentifier(home);
        const workspace = { serverId, workspaceId: 'checkout', machineId: 'source', rootPath: '/repo' };
        const homes = [serverId];
        const selected = { kind: 'existing', choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker' } } } as const;
        const hook = await renderHook((props: { workspace: typeof workspace; runChoiceKeys: readonly string[] }) =>
            useProjectScriptsController(props.workspace, () => {}, useServerCredentialAccountScopeBindings(homes).get(serverId) ?? null,
                { runChoiceKeys: props.runChoiceKeys }), { initialProps: { workspace, runChoiceKeys: ['build'] } });
        const choose = async () => { await act(async () => { hook.getCurrent().chooseRunDestination('build', selected); }); };
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
            await choose();
            expect(hook.getCurrent().runChoices.build).toEqual(selected);
            await hook.rerender({ workspace, runChoiceKeys: [] });
            expect(hook.getCurrent().runChoices).toEqual({});
            await hook.rerender({ workspace, runChoiceKeys: ['build'] });
            expect(hook.getCurrent().runChoices).toEqual({});
            const launch = { provider: { pluginId: 'custom.compute', localId: 'native' }, schemaVersion: 1, name: 'Worker', choices: {} };
            const controller = { machineId: 'controller', installationId: 'installation' };
            const retention = { kind: 'until-delete' } as const;
            const draft = createManagedMachineSelectionDraft({
                selection: { kind: 'one-off', homeId: serverId, launch, controller, retention, wakeOnAcceptedMessage: false },
                receipt: { launch, controller, retention, wakeOnAcceptedMessage: false, optionStatus: 'current', prerequisites: [],
                    billing: { location: 'local', stoppedBilling: 'not-billed' }, retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] } },
            });
            await act(async () => { hook.getCurrent().chooseRunDestination('build', { kind: 'managed', draft }); });
            // A same-Account credential recheck retires the binding; a label change no longer does.
            await act(async () => { await harness.switchAccount(home, 'alice'); });
            await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
            expect(hook.getCurrent().runChoices).toEqual({});
            expect(hook.getCurrent().managedCreations).toEqual({});
            await choose();
            await hook.rerender({ workspace: { ...workspace, machineId: 'another-source' }, runChoiceKeys: ['build'] });
            expect(hook.getCurrent().runChoices).toEqual({});
            await hook.rerender({ workspace, runChoiceKeys: ['build'] });
            expect(hook.getCurrent().runChoices).toEqual({});
            await choose();
            await act(async () => { await harness.switchAccount(home, 'bob'); });
            await waitForHomeGovernance(() => expect(hook.getCurrent().accountId).toBe('bob'));
            expect(hook.getCurrent().runChoices).toEqual({});
            await act(async () => { await harness.switchAccount(home, 'alice'); });
            await waitForHomeGovernance(() => expect(hook.getCurrent().accountId).toBe('alice'));
            expect(hook.getCurrent().runChoices).toEqual({});
        } finally { await hook.unmount(); }
    });

    it('decides a worker-held Script on that original target, retaining the Script operation instead of SOURCE preparation', async () => {
        const { useProjectScriptsController } = await import('./useProjectScriptsController');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const home = await harness.addHome({ name: 'Setup Worker', serverUrl: 'https://setup-worker.test', accountId: 'alice' });
        const serverId = resolveServerProfileScopeIdForIdentifier(home);
        const workspace = { serverId, workspaceId: 'source', machineId: 'source-machine', rootPath: '/repo' };
        const held = { ...operation(serverId).snapshot, actionId: 'projects.script.run', state: 'accepted' as const,
            scope: { accountId: 'alice', machineId: 'worker' }, startedAt: undefined,
            domainRef: { kind: 'projectCommand' as const, purpose: 'script' as const, serverId, machineId: 'worker',
                workspaceRefId: 'worker-copy', cwd: '/copy', sourceWorkspace: workspace },
            setupReview: { kind: 'pendingApproval' as const, code: 'project_setup_consent_required' as const,
                reviewedEffectDigest: 'reviewed', reviewedEffect: { commands: ['echo setup'] } },
        };
        const requests: unknown[] = [];
        const execute = createFrontDoorActionExecute(createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
            // This case models the person accepting the retained lifecycle review.
            presentUserActionConfirmation: async () => true,
            projectAction: async ({ actionId: id, input }) => {
                requests.push({ id, input });
                return { operation: requests.length === 1 ? held : { ...held, revision: 2, setupReview: undefined } };
            },
        }), 'alice'));
        const homes = [serverId];
        const hook = await renderHook(() => useProjectScriptsController(workspace, () => {},
            useServerCredentialAccountScopeBindings(homes).get(serverId) ?? null, { execute }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
            await act(async () => { await hook.getCurrent().run('checked', { kind: 'named', name: 'checked' }); });
            expect(hook.getCurrent().retainedOperation?.snapshot.setupReview).toBeDefined();
            await act(async () => { await hook.getCurrent().prepare('reviewed', 'thisTime'); });
            expect(requests[1], JSON.stringify(hook.getCurrent().failure)).toEqual({ id: 'projects.prepare', input: {
                workspace: { serverId, workspaceId: 'worker-copy', machineId: 'worker', rootPath: '/copy' },
                phase: 'setup', expectedEffectDigest: 'reviewed', consentScope: 'thisTime', heldOperationId: 'operation-1',
            } });
            expect(hook.getCurrent().retainedOperation?.snapshot.operationId).toBe('operation-1');
        } finally { await hook.unmount(); }
    });

    it('finds a review a Script run is holding that this surface did not start', async () => {
        const { useProjectScriptsController } = await import('./useProjectScriptsController');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const home = await harness.addHome({ name: 'Held elsewhere', serverUrl: 'https://held-elsewhere.test', accountId: 'alice' });
        const serverId = resolveServerProfileScopeIdForIdentifier(home);
        const workspace = { serverId, workspaceId: 'source', machineId: 'source-machine', rootPath: '/repo' };
        const otherCheckout = { ...workspace, workspaceId: 'elsewhere', rootPath: '/other' };
        const held = { ...operation(serverId).snapshot, actionId: 'projects.script.run', state: 'accepted' as const,
            scope: { accountId: 'alice', machineId: 'source-machine' }, startedAt: undefined,
            domainRef: { kind: 'projectCommand' as const, purpose: 'script' as const, serverId, machineId: 'source-machine',
                workspaceRefId: 'source', cwd: '/repo', sourceWorkspace: workspace, script: { name: 'verify', source: { kind: 'command' as const, command: 'echo ok' } } },
            setupReview: { kind: 'pendingApproval' as const, code: 'project_setup_consent_required' as const,
                reviewedEffectDigest: 'reviewed', reviewedEffect: { commands: ['echo setup'] } },
        };
        const homes = [serverId];
        const hook = await renderHook((props: { workspace: typeof workspace }) => useProjectScriptsController(props.workspace, () => {},
            useServerCredentialAccountScopeBindings(homes).get(serverId) ?? null), { initialProps: { workspace } });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
            expect(hook.getCurrent().consent).toBeNull();
            await act(async () => { actionOperationStore.mergeSnapshots({ serverId, snapshots: [held] }); });
            // The review is the checkout's own, so a reload or another client's Run still surfaces it.
            await waitForHomeGovernance(() => expect(hook.getCurrent().consent?.reviewedEffectDigest).toBe('reviewed'));
            expect(hook.getCurrent().consent?.operation?.snapshot.operationId).toBe('operation-1');
            expect(hook.getCurrent().setupReviewOpen).toBe(true);
            await hook.rerender({ workspace: otherCheckout });
            expect(hook.getCurrent().consent).toBeNull();
        } finally { await hook.unmount(); }
    });

    it('admits independent Scripts while another Run awaits its Action result', async () => {
        const firstGate = createDeferred<void>();
        const { useProjectScriptsController } = await import('./useProjectScriptsController');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const home = await harness.addHome({ name: 'Parallel Home', serverUrl: 'https://parallel-script.test', accountId: 'alice' });
        const serverId = resolveServerProfileScopeIdForIdentifier(home);
        const workspace = { serverId, workspaceId: 'checkout', machineId: 'source', rootPath: '/repo' };
        const admissions: string[] = [];
        const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'projects.script.run': ['ui'] } });
        const execute = createFrontDoorActionExecute(createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
            readActionsSettings: () => settings,
            projectAction: async request => {
                const input = PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.script.run'].parse(request.input);
                const name = input.selection.kind === 'named' ? input.selection.name : '';
                admissions.push(name);
                if (name === 'first') await firstGate.promise;
                return { operation: { version: 1, operationId: `finite-${name}`, revision: 1, actionId: 'projects.script.run', state: 'accepted',
                    scope: { accountId: 'alice', machineId: 'source' }, title: name, createdAt: 2, cancellation: 'supported' } };
            },
        }), 'alice', settings));
        const homes = [serverId];
        const changed = () => {};
        const hook = await renderHook(() => useProjectScriptsController(workspace, changed,
            useServerCredentialAccountScopeBindings(homes).get(serverId) ?? null, { execute }));
        let first: Promise<void> | undefined;
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
            act(() => { first = hook.getCurrent().run('first', { kind: 'named', name: 'first' }); });
            await waitForHomeGovernance(() => expect(admissions).toEqual(['first']));
            await act(async () => { await hook.getCurrent().run('second', { kind: 'named', name: 'second' }); });
            expect(admissions).toEqual(['first', 'second']);
            // Completing B cannot clear A's row-local pending state.
            expect(hook.getCurrent().pendingKeys.first).toBe(true);
            expect(hook.getCurrent().pendingKeys.second).toBeUndefined();
        } finally {
            firstGate.resolve();
            await act(async () => { await first; });
            await hook.unmount();
        }
    });

    it('retains both acquired resources and cancels only the selected Script continuation', async () => {
        const { useProjectScriptsController } = await import('./useProjectScriptsController');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const home = await harness.addHome({ name: 'Two Workers', serverUrl: 'https://two-workers.test', serverIdentityId: 'srv_two_workers', accountId: 'alice' });
        const homeId = getServerProfileById(home)!.serverIdentityId!;
        const serverId = resolveServerProfileScopeIdForIdentifier(home);
        const workspace = { serverId, workspaceId: 'checkout', machineId: 'source', rootPath: '/repo' };
        const controller = { machineId: 'controller', installationId: 'installation' };
        const retention = { kind: 'until-delete' } as const;
        const launch = (name: string) => ({ provider: { pluginId: 'custom.compute', localId: 'native' }, schemaVersion: 1, name, choices: {} });
        const draft = (name: string) => createManagedMachineSelectionDraft({
            enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
            selection: { kind: 'one-off', homeId, launch: launch(name), controller, retention, wakeOnAcceptedMessage: false },
            receipt: { launch: launch(name), controller, optionStatus: 'current', prerequisites: [], billing: { location: 'local', stoppedBilling: 'not-billed' },
                retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] }, retention, wakeOnAcceptedMessage: false },
        });
        let machines: ManagedMachineV1[] = ['first', 'second'].map(id => ({ id, homeId, custodianAccountId: 'alice', launch: launch(id), controller,
            allocation: 'bound', resource: { contributionRef: launch(id).provider, schemaVersion: 1, value: { id } },
            creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1, retention, wakeOnAcceptedMessage: false }));
        const purchases: string[] = [];
        const admissions: unknown[] = [];
        const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'machines.managed.acquire': ['ui'], 'projects.script.run': ['ui'] } });
        const execute = createFrontDoorActionExecute(createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
            readActionsSettings: () => settings,
            managedMachineAction: async request => {
                if (request.actionId === 'machines.managed.list') return { machines };
                if (request.actionId === 'machines.managed.get') {
                    const input = ManagedMachineActionInputSchemasV1['machines.managed.get'].parse(request.input);
                    return 'managedId' in input ? machines.find(machine => machine.id === input.managedId) : undefined;
                }
                if (request.actionId === 'machines.managed.acquire') {
                    const input = ManagedMachineActionInputSchemasV1['machines.managed.acquire'].parse(request.input);
                    const id = input.selection.kind === 'one-off' ? input.selection.launch.name : '';
                    purchases.push(id);
                    return { managedId: id, operation: { operationId: `install-${id}` } };
                }
                throw new Error('unexpected_managed_transport');
            },
            actionOperationAction: async request => ({ kind: 'found', operation: {
                version: 1, operationId: ActionOperationActionInputSchemasV1['action.operations.get'].parse(request.input).operationId, revision: 2, actionId: 'machines.managed.acquire', state: 'succeeded',
                scope: { accountId: 'alice', machineId: 'controller' }, title: 'Install', createdAt: 1, startedAt: 1, settledAt: 2, cancellation: 'supported',
            } }),
            projectAction: async request => {
                admissions.push(request.input);
                const input = PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.script.run'].parse(request.input);
                const name = input.selection.kind === 'named' ? input.selection.name : '';
                return { operation: { version: 1, operationId: `finite-${name}`, revision: 1, actionId: 'projects.script.run', state: 'accepted',
                    scope: { accountId: 'alice', machineId: `guest-${name}` }, title: name, createdAt: 2, cancellation: 'supported' } };
            },
        }), 'alice', settings));
        const homes = [serverId];
        const changed = () => {};
        const hook = await renderHook(() => useProjectScriptsController(workspace, changed,
            useServerCredentialAccountScopeBindings(homes).get(serverId) ?? null, { execute }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
            await act(async () => { await hook.getCurrent().run('first', { kind: 'named', name: 'first' }, undefined, draft('first')); });
            await act(async () => { await hook.getCurrent().run('second', { kind: 'named', name: 'second' }, undefined, draft('second')); });
            expect(purchases).toEqual(['first', 'second']);
            expect(Object.keys(hook.getCurrent().managedCreations)).toEqual(['first', 'second']);
            act(() => hook.getCurrent().cancelRun('first'));
            machines = machines.map(machine => ({ ...machine, enrolledMachineId: `guest-${machine.id}` }));
            act(() => publishHomeAccountChange(serverId));
            await waitForHomeGovernance(() => expect(admissions).toHaveLength(1));
            expect(admissions[0]).toEqual({ workspace, selection: { kind: 'named', name: 'second' },
                choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'guest-second' } } });
            expect(hook.getCurrent().managedCreations.first?.progress).toMatchObject({ kind: 'failed', code: 'continuation_retired' });
            await act(async () => { await hook.getCurrent().resumeManagedRun('first'); });
            expect(purchases).toEqual(['first', 'second']);
            expect(admissions).toHaveLength(2);
            expect(admissions[1]).toEqual({ workspace, selection: { kind: 'named', name: 'first' },
                choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'guest-first' } } });
        } finally { await hook.unmount(); }
    });

    it.each(['one-off', 'preset', 'cancel', 'enrollment-pending', 'acquiring-pending', 'pending-cancel', 'pending-retire',
        'delegated-approve', 'delegated-cancel', 'delegated-refused-answer', 'delegated-establish'] as const)('keeps %s creation sessionless and continues only the current finite Run after actual enrollment', async mode => {
        const delegated = mode.startsWith('delegated-');
        const kind = mode === 'preset' || delegated ? 'preset' : 'one-off';
        const enrollmentGate = createDeferred<void>();
        const { useProjectScriptsController } = await import('./useProjectScriptsController');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const requesterToken = createAccountTokenForTests('alice');
        const home = await harness.addHome({ name: 'Finite Home', serverUrl: 'https://finite-create.test', serverIdentityId: 'srv_finite_home', accountId: 'alice', credentials: { token: requesterToken } });
        const homeId = getServerProfileById(home)!.serverIdentityId!;
        const serverId = resolveServerProfileScopeIdForIdentifier(home);
        const workspace = { serverId, workspaceId: 'checkout', machineId: 'source', rootPath: '/repo' };
        const launch = { provider: { pluginId: 'custom.compute', localId: 'native' }, schemaVersion: 1, name: 'Worker', choices: {} };
        const controller = { machineId: 'controller', installationId: 'installation' };
        const retention = { kind: 'until-delete' } as const;
        const secret = 'correct-horse-battery-staple';
        const personalPreset = createPlainManagedMachinePresetFixture({ id: 'preset', homeId, revision: 1, name: 'Worker',
            owner: { kind: 'account', accountId: 'alice' }, launch, controller });
        const draft = createManagedMachineSelectionDraft({ enrollmentIdentity: mode === 'delegated-establish'
            ? { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server', adminAccessAtCreation: 'ask', administrator: { username: 'operator' } }
            : { kind: 'guestProcess', role: 'sandbox' }, selection: kind === 'preset'
            ? { kind: 'preset', homeId, id: 'preset', revision: 1 }
            : { kind: 'one-off', homeId, launch, controller, retention, wakeOnAcceptedMessage: false },
            // The chosen preset travels with its content, so the computer is made from what the person reviewed.
            ...(kind === 'preset' ? { presetContentOverride: { content: personalPreset.content } } : {}),
            receipt: { launch, controller, optionStatus: 'current', prerequisites: [], billing: { location: 'local', stoppedBilling: 'not-billed' },
                retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] }, retention, wakeOnAcceptedMessage: false } });
        let machine: ManagedMachinePublicFullV1 = { id: 'paid', homeId, custodianAccountId: delegated ? 'company' : 'alice',
            ...(delegated ? { enrollmentAccountId: 'alice' } : {}), launch, controller,
            allocation: 'bound', resource: { contributionRef: launch.provider, schemaVersion: 1, value: { id: 'native' } },
            creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1, retention, wakeOnAcceptedMessage: false };
        const admissions: unknown[] = [];
        const acquisitions: unknown[] = [];
        let approved: boolean | undefined;
        let questionRead = false;
        const { Modal } = await import('@/modal');
        // Creating the computer already covers signing it in to the person's own Account, so no second question appears.
        const confirmation = delegated ? vi.spyOn(Modal, 'confirm').mockResolvedValue(false) : null;
        const secretPrompt = mode === 'delegated-establish' ? vi.spyOn(Modal, 'prompt').mockResolvedValue(secret) : null;
        const preset = delegated ? createDelegatedManagedPresetFixture({ preset: {
            id: 'preset', homeId, revision: 1, name: 'Team worker', owner: { kind: 'team', teamId: 'team' },
            launch, controller, retention, wakeOnAcceptedMessage: false,
        }, custodianAccountId: 'company', installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(6)).publicKey, 'base64url'), descriptor: {
            id: 'native', title: 'Compute', icon: 'server', resourceKind: 'VM', schemaVersion: 1,
            launchSchema: { type: 'object', properties: {}, additionalProperties: false },
            resourceSchema: { type: 'object', properties: {}, additionalProperties: false }, platforms: ['linux'], prerequisites: [],
            billing: draft.receipt.billing, retention: draft.receipt.retentionCapabilities,
            actions: { check: 'check', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' },
        } }) : personalPreset;
        const { installManagedInstallationResponseBoundary } = await import('@/dev/testkit/harness/managedInstallationResponseBoundary');
        const installation = delegated ? installManagedInstallationResponseBoundary({ homes: harness, serverId,
            serverUrl: 'https://finite-create.test', homeId, token: requesterToken, enrollmentAccountId: 'alice', readMachine: () => machine,
            ...(mode === 'delegated-refused-answer' ? { refuseAnswer: 'no_prompt' } : {}),
            onAnswer: response => {
                const answer = response.answer;
                approved = typeof answer === 'object' && answer !== null && 'approved' in answer && typeof answer.approved === 'boolean'
                    ? answer.approved : typeof answer === 'object' && answer !== null && 'password' in answer ? true : undefined;
            },
        }) : null;
        const answers = installation?.answers ?? [];
        const { createManagedMachineInstallationRespond } = await import('@/sync/ops/actions/managedMachineInstallationAction');
        const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
            'projects.script.run': ['ui'], 'machines.managed.bootstrap.respond': ['ui'],
        } });
        const execute = createFrontDoorActionExecute(createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
            readActionsSettings: () => settings,
            // Actual controller/Account and guest Action transports; all admission and continuation logic stays real.
            machinePresetAction: async () => ({ kind: 'found', preset }),
            machineManagedInstallationRespond: createManagedMachineInstallationRespond(),
            managedMachineAction: async request => {
                if (request.actionId === 'machines.managed.acquire') { acquisitions.push(request.input); return { managedId: 'paid', operation: { operationId: 'install' } }; }
                if (request.actionId === 'machines.managed.get') return machine;
                if (request.actionId === 'machines.managed.list') return { machines: [machine] };
                throw new Error('unexpected_managed_transport');
            },
            actionOperationAction: async () => {
                if (mode === 'cancel' || mode === 'delegated-cancel') await enrollmentGate.promise;
                if (delegated && approved === undefined) {
                    expect(questionRead, 'A new operation wait must follow a delivered answer to the displayed question').toBe(false);
                    questionRead = true;
                    return { kind: 'found', operation: {
                    version: 1, operationId: 'install', revision: 1, actionId: 'machines.managed.acquire', state: 'running',
                    scope: { accountId: 'alice', machineId: 'controller' }, title: 'Install', createdAt: 1, startedAt: 1,
                    cancellation: 'supported', domainRef: { kind: 'managedMachine', id: machine.id, resource: machine.resource, controller,
                        bootstrapTask: { id: 'requester-pairing', taskKind: 'remote.ssh.bootstrapMachine.v1',
                            prompt: mode === 'delegated-establish'
                                ? { kind: 'administrator.establish', promptId: 'administrator-prompt', administratorUsername: 'operator',
                                    message: 'Your new administrator password passes through setup.' }
                                : { kind: 'auth.approveRemoteProvisioning', message: 'Sign this worker into your Account?' } } },
                    } };
                }
                // A creation still at work ends once its computer is enrolled, as the controller reports it.
                const pending = (mode === 'acquiring-pending' || mode === 'pending-cancel' || mode === 'pending-retire')
                    && !machine.enrolledMachineId;
                if (mode !== 'enrollment-pending' && !pending) machine = { ...machine, enrolledMachineId: 'actual-guest' };
                return { kind: 'found', operation: { version: 1, operationId: 'install', revision: 2, actionId: 'machines.managed.acquire', state: 'succeeded',
                    scope: { accountId: 'alice', machineId: 'controller' }, title: 'Install', createdAt: 1, startedAt: 1,
                    ...(pending ? { state: 'running' as const } : { settledAt: 2 }), cancellation: 'supported',
                    ...(delegated ? { domainRef: { kind: 'managedMachine', id: machine.id, resource: machine.resource, controller } } : {}) } };
            },
            projectAction: async request => {
                if (request.actionId !== 'projects.script.run') throw new Error('unexpected_project_transport');
                admissions.push(request.input);
                return { operation: { version: 1, operationId: 'finite', revision: 1, actionId: 'projects.script.run', state: 'accepted',
                    scope: { accountId: 'alice', machineId: 'actual-guest' }, title: 'Test', createdAt: 2, cancellation: 'supported' } };
            },
        }), 'alice', settings));
        const homes = [serverId];
        const changed = () => {};
        const hook = await renderHook(() => useProjectScriptsController(workspace, changed,
            useServerCredentialAccountScopeBindings(homes).get(serverId) ?? null, { execute }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
            expect(acquisitions).toEqual([]);
            expect(admissions).toEqual([]);
            if (mode === 'cancel' || mode === 'delegated-cancel') {
                let running: Promise<void> | undefined;
                act(() => { running = hook.getCurrent().run('test', { kind: 'named', name: 'test' }, undefined, draft); });
                await waitForHomeGovernance(() => expect(hook.getCurrent().managedCreations.test?.acquisition.managedId).toBe('paid'));
                act(() => hook.getCurrent().cancelRun('test'));
                enrollmentGate.resolve();
                await act(async () => { await running; });
                expect(admissions).toEqual([]);
                expect(acquisitions).toHaveLength(1);
                expect(hook.getCurrent().managedCreations.test?.acquisition.managedId).toBe('paid');
                expect(hook.getCurrent().retainedOperation).toBeNull();
                expect(answers).toEqual([]);
                return;
            }
            await act(async () => { await hook.getCurrent().run('test', { kind: 'named', name: 'test' }, undefined, draft); });
            if (confirmation) expect(confirmation).not.toHaveBeenCalled();
            if (mode === 'delegated-refused-answer') {
                expect(hook.getCurrent().failure).toMatchObject({ key: 'test', code: 'no_prompt' });
                expect(admissions).toEqual([]);
                expect(acquisitions).toHaveLength(1);
                expect(answers).toEqual([expect.objectContaining({ homeId, managedId: 'paid', taskId: 'requester-pairing', answer: { approved: true } })]);
                return;
            }
            if (mode === 'delegated-establish') {
                expect(hook.getCurrent().failure).toBeNull();
                expect(secretPrompt).toHaveBeenCalledTimes(1);
                expect(answers).toEqual([expect.objectContaining({ homeId, managedId: 'paid', taskId: 'requester-pairing',
                    expectedPromptKind: 'administrator.establish', expectedPromptId: 'administrator-prompt', answer: { password: secret } })]);
                expect(harness.requestsFor('/v1/auth/response')).toHaveLength(0);
                expect(JSON.stringify([acquisitions, admissions, hook.getCurrent().managedCreations])).not.toContain(secret);
            }
            if (mode === 'delegated-approve') {
                expect(answers).toEqual([expect.objectContaining({ homeId, managedId: 'paid', taskId: 'requester-pairing', answer: { approved: true } })]);
                expect(harness.requestsFor('/v1/auth/response')).toHaveLength(1);
            }
            if (mode === 'pending-cancel' || mode === 'pending-retire') {
                expect(admissions).toEqual([]);
                expect(hook.getCurrent().managedCreations.test?.progress.kind).toBe('acquiring');
                if (mode === 'pending-cancel') act(() => hook.getCurrent().cancelRun('test'));
                else await act(async () => { await harness.switchAccount(home, 'bob'); });
                machine = { ...machine, enrolledMachineId: 'actual-guest' };
                act(() => publishHomeAccountChange(serverId));
                await flushHookEffects();
                expect(admissions).toEqual([]);
                expect(acquisitions).toHaveLength(1);
                return;
            }
            if (mode === 'enrollment-pending' || mode === 'acquiring-pending') {
                expect(admissions).toEqual([]);
                expect(hook.getCurrent().managedCreations.test?.progress.kind).toBe(mode === 'enrollment-pending' ? 'enrollment_pending' : 'acquiring');
                machine = { ...machine, enrolledMachineId: 'actual-guest' };
                await act(async () => { publishHomeAccountChange(serverId); });
                await flushHookEffects();
                expect(admissions).toHaveLength(1);
            }
            expect(acquisitions).toHaveLength(1);
            expect(acquisitions[0]).not.toHaveProperty('agentStart');
            expect(hook.getCurrent().failure, JSON.stringify(hook.getCurrent().managedCreations.test)).toBeNull();
            expect(admissions).toEqual([{ workspace, selection: { kind: 'named', name: 'test' },
                choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'actual-guest' } } }]);
            await act(async () => { await hook.getCurrent().run('test', { kind: 'named', name: 'test' }, undefined, draft); });
            expect(acquisitions).toHaveLength(1);
            expect(admissions).toHaveLength(2);
        } finally { enrollmentGate.resolve(); confirmation?.mockRestore(); secretPrompt?.mockRestore(); installation?.dispose(); await hook.unmount(); }
    });

    it('exposes the same live Setup Stop and review opener to compact Scripts hosts', async () => {
        const { useProjectScriptsController } = await import('@/components/projects/projectSetup/useProjectScriptsController');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const home = await harness.addHome({ name: 'Setup Home', serverUrl: 'https://setup-stop.test', accountId: 'alice' });
        const serverId = resolveServerProfileScopeIdForIdentifier(home);
        harness.answer(home, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'action.operations.cancel': ['ui'] } },
        } } } });
        const workspace = { serverId, workspaceId: 'setup-workspace', machineId: 'machine-1', rootPath: '/repo' };
        const setup = { ...operation(serverId).snapshot, actionId: 'projects.prepare', scope: { accountId: 'alice', machineId: 'machine-1' },
            domainRef: { kind: 'projectCommand' as const, purpose: 'setup' as const, serverId, machineId: 'machine-1',
                workspaceRefId: workspace.workspaceId, cwd: '/repo', sourceWorkspace: workspace },
        };
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [setup] });
        // The shared Setup consumer now follows the finite owner even without an Account push.
        const terminal = createDeferred<unknown>();
        rpc.machine.mockImplementation(async request => request.method === 'actionOperation.get.v2'
            ? terminal.promise : { kind: 'requested' });
        const homes = [serverId];
        const changed = () => {};
        const hook = await renderHook(() => useProjectScriptsController(workspace, changed,
            useServerCredentialAccountScopeBindings(homes).get(serverId) ?? null));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
            expect(hook.getCurrent().setupOperation?.snapshot.operationId).toBe(setup.operationId);
            expect(hook.getCurrent().setupReviewOpen).toBe(false);
            act(() => hook.getCurrent().openSetupReview());
            expect(hook.getCurrent().setupReviewOpen).toBe(true);
            act(() => hook.getCurrent().dismissConsent());
            expect(hook.getCurrent().setupReviewOpen).toBe(false);
            await waitForHomeGovernance(() => expect(rpc.machine).toHaveBeenCalledTimes(1));
            expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId, machineId: 'machine-1',
                method: 'actionOperation.get.v2', payload: { operationId: setup.operationId, waitForTerminal: true } }));
            act(() => hook.getCurrent().setupStop.requestStop());
            await waitForHomeGovernance(() => expect(hook.getCurrent().setupStop.feedback).toBe('requested'));
            expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId, machineId: 'machine-1',
                method: 'actionOperation.cancel.v1', payload: { operationId: setup.operationId } }));
            expect(hook.getCurrent().setupOperation?.snapshot.state).toBe('running');
            expect(hook.getCurrent().setupStop.stopRequested).toBe(true);
            act(() => hook.getCurrent().openSetupReview());
            await act(async () => { await harness.switchAccount(home, 'bob'); });
            await waitForHomeGovernance(() => expect(hook.getCurrent().accountId).toBe('bob'));
            expect(hook.getCurrent().setupOperation).toBeNull();
            expect(hook.getCurrent().setupReviewOpen).toBe(false);
            await act(async () => { await harness.switchAccount(home, 'alice'); });
            await waitForHomeGovernance(() => expect(hook.getCurrent().accountId).toBe('alice'));
            expect(hook.getCurrent().setupReviewOpen).toBe(false);
        } finally { await hook.unmount(); }
    });

});
