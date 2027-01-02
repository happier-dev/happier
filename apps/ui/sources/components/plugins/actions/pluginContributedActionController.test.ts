import * as React from 'react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { storage } from '@/sync/domains/state/storageStore';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { createPluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/reader';
import { buildV2PluginProjectionById } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { createHydratedPlainMachineFixture, createMachineFixture, renderScreen } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { CONNECTED_PRESENTATION_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { connectedAccountActionFormSelectionV1JsonSchema } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { ActionInputFormModal } from './ActionInputFormModal';
import { openPluginContributedAction, openPluginContributedActionSessionReference } from './openPluginContributedAction';
import { readActionFailureDetails } from '@/dev/testkit/fixtures/actionFailureDetails';
import { Modal } from '@/modal';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { PluginInputTypeContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/inputTypes';
import { projectedActionToDefinition } from '@/components/appShell/currentUiContext/contributedActionDefinition';

installDisconnectedServerSocketBoundary();
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
import { MessageActionAvailableSnapshotV1Schema } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';

// The machine RPC is the system boundary: Action schemas are read per Action
// from the daemon, never carried by the projection.
const machineRpcWithServerScopeMock = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpcWithServerScopeMock,
}));

import type {
    PluginProjectionAction,
    PluginProjectionEntry,
} from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import {
    PluginProjectedActionV2Schema,
    PluginProjectionInstalledPackageV2Schema,
    DaemonPluginActionFormConnectedAccountOptionsResolveResponseSchema,
    type PluginProjectedActionV2,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
    type PluginJsonSchemaV2} from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import {
    type PluginMachineExecutionOriginV1} from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import type { PluginClientApi } from '@happier-dev/plugin-sdk';
import type { PluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import type { PluginClientActionHandler } from '@happier-dev/plugin-sdk/actions';
import { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } from '@/sync/domains/plugins/ui/projectionUnion';
import { createPluginReactNativeBundleCache } from '@/components/plugins/reactNative/bundleCache';
import { getInstalledPluginUiClientExecutableComposition } from '@/components/plugins/reactNative/clientExecutableContributions';
import { resolveProjectedPluginUiClientExecutables } from '@/components/plugins/reactNative/clientExecutableProjection';
import type {
    PluginReactNativeExecutableExport,
    PluginReactNativeLoaderBackend,
} from '@/components/plugins/reactNative/loader';
import type { PluginReactNativeBundleCacheIdentity } from '@/sync/domains/plugins/ui/reactNativeRuntime';
import type {
    DispatchPluginSurfaceActionInput,
    PluginSurfaceActionDispatchOutcome,
} from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import {
    resetMachineProjectionReadsForTests,
    type MachinePluginActionFormConnectedAccountOptionsResult,
} from '@/sync/ops/machineContributionRegistryProjection';
import {
    EMPTY_PLUGIN_UI_PROJECTION,
    createPluginUiProjectedActionResolver,
    type PluginUiProjectionModel,
} from '@/sync/domains/plugins/ui/projection';
import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';
import { createPluginLocalizedTextResolver, createPluginUiTranslationRuntime } from '@/sync/domains/plugins/ui/i18n';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import type {
    PluginUiSelectActionInputRequestV1,
    PluginUiSelectActionInputTargetedRequestV1,
    PluginUiTargetedContributionOperationV1,
    PluginUiTargetedContributionsV1,
} from '@happier-dev/protocol/plugins/ui';
import { PluginUiSelectActionInputResultV1Schema, reconstructPluginUiSelectedActionInput } from '@happier-dev/protocol/plugins/ui';

import {
    createPluginContributedActionController,
    type PluginContributedActionCurrentSnapshot,
} from './pluginContributedActionController';
import type { ServerScopedMachineRpcParams } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';

const MACHINE_ID = 'machine-a';
// Account-context capture and Home admission resolve a saved Home; the suite's Home is real, its transport is the boundary.
const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const HOME_OPTIONS = { serverUrl: 'https://controller-actions.test', name: 'Controller Actions', accountId: 'account-a',
    serverIdentityId: 'srv_client_registered_action' } as const;
// The Home id is derived from its URL, so every test re-saves the same Home after the per-test profile reset.
const SERVER_ID = await home.addHome(HOME_OPTIONS);
const SESSION_ID = 'session-a';
const GENERATION = 17;
const TARGET_PLUGIN_ID = 'acme.target';
const TARGET_POINT_ID = 'connection';
const TARGET_IMMUTABLE_GENERATION_ID = 'target-generation-a';
const TARGET_SOURCE_CUSTODY = Object.freeze({
    kind: 'development' as const,
    registeredRootId: 'target-development-root',
});
const CONTRIBUTOR_SOURCE_CUSTODY = Object.freeze({
    kind: 'managed' as const,
    immutableGenerationId: 'contributor-generation-a',
    installSource: 'archive' as const,
});
const TARGET_POINT = {
    pointId: TARGET_POINT_ID,
    protocol: { id: 'provider', version: 1 },
} as const;
const STABLE_ACCOUNT_LIFETIME = Object.freeze({
    scope: Object.freeze({ serverId: SERVER_ID, accountId: 'account-a' }),
    isCurrent: () => true,
    onRetire: () => Object.freeze({ dispose() {} }),
});

/** Declared input schemas the daemon answers, by exact Action occurrence. */
const actionInputSchemas = new Map<string, PluginJsonSchemaV2>();
const actionSchemaKey = (localId: string, occurrenceId: string) => JSON.stringify([localId, occurrenceId]);

function publishMachineAccess(role: 'use' | 'manage') {
    const machine = createMachineFixture({ id: MACHINE_ID, isShared: true,
        access: { role, accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'owner', displayName: 'Owner' } } });
    storage.setState({ machineListByServerId: { [SERVER_ID]: [machine] },
        machineListStatusByServerId: { [SERVER_ID]: 'idle' } });
}

beforeEach(async () => {
    await home.reset();
    expect(await home.addHome(HOME_OPTIONS)).toBe(SERVER_ID);
    const previous = storage.getState();
    onTestFinished(() => storage.setState(previous));
    publishMachineAccess('manage');
    actionInputSchemas.clear();
    resetMachineProjectionReadsForTests();
    machineRpcWithServerScopeMock.mockReset();
    machineRpcWithServerScopeMock.mockImplementation(async (request: Readonly<{
        method: string;
        payload: Readonly<{ qualifiedActionId: string; expectedOccurrenceId: string }>;
    }>) => {
        if (request.method !== RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) return undefined;
        const localId = request.payload.qualifiedActionId.slice(request.payload.qualifiedActionId.indexOf('/') + 1);
        const inputSchema = actionInputSchemas.get(actionSchemaKey(localId, request.payload.expectedOccurrenceId));
        return inputSchema
            ? { ok: true, inputSchema }
            : { ok: false, code: 'plugin_occurrence_stale' };
    });
});

function action(input: Partial<PluginProjectionAction> & Readonly<{
    id: string;
    /** Declared by the daemon-side Action; answered by the schema read, not projected. */
    inputSchema?: PluginJsonSchemaV2 | null;
}>): PluginProjectionAction {
    const occurrenceId = input.occurrenceId ?? 'contributor-generation-a';
    // Every daemon Action declares an input schema; `{}` is the manifest default.
    actionInputSchemas.set(actionSchemaKey(input.id, occurrenceId), input.inputSchema ?? {});
    return {
        id: input.id,
        occurrenceId: input.occurrenceId ?? 'contributor-generation-a',
        title: input.title ?? input.id,
        description: input.description ?? null,
        icon: input.icon ?? null,
        scopes: input.scopes ?? ['session'],
        surfaces: input.surfaces ?? ['ui'],
        placementBindings: input.placementBindings ?? ['primary'],
        inputHints: input.inputHints ?? null,
        ...(input.localizedPresentation ? { localizedPresentation: input.localizedPresentation } : {}),
        slash: input.slash ?? null,
        priority: input.priority ?? null,
        dangerLevel: input.dangerLevel ?? 'safe',
        confirmation: input.confirmation ?? null,
        available: input.available ?? true,
    };
}

/**
 * The controller's presentation fixture remains deliberately legacy-shaped,
 * while dispatch must receive the separate authoritative raw V2 descriptor.
 * Keep that target explicit here instead of recreating the controller's old
 * implicit daemon fallback in production code.
 */
function projectedDaemonAction(
    pluginId: string,
    action: PluginProjectionAction,
): PluginProjectedActionV2 | null {
    const projected = PluginProjectedActionV2Schema.safeParse({
        id: action.id,
        pluginId,
        occurrenceId: action.occurrenceId,
        title: action.title,
        ...(action.description ? { description: action.description } : {}),
        ...(action.icon ? { icon: action.icon } : {}),
        scopes: action.scopes,
        surfaces: action.surfaces,
        execution: { target: 'daemon' },
        ...(action.placementBindings.length > 0 ? { placementBindings: action.placementBindings } : {}),
        ...(action.inputHints ? { inputHints: action.inputHints } : {}),
        ...(action.slash ? { slash: action.slash } : {}),
        priority: action.priority ?? 0,
        dangerLevel: action.dangerLevel,
        ...(action.confirmation ? { confirmation: action.confirmation } : {}),
        ...(action.available === null ? {} : { available: action.available }),
    });
    return projected.success ? projected.data : null;
}

function plugin(input: Readonly<{
    pluginId?: string;
    enabled?: boolean | null;
    generation?: number | null;
    immutableGenerationId?: string | null;
    actions: readonly PluginProjectionAction[];
}>): PluginProjectionEntry {
    const pluginId = input.pluginId ?? 'acme.channels';
    return {
        pluginId,
        immutableGenerationId: input.immutableGenerationId ?? 'contributor-generation-a',
        title: pluginId,
        description: null,
        version: '1.0.0',
        enabled: input.enabled ?? true,
        generation: input.generation ?? GENERATION,
        generationLabel: String(input.generation ?? GENERATION),
        status: null,
        provenance: null,
        diagnostics: [],
        actions: input.actions,
        resources: [],
        editableSettingsGroups: [],
    };
}

function targetedOperation(input: Readonly<{
    pluginId?: string;
    localId?: string;
    role?: string;
    occurrenceId?: string;
}> = {}): PluginUiTargetedContributionOperationV1 {
    return {
        point: TARGET_POINT,
        contributor: {
            pluginId: input.pluginId ?? 'acme.channels',
            contributionId: 'provider',
            occurrenceId: input.occurrenceId ?? 'contributor-generation-a',
            sourceCustody: CONTRIBUTOR_SOURCE_CUSTODY,
        },
        role: input.role ?? 'setup',
        action: {
            pluginId: input.pluginId ?? 'acme.channels',
            localId: input.localId ?? 'connection/prepare-v1',
        },
    };
}

function targetedContributions(
    operation: PluginUiTargetedContributionOperationV1,
    targetPluginId = TARGET_PLUGIN_ID,
): PluginUiTargetedContributionsV1 {
    return {
        target: {
            pluginId: targetPluginId,
            occurrenceId: TARGET_IMMUTABLE_GENERATION_ID,
            sourceCustody: TARGET_SOURCE_CUSTODY,
        },
        points: [{
            pointId: TARGET_POINT.pointId,
            protocols: [{
                protocol: TARGET_POINT.protocol,
                contributions: [{
                    contributor: operation.contributor,
                    protocol: TARGET_POINT.protocol,
                    operations: [operation],
                    surfaces: [],
                }],
            }],
        }],
    };
}

function selectionRequest(
    operation: PluginUiTargetedContributionOperationV1,
    draft?: PluginUiSelectActionInputTargetedRequestV1['draft'],
): PluginUiSelectActionInputRequestV1 {
    return {
        operation,
        ...(draft === undefined ? {} : { draft }),
    };
}

function snapshot(
    actions: readonly PluginProjectionAction[],
    input: Readonly<{
        pluginId?: string;
        targeted?: PluginUiTargetedContributionsV1 | null;
        includeDescriptor?: boolean;
        pluginUiProjection?: PluginUiProjectionModel | null;
    }> = {},
): PluginContributedActionCurrentSnapshot {
    const pluginId = input.pluginId ?? 'acme.channels';
    const operation = targetedOperation({ pluginId });
    const rawActionsByLocalId = new Map(actions.flatMap((candidate) => {
        const projected = projectedDaemonAction(pluginId, candidate);
        return projected ? [[candidate.id, projected] as const] : [];
    }));
    return {
        pluginProjectionById: {
            [pluginId]: plugin({ pluginId, actions }),
        },
        ...(input.pluginUiProjection === undefined ? {} : { pluginUiProjection: input.pluginUiProjection }),
        ...(input.includeDescriptor === false
            ? {}
            : {
                resolveContributedAction: (identity) => (
                    identity.pluginId === pluginId
                        ? rawActionsByLocalId.get(identity.localId) ?? null
                        : null
                ),
            }),
        targetedContributions: input.targeted ?? targetedContributions(operation),
        host: {
            machineId: MACHINE_ID,
            serverId: SERVER_ID,
            targetPluginId: TARGET_PLUGIN_ID,
            sessionId: SESSION_ID,
            accountLifetime: STABLE_ACCOUNT_LIFETIME,
            isCurrent: () => true,
        },
    };
}

function createAccountLifetimeHarness() {
    let current = true;
    const callbacks = new Set<() => void>();
    return {
        lifetime: {
            scope: { serverId: SERVER_ID, accountId: 'account-a' },
            isCurrent: () => current,
            onRetire: (callback: () => void) => {
                callbacks.add(callback);
                return { dispose: () => callbacks.delete(callback) };
            },
        },
        retire() {
            current = false;
            for (const callback of [...callbacks]) callback();
        },
    };
}

describe('contributed Action form discovery', () => {
    it('hides client Actions for Can use while preserving host-presented Session controls', () => {
        const previous = storage.getState();
        onTestFinished(() => storage.setState(previous));
        const machine = createMachineFixture({ id: MACHINE_ID, isShared: true,
            access: { role: 'use', accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'owner', displayName: 'Owner' } } });
        storage.setState({ machineListByServerId: { [SERVER_ID]: [machine] }, machineListStatusByServerId: { [SERVER_ID]: 'idle' } });
        const current = snapshot([
            action({ id: 'run', scopes: ['global', 'session'], placementBindings: ['commandPalette', 'primary'] }),
            action({ id: 'compose', placementBindings: ['composer.primary'] }),
            action({ id: 'message', scopes: ['message'], placementBindings: ['message.menu'] }),
        ]);
        let inSession = false;
        let inMessage = false;
        const controller = createPluginContributedActionController({ resolveCurrent: () => ({ ...current,
            host: { ...current.host, sessionId: inSession ? SESSION_ID : undefined,
                currentComposerIntent: () => ({ composer: { kind: 'session', sessionId: SESSION_ID }, revision: 1 }),
                ...(inMessage ? { messageActionReference: { v: 1 as const, sessionId: SESSION_ID,
                    messageId: 'message-a', observedRevision: 'revision-a' } } : {}),
            } }) });
        expect(controller.list({ scope: 'global', placement: 'commandPalette' })).toHaveLength(0);
        inSession = true;
        expect(controller.list({ scope: 'session', placement: 'primary' })).toHaveLength(0);
        expect(controller.list({ scope: 'session', placement: 'composer.primary' })).toHaveLength(1);
        inMessage = true;
        expect(controller.list({ scope: 'message', placement: 'message.menu' })).toHaveLength(1);
        inSession = false;
        storage.setState({ machineListByServerId: { [SERVER_ID]: [{ ...machine, access: { ...machine.access!, role: 'manage' } }] } });
        expect(controller.list({ scope: 'global', placement: 'commandPalette' })).toHaveLength(1);
    });
    it('addresses the reload-17 flower picker by its public Action identity while retaining the Machine draft', async () => {
        const machineId = 'ffd72b3e-40ca-4644-9bd2-46753a01d8cb';
        const base = snapshot([action({ id: 'change', scopes: ['global', 'machine'],
            placementBindings: ['commandPalette'],
            inputSchema: { type: 'object', properties: { flower: { type: 'string', enum: ['marigold', 'rose'] } },
                required: ['flower'], additionalProperties: false },
            inputHints: { fields: [{ path: 'flower', title: 'Flower', widget: 'select', required: true,
                inputType: { pluginId: 'qa.qar90s-r8', localId: 'flower' } }] },
        })], { pluginId: 'qa.qar90s-r8' });
        const current = { ...base, host: { ...base.host, machineId, sessionId: null } };
        const previous = storage.getState();
        onTestFinished(() => storage.setState(previous));
        storage.setState({ machineListByServerId: { [SERVER_ID]: [createHydratedPlainMachineFixture({ id: machineId, accountId: 'account-a' })] },
            machineListStatusByServerId: { [SERVER_ID]: 'idle' } });
        const controller = createPluginContributedActionController({ resolveCurrent: () => current });
        const descriptor = controller.list({ placement: 'commandPalette', scope: 'global' })[0]!;
        expect(descriptor.qualifiedActionId).toBe('qa.qar90s-r8/change');
        vi.mocked(Modal.show).mockClear();
        const opened = await openPluginContributedAction({ controller, action: descriptor });
        expect(opened.kind).toBe('form');
        if (opened.kind !== 'form') throw new Error('Expected the flower form');
        try {
            const modal = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
            // Replay the captured query using the identity actually supplied to
            // ActionInputFormModal, rather than an invented discovery identity.
            const query = { actionId: modal?.props?.actionId, fieldPath: 'flower', draftInput: { machineId } };
            const projected = current.resolveContributedAction!({ pluginId: 'qa.qar90s-r8', localId: 'change' })!;
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({
                listContributedActionDefinitions: () => [projectedActionToDefinition(projected, null)],
                // The daemon descriptor is the external boundary. Keep the real
                // declaration, identity, and options admission beneath it.
                resolveInputType: async () => ({
                    identity: { pluginId: 'qa.qar90s-r8', localId: 'flower' },
                    occurrenceId: projected.occurrenceId,
                    definition: PluginInputTypeContributionV1Schema.parse({ id: 'flower', title: 'Flower',
                        semantic: 'qa-qar90s-flower', valueSchema: { type: 'string', enum: ['marigold', 'rose'] },
                        picker: 'flower-picker-renderer' }),
                }),
            }));
            expect(await executor.execute('action.options.resolve', query, {
                surface: 'ui', authority: 'present_user',
                serverId: 'srv_niq7wbpMyJviL4EtO5YlTEd0Us0Ou0nN',
                runtimeAccountId: '5e3a0581-6f3d-4e73-bf40-383db0be6c3e',
                externalActionTarget: { kind: 'machine', machineId },
            })).toEqual({
                ok: true, result: { actionId: 'qa.qar90s-r8/actions/change', fieldPath: 'flower',
                    optionsSourceId: null, options: [] },
            });
        } finally {
            opened.form.retire();
        }
    });
});

describe('qualified Session row Action binding', () => {
    function rowSnapshot(inputHints?: PluginProjectionAction['inputHints']) {
        const current = snapshot([action({ id: 'inspect-row', placementBindings: ['rowAction', 'contextMenu'],
            ...(inputHints ? { inputHints } : {}),
            inputSchema: { type: 'object', properties: { sessionId: { type: 'string' }, note: { type: 'string' } },
                required: ['sessionId'], additionalProperties: false },
        })]);
        const raw = current.resolveContributedAction!({ pluginId: 'acme.channels', localId: 'inspect-row' });
        if (!raw) throw new Error('missing_row_action_fixture');
        const projected = { ...raw, sessionTarget: { field: 'sessionId', cardinality: 'one' as const } };
        return { ...current, host: { ...current.host, sessionRow: true as const }, resolveContributedAction: () => projected };
    }

    it('binds a direct row Action to the declared exact Session through ordinary dispatch', async () => {
        const current = rowSnapshot();
        const dispatch = vi.fn(async (): Promise<PluginSurfaceActionDispatchOutcome> => ({ ok: true, result: null }));
        const controller = createPluginContributedActionController({ resolveCurrent: () => current, dispatch });
        const entry = controller.list({ placement: 'rowAction', scope: 'session' })[0];
        expect(entry).toBeDefined();
        expect(await controller.open(entry!)).toMatchObject({ kind: 'direct', outcome: { ok: true } });
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            input: { sessionId: SESSION_ID },
            contributedAction: expect.objectContaining({ serverId: SERVER_ID, sessionId: SESSION_ID,
                accountLifetime: STABLE_ACCOUNT_LIFETIME }),
            hostAction: expect.objectContaining({ context: expect.objectContaining({
                serverId: SERVER_ID, expectedAccountId: 'account-a', defaultSessionId: SESSION_ID,
            }) }),
        }));
    });

    it('prefills forms for the row and rejects a changed target before dispatch', async () => {
        const current = rowSnapshot({ fields: [{ path: 'note', title: 'Note', widget: 'text' }] });
        const dispatch = vi.fn(async (): Promise<PluginSurfaceActionDispatchOutcome> => ({ ok: true, result: null }));
        const controller = createPluginContributedActionController({ resolveCurrent: () => current, dispatch });
        const opened = await controller.open(controller.list({ placement: 'contextMenu', scope: 'session' })[0]!);
        if (opened.kind !== 'form') throw new Error('expected_row_form');
        // The Action's typed execution realm reaches the form so its refusal copy names the right place.
        expect(opened.action.executionTarget).toBe('daemon');
        expect(opened.form.presentation.executionTarget).toBe('daemon');
        expect(opened.form.getInput()).toMatchObject({ sessionId: SESSION_ID });
        opened.form.replaceInput({ sessionId: 'another-session', note: 'Review' });
        expect(await opened.form.submit()).toMatchObject({ kind: 'unavailable', reason: 'invalid_input' });
        expect(dispatch).not.toHaveBeenCalled();
        opened.form.replaceInput({ sessionId: SESSION_ID, note: 'Review' });
        expect(await opened.form.submit()).toMatchObject({ kind: 'settled', outcome: { ok: true } });
        opened.form.retire();
    });

    it('admits neither an unqualified Home nor an Action without a declared Session operand', () => {
        const current = rowSnapshot();
        const unqualified = { ...current, host: { ...current.host, serverId: null } };
        const controller = createPluginContributedActionController({ resolveCurrent: () => unqualified });
        expect(controller.list({ placement: 'rowAction', scope: 'session' })).toEqual([]);
        const noOperandSnapshot = snapshot([action({ id: 'global-operation', placementBindings: ['rowAction'] })]);
        const noOperand = { ...noOperandSnapshot, host: { ...noOperandSnapshot.host, sessionRow: true as const } };
        expect(createPluginContributedActionController({ resolveCurrent: () => noOperand })
            .list({ placement: 'rowAction', scope: 'session' })).toEqual([]);
    });

    it('keeps a Session reference borrowing row placement distinct from list-row intent', async () => {
        const current = snapshot([action({ id: 'reference-form', placementBindings: ['rowAction'],
            inputHints: { fields: [{ path: 'note', title: 'Note', widget: 'text' }] } })]);
        const controller = createPluginContributedActionController({ resolveCurrent: () => current });
        const opened = await controller.openSessionReference({ pluginId: 'acme.channels', localId: 'reference-form' });
        expect(opened, JSON.stringify(opened)).toMatchObject({ kind: 'form' });
        if (opened.kind !== 'form') throw new Error('Expected the Session reference form');
        opened.form.replaceInput({ note: 'keep the reference draft' });
        expect(opened.form.isRetired()).toBe(false);
        expect(opened.form.getInput()).toEqual({ note: 'keep the reference draft' });
    });
});

const CLIENT_REGISTERED_PLUGIN_ID = 'acme.client-actions';
const CLIENT_REGISTERED_LOCAL_ID = 'refresh-index';
const CLIENT_REGISTERED_TARGET = Object.freeze({
    artifactId: 'client-action-bundle',
    exportName: 'activate',
    platform: 'web' as const,
});
const CLIENT_REGISTERED_EXECUTION_ORIGIN = Object.freeze({
    serverIdentityId: 'srv_client_registered_action',
    materializationRef: Object.freeze({
        pluginId: CLIENT_REGISTERED_PLUGIN_ID,
        machineId: 'machine-client-registered-action',
        materializationId: 'materialization-client-registered-action',
    }),
}) satisfies PluginMachineExecutionOriginV1;
const CLIENT_REGISTERED_HOST_ORIGIN = Object.freeze({
    machineId: CLIENT_REGISTERED_EXECUTION_ORIGIN.materializationRef.machineId,
    serverId: SERVER_ID,
    interactionEnabled: true,
    phase: 'current' as const,
    executionOrigin: CLIENT_REGISTERED_EXECUTION_ORIGIN,
});
const CLIENT_REGISTERED_ARTIFACT_GRAPH = PluginUiArtifactsManifestEntryV2Schema.parse({
    artifactId: CLIENT_REGISTERED_TARGET.artifactId,
    tier: 'reactNative',
    entry: 'react-native/client-action-bundle/entry.cjs.bundle',
    files: [{
        relativePath: 'react-native/client-action-bundle/entry.cjs.bundle',
        digest: 'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
        byteSize: 10,
    }],
    digest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    builtWith: { bundler: 'esbuild', version: '0.27.2' },
    executable: { exports: [CLIENT_REGISTERED_TARGET.exportName] },
    hostUiApiRange: '^1.0.0',
});
const CLIENT_REGISTERED_AUTHORIZATION = Object.freeze({
    generation: Object.freeze({
        targetGeneration: 'client-registered-occurrence',
        desiredGeneration: 'client-registered-occurrence',
        appliedGeneration: 'client-registered-occurrence',
    }),
    resourceSelections: Object.freeze([]),
    scopedGrants: Object.freeze([]),
    serviceAvailability: Object.freeze([]),
    operatingSystemAuthorization: Object.freeze([]),
});

function clientRegisteredCacheIdentity(): PluginReactNativeBundleCacheIdentity {
    return Object.freeze({
        pluginId: CLIENT_REGISTERED_PLUGIN_ID,
        contributionId: CLIENT_REGISTERED_LOCAL_ID,
        artifactId: CLIENT_REGISTERED_TARGET.artifactId,
        artifactDigest: CLIENT_REGISTERED_ARTIFACT_GRAPH.digest,
        hostAppVersion: '2.0.0',
        hostUiApiVersion: '1.0.0',
        reactVersion: '19.0.0',
        reactNativeVersion: '0.83.4',
        platform: CLIENT_REGISTERED_TARGET.platform,
        channel: 'internal',
        nativeCapabilitiesDigest: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        projectionGeneration: GENERATION,
    });
}

/**
 * The allow side of `hasCurrentClientActionRegistration`. Refusal alone cannot
 * tell "this client Action has not registered yet" apart from "client Actions
 * are never presented", so this fixture commits a real registration through the
 * production projection, cache and executable composition the gate reads.
 */
function createRegisteredClientActionFixture(
    handler: PluginClientActionHandler,
    presentation: Pick<PluginProjectedActionV2, 'scopes' | 'placementBindings'> = {
        scopes: ['global'],
        placementBindings: ['commandPalette'],
    },
) {
    // The Action's declared input schema is answered by the per-Action read.
    actionInputSchemas.set(actionSchemaKey(CLIENT_REGISTERED_LOCAL_ID, 'client-registered-occurrence'), {});
    const projectedAction = Object.freeze({
        ...PluginProjectedActionV2Schema.parse({
            id: CLIENT_REGISTERED_LOCAL_ID,
            pluginId: CLIENT_REGISTERED_PLUGIN_ID,
            occurrenceId: 'client-registered-occurrence',
            title: 'Refresh index',
            scopes: presentation.scopes,
            surfaces: ['ui'],
            placementBindings: presentation.placementBindings,
            execution: {
                target: 'client',
                client: {
                    artifactId: CLIENT_REGISTERED_TARGET.artifactId,
                    exportName: CLIENT_REGISTERED_TARGET.exportName,
                },
                platforms: [CLIENT_REGISTERED_TARGET.platform],
            },
            executionOrigin: CLIENT_REGISTERED_EXECUTION_ORIGIN,
            priority: 0,
            dangerLevel: 'safe',
            available: true,
            authorization: CLIENT_REGISTERED_AUTHORIZATION,
        }),
        [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: CLIENT_REGISTERED_HOST_ORIGIN,
    });
    const cacheIdentity = clientRegisteredCacheIdentity();
    const bundleId = `reactNativeBundle:${CLIENT_REGISTERED_PLUGIN_ID}:${CLIENT_REGISTERED_LOCAL_ID}`;
    const projection = Object.freeze({
        ...EMPTY_PLUGIN_UI_PROJECTION,
        generation: GENERATION,
        installedPackagesById: Object.freeze({
            [CLIENT_REGISTERED_PLUGIN_ID]: PluginProjectionInstalledPackageV2Schema.parse({
                id: CLIENT_REGISTERED_PLUGIN_ID,
                displayName: 'Client Actions',
                version: '1.2.3',
                enabled: true,
                source: { kind: 'localPath', locator: CLIENT_REGISTERED_PLUGIN_ID },
            }),
        }),
        actionsById: Object.freeze({
            [`${CLIENT_REGISTERED_PLUGIN_ID}/${CLIENT_REGISTERED_LOCAL_ID}`]: projectedAction,
        }),
        reactNativeBundlesById: Object.freeze({
            [bundleId]: Object.freeze({
                id: bundleId,
                pluginId: CLIENT_REGISTERED_PLUGIN_ID,
                contributionKind: 'reactNativeBundle' as const,
                contributionId: CLIENT_REGISTERED_LOCAL_ID,
                generatedOwnerKind: 'clientContribution' as const,
                artifactGraph: CLIENT_REGISTERED_ARTIFACT_GRAPH,
                runtime: Object.freeze({
                    decision: Object.freeze({ state: 'load' }),
                    loadPolicy: Object.freeze({ source: 'installedArtifact' }),
                    cacheIdentity: Object.freeze({ artifactDigest: cacheIdentity.artifactDigest }),
                }),
                [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: CLIENT_REGISTERED_HOST_ORIGIN,
            }),
        }),
    }) satisfies PluginUiProjectionModel;
    const resolved = resolveProjectedPluginUiClientExecutables({
        actionProjection: Object.freeze({ projection }),
        platform: CLIENT_REGISTERED_TARGET.platform,
    });
    const executable = resolved[0];
    if (!executable || resolved.length !== 1) {
        throw new Error('client Action fixture did not resolve through the production projection');
    }
    const cache = createPluginReactNativeBundleCache();
    cache.putInstalledArtifact({
        identity: executable.cacheIdentity,
        bytes: new Uint8Array([47, 47, 32, 99, 108, 105, 101, 110, 116]),
        format: 'plainJs',
    });
    const activate = vi.fn((api: PluginClientApi) => {
        api.actions.register(CLIENT_REGISTERED_LOCAL_ID, handler);
    });
    const backend: PluginReactNativeLoaderBackend = Object.freeze({
        backendId: 'commonJs',
        available: true,
        loadInstalledBundle: vi.fn(async () => activate as PluginReactNativeExecutableExport),
    });
    return Object.freeze({
        action: projectedAction as PluginProjectedActionV2,
        projection,
        composition: getInstalledPluginUiClientExecutableComposition(),
        activation: Object.freeze({
            pluginId: executable.pluginId,
            occurrenceId: executable.occurrenceId,
            hostUiApiRange: executable.hostUiApiRange,
            ...(executable.pluginVersion === undefined ? {} : { pluginVersion: executable.pluginVersion }),
            contributes: executable.contributes,
            target: executable.target,
            executionOrigin: executable.executionOrigin,
            cache,
            identity: executable.cacheIdentity,
            moduleReference: executable.moduleReference,
            backend,
            authority: executable.authority,
            isCurrent: () => true,
        }),
    });
}

describe('plugin contributed Action controller', () => {
    it.each(['open', 'exact'] as const)('loads only selected Action copy before materializing its %s form', async mode => {
        const previousLanguage = getPreferredLanguage();
        await preloadTranslationsForSettings('fr');
        setPreferredLanguageFromSettings('fr');
        const projection: PluginUiProjectionModel = { ...EMPTY_PLUGIN_UI_PROJECTION, translationsByPluginId: {
            'acme.channels': { id: 'translations:acme.channels', pluginId: 'acme.channels', contributionKind: 'translations',
                locales: ['en', 'fr', 'de'], resourceIdsByLocale: { en: 'copy-en', fr: 'copy-fr', de: 'copy-de' } },
        } };
        const signals: AbortSignal[] = [];
        const reads: string[] = [];
        const runtime = createPluginUiTranslationRuntime({ projection: EMPTY_PLUGIN_UI_PROJECTION,
            readResourceBytes: async (_projection, pluginId, resourceId, signal) => {
                reads.push(`${pluginId}:${resourceId}`); signals.push(signal);
                return new TextEncoder().encode(JSON.stringify(resourceId === 'copy-fr'
                    ? { title: 'Publier', prompt: 'Quel message ?' } : { title: 'Publish', prompt: 'Which message?' }));
            } });
        const unpublish = publishCommittedAppShellPluginUiProjection(() => EMPTY_PLUGIN_UI_PROJECTION, undefined, undefined, runtime);
        try {
            const current = snapshot([action({ id: 'publish', surfaces: ['ui', 'plugin'],
                localizedPresentation: { title: { key: 'title', fallback: 'Publish' },
                    inputHints: { fields: [{ path: 'message', title: 'Message', prompt: { key: 'prompt', fallback: 'Which message?' }, widget: 'text' }] } },
                inputHints: { fields: [{ path: 'message', title: 'Message', widget: 'text' }] },
            })], { pluginUiProjection: projection });
            const controller = createPluginContributedActionController({ resolveCurrent: () => current });
            const selected = mode === 'open' ? await controller.open(controller.list({ placement: 'primary', scope: 'session' })[0]!)
                : await controller.selectExactBoundActionInput({ action: { pluginId: 'acme.channels', localId: 'publish' }, expectedOccurrenceId: 'contributor-generation-a' });
            expect(selected.kind).toBe('form');
            if (selected.kind !== 'form') throw new Error('Expected selected form');
            expect(selected.form.presentation).toMatchObject({ title: 'Publier', inputHints: { fields: [{ prompt: 'Quel message ?' }] } });
            expect(reads.sort()).toEqual(['acme.channels:copy-en', 'acme.channels:copy-fr']);
            expect(signals.every(signal => signal.aborted)).toBe(true);
            selected.form.cancel();
        } finally { unpublish(); runtime.dispose(); setPreferredLanguageFromSettings(previousLanguage); }
    });

    it('refuses a form when its Action source is replaced while locale bytes are pending', async () => {
        const projection: PluginUiProjectionModel = { ...EMPTY_PLUGIN_UI_PROJECTION, translationsByPluginId: {
            'acme.channels': { id: 'translations:acme.channels', pluginId: 'acme.channels', contributionKind: 'translations',
                locales: ['en'], resourceIdsByLocale: { en: 'copy-en' } },
        } };
        const finish: (() => void)[] = [];
        const runtime = createPluginUiTranslationRuntime({ projection: EMPTY_PLUGIN_UI_PROJECTION,
            readResourceBytes: async () => new Promise(resolve => finish.push(() => resolve(new TextEncoder().encode('{"title":"Old copy"}')))) });
        const unpublish = publishCommittedAppShellPluginUiProjection(() => EMPTY_PLUGIN_UI_PROJECTION, undefined, undefined, runtime);
        try {
            let current = snapshot([action({ id: 'publish', surfaces: ['plugin'], localizedPresentation: {
                title: { key: 'title', fallback: 'Publish' }, inputHints: { fields: [{ path: 'message', title: 'Message', widget: 'text' }] },
            }, inputHints: { fields: [{ path: 'message', title: 'Message', widget: 'text' }] } })], { pluginUiProjection: projection });
            const controller = createPluginContributedActionController({ resolveCurrent: () => current });
            const pending = controller.selectExactBoundActionInput({ action: { pluginId: 'acme.channels', localId: 'publish' }, expectedOccurrenceId: 'contributor-generation-a' });
            expect(finish).toHaveLength(1);
            current = snapshot([action({ id: 'publish', occurrenceId: 'replacement', surfaces: ['plugin'] })], { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION });
            finish.forEach(resolve => resolve());
            await expect(pending).resolves.toEqual({ kind: 'unavailable', reason: 'action_not_found' });
        } finally { unpublish(); runtime.dispose(); }
    });

    it('uses the visible presentation resolver carried by the current snapshot', () => {
        const projection: PluginUiProjectionModel = { ...EMPTY_PLUGIN_UI_PROJECTION, translationsByPluginId: {
            'acme.channels': { id: 'translations:acme.channels', pluginId: 'acme.channels', contributionKind: 'translations',
                locales: ['fr'], bundles: { fr: { title: 'Publier', prompt: 'Quel message ?' } } },
        } };
        const current = { ...snapshot([action({ id: 'publish', localizedPresentation: {
            title: { key: 'title', fallback: 'Publish' },
            inputHints: { fields: [{ path: 'message', title: 'Message', prompt: { key: 'prompt', fallback: 'Which message?' }, widget: 'text' }] },
        } })]), localize: createPluginLocalizedTextResolver({ projection, locale: 'fr' }) };
        const controller = createPluginContributedActionController({ resolveCurrent: () => current });
        expect(controller.list({ placement: 'primary', scope: 'session' })).toMatchObject([{
            title: 'Publier', inputHints: { fields: [{ prompt: 'Quel message ?' }] },
        }]);
    });

    it('selects JSON input for an exact Action with no declared input schema', async () => {
        const declared = action({ id: 'unconstrained', inputHints: null, scopes: ['settings'], surfaces: ['plugin'], placementBindings: [] });
        machineRpcWithServerScopeMock.mockImplementation(async () => ({ ok: true }));
        const controller = createPluginContributedActionController({ resolveCurrent: () => snapshot([declared]) });
        await expect(controller.selectExactBoundActionInput({
            action: { pluginId: 'acme.channels', localId: declared.id },
            expectedOccurrenceId: 'contributor-generation-a',
            draft: { note: 'kept' },
        })).resolves.toEqual({ kind: 'direct', result: { kind: 'submitted', input: { note: 'kept' },
            action: { pluginId: 'acme.channels', localId: declared.id }, connectedAccount: { kind: 'none' },
            presentation: { connectedAccountLabel: null } } });
    });

    it.each([
        { definitionsKey: 'definitions', hinted: true },
        { definitionsKey: '$defs', hinted: true },
        { definitionsKey: 'definitions', hinted: false },
        { definitionsKey: '$defs', hinted: false },
    ] as const)('selects a form with parent $definitionsKey references in a hinted=$hinted draft', async ({ definitionsKey, hinted }) => {
        const declared = action({
            id: 'prepare-workspace', scopes: ['settings'], surfaces: ['plugin'], placementBindings: [],
            inputSchema: {
                type: 'object',
                properties: {
                    repository: { $ref: `#/${definitionsKey}/repository` },
                    directory: { type: 'string' },
                },
                [definitionsKey]: { repository: { type: 'string', minLength: 1 } },
                required: ['repository', 'directory'], additionalProperties: false,
            },
            inputHints: { fields: [
                ...(hinted ? [{ path: 'repository', title: 'Repository', widget: 'text' as const }] : []),
                { path: 'directory', title: 'Directory', widget: 'text' },
            ] },
        });
        const controller = createPluginContributedActionController({ resolveCurrent: () => snapshot([declared]) });
        const request = {
            action: { pluginId: 'acme.channels', localId: declared.id },
            expectedOccurrenceId: 'contributor-generation-a',
            ...(!hinted ? { allowSchemaDeclaredDraftFields: true as const } : {}),
        };

        const selected = await controller.selectExactBoundActionInput({ ...request, draft: { repository: 'happier-dev/triage-qa-sandbox' } });
        expect(selected.kind).toBe('form');
        if (selected.kind !== 'form') throw new Error('expected selection form');
        expect(selected.form.getInput()).toEqual({ repository: 'happier-dev/triage-qa-sandbox' });
        await expect(controller.selectExactBoundActionInput({ ...request, draft: { repository: '' } }))
            .resolves.toEqual({ kind: 'unavailable', reason: 'invalid_draft' });
    });

    it('preserves a schema-valid host-filled draft for an exact no-form Action', async () => {
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({
                id: 'automation/history-gap-reset',
                scopes: ['settings'],
                surfaces: ['plugin'],
                placementBindings: [],
                inputSchema: {
                    type: 'object',
                    properties: {
                        automationId: { type: 'string', minLength: 1 },
                        templateVersion: { type: 'integer', minimum: 0 },
                        sourceSelectorId: { type: 'string', minLength: 1 },
                    },
                    required: ['automationId', 'templateVersion', 'sourceSelectorId'],
                    additionalProperties: false,
                },
                inputHints: null,
            })]),
        });

        await expect(controller.selectExactBoundActionInput({
            action: { pluginId: 'acme.channels', localId: 'automation/history-gap-reset' },
            expectedOccurrenceId: 'contributor-generation-a',
            draft: {
                automationId: 'automation-a',
                templateVersion: 3,
                sourceSelectorId: 'source-a',
            },
        })).resolves.toEqual({
            kind: 'direct',
            result: {
                kind: 'submitted',
                action: { pluginId: 'acme.channels', localId: 'automation/history-gap-reset' },
                input: {
                    automationId: 'automation-a',
                    templateVersion: 3,
                    sourceSelectorId: 'source-a',
                },
                connectedAccount: { kind: 'none' },
                presentation: { connectedAccountLabel: null },
            },
        });
        // The daemon-declared schema, read per Action, still rejects an invalid draft.
        await expect(controller.selectExactBoundActionInput({
            action: { pluginId: 'acme.channels', localId: 'automation/history-gap-reset' },
            expectedOccurrenceId: 'contributor-generation-a',
            draft: { automationId: 'automation-a', templateVersion: -1, sourceSelectorId: 'source-a' },
        })).resolves.toMatchObject({ kind: 'unavailable' });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: MACHINE_ID,
            serverId: SERVER_ID,
            method: RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ,
            payload: {
                machineId: MACHINE_ID,
                expectedOccurrenceId: 'contributor-generation-a',
                qualifiedActionId: 'acme.channels/automation/history-gap-reset',
            },
        }));
    });

    it('selects one placementless plugin Action without dispatch and separates its Account ref', async () => {
        const account = {
            service: { pluginId: 'com.acme.accounts', localId: 'github' },
            accountId: 'account-a',
        };
        const dispatch = vi.fn();
        const controller = createPluginContributedActionController({
            resolveCurrent: () => {
                const current = snapshot([action({
                id: 'connection/prepare-v1',
                scopes: ['settings'],
                surfaces: ['plugin'],
                placementBindings: [],
                inputSchema: {
                    type: 'object',
                    properties: {
                        repository: { type: 'string', minLength: 1 },
                        credentialRef: {
                            type: 'object',
                            properties: {
                                service: {
                                    type: 'object',
                                    properties: {
                                        pluginId: { type: 'string' },
                                        localId: { type: 'string' },
                                    },
                                    required: ['pluginId', 'localId'],
                                    additionalProperties: false,
                                },
                                accountId: { type: 'string' },
                            },
                            required: ['service', 'accountId'],
                            additionalProperties: false,
                        },
                    },
                    required: ['repository', 'credentialRef'],
                    additionalProperties: false,
                },
                inputHints: {
                    fields: [
                        { path: 'repository', title: 'Repository', widget: 'text', required: true },
                        {
                            path: 'credentialRef',
                            title: 'Account',
                            widget: 'select',
                            connectedAccountOptions: true,
                            required: true,
                        },
                    ],
                },
                })]);
                return {
                    ...current,
                    host: { ...current.host, machineDisplayName: 'Development Mac' },
                };
            },
            dispatch,
            resolveConnectedAccountOptions: vi.fn().mockResolvedValue({
                supported: true,
                result: { ok: true, options: [{ value: account, label: 'Work' }] },
            }),
        });

        const operation = targetedOperation();
        const selected = await controller.selectActionInput(selectionRequest(
            operation,
            { repository: 'happier-dev/happier' },
        ));
        if (selected.kind !== 'form') throw new Error('expected selection form');
        // The only account there is comes chosen; the draft kept it separate from the input.
        expect(selected.form.getInput()).toEqual({ repository: 'happier-dev/happier', credentialRef: account });
        await expect(selected.form.submit()).resolves.toMatchObject({
            kind: 'settled',
            outcome: { ok: true },
        });
        await expect(selected.result).resolves.toEqual({
            kind: 'submitted',
            action: { pluginId: 'acme.channels', localId: 'connection/prepare-v1' },
            input: { repository: 'happier-dev/happier' },
            selection: {
                target: {
                    pluginId: TARGET_PLUGIN_ID,
                    sourceCustody: TARGET_SOURCE_CUSTODY,
                },
                point: TARGET_POINT,
                contributor: {
                    pluginId: operation.contributor.pluginId,
                    contributionId: operation.contributor.contributionId,
                    sourceCustody: operation.contributor.sourceCustody,
                },
            },
            connectedAccount: {
                kind: 'selected',
                fieldPath: 'credentialRef',
                ref: account,
            },
            presentation: {
                connectedAccountLabel: 'Work',
                machineDisplayName: 'Development Mac',
            },
        });
        const settlement = await selected.result;
        if (settlement.kind !== 'submitted') throw new Error('expected submitted selection');
        expect(reconstructPluginUiSelectedActionInput(settlement)).toEqual({
            repository: 'happier-dev/happier',
            credentialRef: account,
        });
        expect(dispatch).not.toHaveBeenCalled();
    });

    it.each(['form', 'draft', 'Event form', 'personal share'] as const)('carries a brokered Connected Account from an exact %s to the Action input', async (entry) => {
        const personalShare = entry === 'personal share';
        const teamAccount = {
            teamId: personalShare ? null : 'team-a',
            selection: { source: 'team_resource', resourceId: 'github-resource-a', deliveryMode: 'brokered' },
        } as const;
        const repository = 'happier-dev/happier';
        const input = { repository, credentialRef: teamAccount };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({
                id: 'connection/prepare-v1', scopes: ['settings'], surfaces: ['plugin'], placementBindings: [],
                inputSchema: {
                    type: 'object',
                    properties: {
                        repository: { type: 'string' },
                        credentialRef: connectedAccountActionFormSelectionV1JsonSchema(),
                    },
                    required: ['repository', 'credentialRef'], additionalProperties: false,
                },
                inputHints: { fields: [
                    { path: 'repository', title: 'Repository', widget: 'text', required: true },
                    { path: 'credentialRef', title: 'Account', widget: 'select', connectedAccountOptions: true, required: true },
                ] },
            })]),
            resolveConnectedAccountOptions: vi.fn().mockResolvedValue({
                supported: true,
                result: DaemonPluginActionFormConnectedAccountOptionsResolveResponseSchema.parse({
                    ok: true, options: [{ value: teamAccount, label: 'Shared GitHub',
                        ...(personalShare ? { sourceOwnerDisplayName: 'Ada' } : {}),
                    }],
                }),
            }),
        });

        const operation = targetedOperation();
        const selected = entry === 'Event form'
            ? await controller.selectExactBoundActionInput({
                action: operation.action,
                expectedOccurrenceId: operation.contributor.occurrenceId,
                draft: { repository },
            })
            : await controller.selectActionInput(selectionRequest(operation, entry === 'draft' ? input : { repository }));
        if (entry !== 'draft') {
            if (selected.kind !== 'form') throw new Error('expected selection form');
            selected.form.replaceInput(input);
            if (personalShare) {
                const screen = await renderScreen(React.createElement(ActionInputFormModal, {
                    form: selected.form, onClose: vi.fn(), setChrome: vi.fn(),
                }));
                expect(screen.getTextContent()).toContain('Shared by Ada');
            }
            await expect(selected.form.submit()).resolves.toMatchObject({ kind: 'settled', outcome: { ok: true } });
        } else {
            expect(selected).toMatchObject({ kind: 'direct' });
        }
        if (selected.kind !== 'form' && selected.kind !== 'direct') throw new Error('expected exact selection');
        const result = await selected.result;
        const settlement = entry === 'Event form' ? result : PluginUiSelectActionInputResultV1Schema.parse(result);
        expect(settlement).toMatchObject({ kind: 'submitted', presentation: {
            connectedAccountLabel: personalShare ? 'Shared GitHub · Shared by Ada' : 'Shared GitHub',
        } });
        if (settlement.kind !== 'submitted') throw new Error('expected submitted selection');
        expect(reconstructPluginUiSelectedActionInput(settlement)).toEqual(input);
    });

    /**
     * Owner GO (AGENT-ACTIONS-UI-1107, account carriage): a draft that already names the source's bound account for
     * an account-only form settles with no form, exactly as the form would; any other account is refused.
     */
    describe('a complete account-only draft', () => {
        const bound = { service: { pluginId: 'com.acme.accounts', localId: 'github' }, accountId: 'account-a' };
        const other = { service: { pluginId: 'com.acme.accounts', localId: 'github' }, accountId: 'account-b' };
        const accountOnlyController = () => createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({
                id: 'connection/prepare-v1', scopes: ['settings'], surfaces: ['plugin'], placementBindings: [],
                inputSchema: { type: 'object', properties: {
                    repository: { type: 'string', minLength: 1 },
                    credentialRef: { type: 'object', properties: {
                        service: { type: 'object', properties: { pluginId: { type: 'string' }, localId: { type: 'string' } },
                            required: ['pluginId', 'localId'], additionalProperties: false },
                        accountId: { type: 'string' },
                    }, required: ['service', 'accountId'], additionalProperties: false },
                }, required: ['repository', 'credentialRef'], additionalProperties: false },
                inputHints: { fields: [{ path: 'credentialRef', title: 'Account', widget: 'select', connectedAccountOptions: true, required: true }] },
            })]),
            dispatch: vi.fn(),
            resolveConnectedAccountOptions: vi.fn().mockResolvedValue({ supported: true, result: { ok: true, options: [{ value: bound, label: 'Work' }] } }),
        });

        it('settles the bound account with no form as the selected Connected Account', async () => {
            const operation = targetedOperation();
            const selected = await accountOnlyController().selectActionInput(selectionRequest(operation,
                { repository: 'happier-dev/happier', credentialRef: bound }));
            expect(selected).toMatchObject({ kind: 'direct', result: {
                kind: 'submitted',
                action: { pluginId: 'acme.channels', localId: 'connection/prepare-v1' },
                input: { repository: 'happier-dev/happier' },
                connectedAccount: { kind: 'selected', fieldPath: 'credentialRef', ref: bound },
                presentation: { connectedAccountLabel: 'Work' },
            } });
            if (selected.kind !== 'direct' || selected.result.kind !== 'submitted') throw new Error('expected direct selection');
            expect(reconstructPluginUiSelectedActionInput(selected.result)).toEqual({ repository: 'happier-dev/happier', credentialRef: bound });
        });

        it('refuses a draft naming an account that is not one of the person\'s connected accounts', async () => {
            await expect(accountOnlyController().selectActionInput(selectionRequest(targetedOperation(),
                { repository: 'happier-dev/happier', credentialRef: other })))
                .resolves.toEqual({ kind: 'unavailable', reason: 'invalid_draft' });
        });

        it('settles a draft whose schema lets it say outright that it needs no account', async () => {
            const draft = { credentialRef: null, homeInstallation: { applicationId: '100' } };
            const controller = createPluginContributedActionController({
                resolveCurrent: () => snapshot([action({ id: 'connection/prepare-v1', surfaces: ['plugin'], scopes: ['settings'], placementBindings: [],
                    inputSchema: { type: 'object', properties: {
                        credentialRef: { anyOf: [{ type: 'object' }, { type: 'null' }] },
                        homeInstallation: { type: 'object', properties: { applicationId: { type: 'string' } }, required: ['applicationId'], additionalProperties: false },
                    }, required: ['credentialRef'], additionalProperties: false },
                    inputHints: { fields: [{ path: 'credentialRef', title: 'Account', widget: 'select', connectedAccountOptions: true, required: true }] },
                })]), dispatch: vi.fn(),
                resolveConnectedAccountOptions: vi.fn().mockResolvedValue({ supported: true, result: { ok: true, options: [{ value: bound, label: 'Work' }] } }),
            });
            const selected = await controller.selectActionInput(selectionRequest(targetedOperation(), draft));
            expect(selected).toMatchObject({ kind: 'direct', result: { kind: 'submitted', input: draft, connectedAccount: { kind: 'none' } } });
            if (selected.kind !== 'direct' || selected.result.kind !== 'submitted') throw new Error('expected direct selection');
            expect(reconstructPluginUiSelectedActionInput(selected.result)).toEqual(draft);
        });

        it('settles a native-service binding offered by the same account field with no form and no account', async () => {
            const service = { pluginId: 'com.acme.accounts', localId: 'service' };
            const controller = createPluginContributedActionController({
                resolveCurrent: () => snapshot([action({ id: 'connection/prepare-v1', surfaces: ['plugin'], scopes: ['settings'], placementBindings: [],
                    inputSchema: { type: 'object', properties: {
                        repository: { type: 'string', minLength: 1 },
                        nativeService: { type: 'object', properties: { pluginId: { type: 'string' }, localId: { type: 'string' } },
                            required: ['pluginId', 'localId'], additionalProperties: false },
                    }, required: ['repository', 'nativeService'], additionalProperties: false },
                    inputHints: { fields: [{ path: 'credentialRef', title: 'Account', widget: 'select', connectedAccountOptions: true }] },
                })]), dispatch: vi.fn(),
                resolveConnectedAccountOptions: vi.fn().mockResolvedValue({ supported: true, result: {
                    ok: true, options: [{ value: service, label: 'gh', nativeServicePath: 'nativeService' }] } }),
            });
            await expect(controller.selectActionInput(selectionRequest(targetedOperation(),
                { repository: 'happier-dev/happier', nativeService: service }))).resolves.toMatchObject({ kind: 'direct', result: {
                kind: 'submitted', input: { repository: 'happier-dev/happier', nativeService: service }, connectedAccount: { kind: 'none' },
            } });
        });
    });

    it('reconstructs only the host-selected Connected Account field and rejects tampered or colliding selections', () => {
        const account = {
            service: { pluginId: 'acme.github', localId: 'github' },
            accountId: 'account-a',
        } as const;
        const submitted = {
            kind: 'submitted' as const,
            action: { pluginId: 'acme.channels', localId: 'connection/prepare-v1' },
            input: { repository: 'happier-dev/happier' },
            connectedAccount: {
                kind: 'selected' as const,
            fieldPath: 'credentialRef',
                ref: account,
            },
        };
        expect(reconstructPluginUiSelectedActionInput(submitted)).toEqual({
            repository: 'happier-dev/happier',
            credentialRef: account,
        });
        expect(reconstructPluginUiSelectedActionInput({
            ...submitted,
            input: { credentialRef: account },
        })).toBeNull();
        expect(reconstructPluginUiSelectedActionInput({
            ...submitted,
            connectedAccount: {
                ...submitted.connectedAccount,
                fieldPath: 'credentialRef..nested',
            },
        })).toBeNull();
    });

    it('selects the exact Machine operation when its descriptor parent belongs to an Account occurrence', async () => {
        const operation = targetedOperation({ localId: 'setup', occurrenceId: 'machine-source-current' });
        const selected = action({ id: 'setup', occurrenceId: operation.contributor.occurrenceId,
            surfaces: ['plugin'], scopes: ['settings'], placementBindings: [] });
        const projected = targetedContributions(operation);
        const current = { ...projected, points: projected.points.map(point => ({ ...point,
            protocols: point.protocols.map(protocol => ({ ...protocol,
                contributions: protocol.contributions.map(contribution => ({ ...contribution, contributor: {
                    ...contribution.contributor, occurrenceId: 'account-source-current', sourceCustody: {
                        kind: 'account_release' as const, pluginId: operation.contributor.pluginId,
                        version: '1.0.0', archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    },
                } })),
            })),
        })) };
        const controller = createPluginContributedActionController({ resolveCurrent: () => snapshot([selected], { targeted: current }) });
        await expect(controller.selectActionInput(selectionRequest(operation))).resolves.toMatchObject({
            kind: 'direct', result: { action: operation.action, selection: { contributor: {
                pluginId: operation.contributor.pluginId, sourceCustody: operation.contributor.sourceCustody,
            } } },
        });
        await expect(controller.selectActionInput(selectionRequest({ ...operation, contributor: {
            ...operation.contributor, occurrenceId: 'replacement-operation',
        } }))).resolves.toEqual({ kind: 'unavailable', reason: 'action_not_found' });
    });

    it('uses exact mounted target membership instead of globally scanning matching local Action ids', async () => {
        const operation = targetedOperation({
            pluginId: 'acme.selected',
            localId: 'setup',
            occurrenceId: 'selected-generation-a',
        });
        const selected = action({
            id: 'setup',
            occurrenceId: 'selected-generation-a',
            scopes: ['settings'],
            surfaces: ['plugin'],
            placementBindings: [],
            inputSchema: null,
            inputHints: null,
        });
        const projection = {
            'acme.selected': plugin({
                pluginId: 'acme.selected',
                immutableGenerationId: 'selected-generation-a',
                actions: [selected],
            }),
            'acme.other': plugin({ pluginId: 'acme.other', actions: [selected] }),
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => ({
                ...snapshot([], { targeted: targetedContributions(operation) }),
                pluginProjectionById: projection,
                resolveContributedAction: (identity) => (
                    identity.pluginId === 'acme.selected' && identity.localId === selected.id
                        ? projectedDaemonAction('acme.selected', selected)
                        : null
                ),
            }),
        });

        await expect(controller.selectActionInput(selectionRequest(operation))).resolves.toEqual({
            kind: 'direct',
            result: {
                kind: 'submitted',
                action: { pluginId: 'acme.selected', localId: 'setup' },
                input: {},
                selection: {
                    target: {
                        pluginId: TARGET_PLUGIN_ID,
                        sourceCustody: TARGET_SOURCE_CUSTODY,
                    },
                    point: TARGET_POINT,
                    contributor: {
                        pluginId: operation.contributor.pluginId,
                        contributionId:
                            operation.contributor.contributionId,
                        sourceCustody:
                            operation.contributor.sourceCustody,
                    },
                },
                connectedAccount: { kind: 'none' },
                presentation: {
                    connectedAccountLabel: null,
                    machineDisplayName: null,
                },
            },
        });
    });

    it('returns distinct non-executable selections for same-local-id Actions admitted from different contributors', async () => {
        const alpha = targetedOperation({
            pluginId: 'acme.alpha',
            localId: 'setup',
            occurrenceId: 'alpha-generation-a',
        });
        const beta = targetedOperation({
            pluginId: 'acme.beta',
            localId: 'setup',
            occurrenceId: 'beta-generation-a',
        });
        const alphaSetup = action({
            id: 'setup',
            occurrenceId: 'alpha-generation-a',
            scopes: ['settings'],
            surfaces: ['plugin'],
            placementBindings: [],
            inputSchema: null,
            inputHints: null,
        });
        const betaSetup = action({ ...alphaSetup, occurrenceId: 'beta-generation-a' });
        const current: PluginContributedActionCurrentSnapshot = {
            pluginProjectionById: {
                'acme.alpha': plugin({
                    pluginId: 'acme.alpha',
                    immutableGenerationId: 'alpha-generation-a',
                    actions: [alphaSetup],
                }),
                'acme.beta': plugin({
                    pluginId: 'acme.beta',
                    immutableGenerationId: 'beta-generation-a',
                    actions: [betaSetup],
                }),
            },
            resolveContributedAction: (identity) => (
                identity.pluginId === 'acme.alpha'
                    ? projectedDaemonAction('acme.alpha', alphaSetup)
                    : identity.pluginId === 'acme.beta'
                        ? projectedDaemonAction('acme.beta', betaSetup)
                        : null
            ),
            targetedContributions: {
                target: {
                    pluginId: TARGET_PLUGIN_ID,
                    occurrenceId: TARGET_IMMUTABLE_GENERATION_ID,
                    sourceCustody: TARGET_SOURCE_CUSTODY,
                },
                points: [{
                    pointId: TARGET_POINT.pointId,
                    protocols: [{
                        protocol: TARGET_POINT.protocol,
                        contributions: [
                            {
                                contributor: alpha.contributor,
                                protocol: TARGET_POINT.protocol,
                                operations: [alpha],
                                surfaces: [],
                            },
                            {
                                contributor: beta.contributor,
                                protocol: TARGET_POINT.protocol,
                                operations: [beta],
                                surfaces: [],
                            },
                        ],
                    }],
                }],
            },
            host: snapshot([]).host,
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
        });

        const alphaSelection = await controller.selectActionInput(selectionRequest(alpha));
        const betaSelection = await controller.selectActionInput(selectionRequest(beta));
        expect(alphaSelection).toMatchObject({
            kind: 'direct',
            result: {
                kind: 'submitted',
                action: alpha.action,
                selection: {
                    target: {
                        pluginId: TARGET_PLUGIN_ID,
                        sourceCustody: TARGET_SOURCE_CUSTODY,
                    },
                    point: alpha.point,
                    contributor: {
                        pluginId: alpha.contributor.pluginId,
                        contributionId: alpha.contributor.contributionId,
                        sourceCustody: alpha.contributor.sourceCustody,
                    },
                },
            },
        });
        expect(betaSelection).toMatchObject({
            kind: 'direct',
            result: {
                kind: 'submitted',
                action: beta.action,
                selection: {
                    target: {
                        pluginId: TARGET_PLUGIN_ID,
                        sourceCustody: TARGET_SOURCE_CUSTODY,
                    },
                    point: beta.point,
                    contributor: {
                        pluginId: beta.contributor.pluginId,
                        contributionId: beta.contributor.contributionId,
                        sourceCustody: beta.contributor.sourceCustody,
                    },
                },
            },
        });
        expect(alphaSelection).not.toEqual(betaSelection);
    });

    it('withholds a portable selection when the admitted target or contributor becomes stale before submission', async () => {
        const configure = action({
            id: 'configure-source',
            scopes: ['settings'],
            surfaces: ['plugin'],
            placementBindings: [],
            inputSchema: {
                type: 'object',
                properties: { repository: { type: 'string', minLength: 1 } },
                required: ['repository'],
                additionalProperties: false,
            },
            inputHints: {
                fields: [{ path: 'repository', title: 'Repository', widget: 'text', required: true }],
            },
        });
        const operation = targetedOperation({ localId: 'configure-source' });
        let current = snapshot([configure], { targeted: targetedContributions(operation) });
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
        });

        const selected = await controller.selectActionInput(selectionRequest(operation));
        if (selected.kind !== 'form') throw new Error('expected selection form');
        current = {
            ...current,
            targetedContributions: {
                ...targetedContributions(operation),
                target: {
                    pluginId: TARGET_PLUGIN_ID,
                    occurrenceId: 'target-generation-b',
                    sourceCustody: TARGET_SOURCE_CUSTODY,
                },
            },
        };
        selected.form.replaceInput({ repository: 'happier-dev/happier' });
        await expect(selected.form.submit()).resolves.toEqual({
            kind: 'stale',
            reason: 'action_retired',
        });
        await expect(selected.result).resolves.toEqual({
            kind: 'stale',
            reason: 'action_retired',
        });

        current = {
            ...snapshot([configure], { targeted: targetedContributions(operation) }),
            pluginProjectionById: {
                'acme.channels': plugin({
                    immutableGenerationId: 'contributor-generation-b',
                    actions: [{ ...configure, occurrenceId: 'contributor-generation-b' }],
                }),
            },
        };
        await expect(controller.selectActionInput(selectionRequest(operation))).resolves.toEqual({
            kind: 'stale',
            reason: 'action_retired',
        });
    });

    it('refuses a Machine card with the recorded unreadable-declarations cause while an Account card still opens', async () => {
        const machineSetup = action({ id: 'machine-setup', scopes: ['settings'], surfaces: ['plugin'], placementBindings: [],
            occurrenceId: 'machine-occurrence-a' });
        const accountSetup = action({ id: 'account-setup', scopes: ['settings'], surfaces: ['plugin'], placementBindings: [],
            inputSchema: { type: 'object', properties: { name: { type: 'string' } }, additionalProperties: false },
            inputHints: { fields: [{ path: 'name', title: 'Name', widget: 'text' }] } });
        // The Machine's declarations could not be read, so admission kept the Account custody occurrence.
        const machineCard = targetedOperation({ localId: 'machine-setup', occurrenceId: 'contributor-generation-a' });
        const accountCard = targetedOperation({ localId: 'account-setup' });
        const targeted = targetedContributions(machineCard);
        const admitted: PluginUiTargetedContributionsV1 = { ...targeted, points: [{ ...targeted.points[0]!, protocols: [{
            ...targeted.points[0]!.protocols[0]!, contributions: [{
                ...targeted.points[0]!.protocols[0]!.contributions[0]!, operations: [machineCard, accountCard] }] }] }] };
        const current = { ...snapshot([machineSetup, accountSetup], { targeted: admitted }),
            machineDeclarationReadFailure: { machineId: MACHINE_ID, code: 'plugin_daemon_invalid_response' as const } };
        const controller = createPluginContributedActionController({ resolveCurrent: () => current });

        await expect(controller.selectActionInput(selectionRequest(machineCard))).resolves.toMatchObject({
            kind: 'unavailable',
            failure: { ok: false, code: 'unavailable', reason: 'plugin_daemon_invalid_response',
                diagnostics: ['plugin_daemon_invalid_response'] },
        });
        await expect(controller.selectActionInput(selectionRequest(accountCard))).resolves.toMatchObject({ kind: 'form' });

        const unconfirmed = { ...current, machineDeclarationReadFailure: { machineId: MACHINE_ID, code: 'account_mode_downgrade_unverified' as const } };
        await expect(createPluginContributedActionController({ resolveCurrent: () => unconfirmed })
            .selectActionInput(selectionRequest(machineCard))).resolves.toMatchObject({ kind: 'unavailable',
            failure: { code: 'unavailable', reason: 'account_mode_downgrade_unverified', diagnostics: ['account_mode_downgrade_unverified'] } });

        // Another Machine's unreadable answer never explains this Machine's retired Action.
        const otherMachine = { ...current, machineDeclarationReadFailure: { machineId: 'machine-b', code: 'plugin_daemon_invalid_response' as const } };
        const retiredController = createPluginContributedActionController({ resolveCurrent: () => otherMachine });
        await expect(retiredController.selectActionInput(selectionRequest(machineCard))).resolves.toEqual({
            kind: 'stale', reason: 'action_retired' });
    });

    it('settles an exact stale setup Action as unavailable without invoking or rejoining a same-local-id replacement', async () => {
        const configureSource = action({
            id: 'configure-source',
            occurrenceId: 'alpha-generation-a',
            scopes: ['settings'],
            surfaces: ['plugin'],
            placementBindings: [],
            inputSchema: {
                type: 'object',
                properties: { repository: { type: 'string', minLength: 1 } },
                required: ['repository'],
                additionalProperties: false,
            },
            inputHints: {
                fields: [{ path: 'repository', title: 'Repository', widget: 'text', required: true }],
            },
        });
        let current = {
            ...snapshot([], { targeted: null }),
            pluginProjectionById: {
                'acme.alpha': plugin({
                    pluginId: 'acme.alpha',
                    immutableGenerationId: 'alpha-generation-a',
                    actions: [configureSource],
                }),
                'acme.beta': plugin({
                    pluginId: 'acme.beta',
                    immutableGenerationId: 'beta-generation-a',
                    actions: [configureSource],
                }),
            },
        };
        const dispatch = vi.fn();
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });
        const selected = await controller.selectExactBoundActionInput({
            action: { pluginId: 'acme.alpha', localId: 'configure-source' },
            expectedOccurrenceId: 'alpha-generation-a',
        });
        expect(selected).toMatchObject({ kind: 'form' });
        if (!selected || typeof selected !== 'object' || !('kind' in selected) || selected.kind !== 'form') {
            throw new Error('expected an exact-bound form');
        }

        current = {
            ...current,
            pluginProjectionById: {
                ...current.pluginProjectionById,
                'acme.alpha': plugin({
                    pluginId: 'acme.alpha',
                    immutableGenerationId: 'alpha-generation-b',
                    actions: [action({
                        ...configureSource,
                        occurrenceId: 'alpha-generation-b',
                    })],
                }),
            },
        };
        selected.form.replaceInput({ repository: 'happier-dev/happier' });
        await expect(selected.form.submit()).resolves.toEqual({
            kind: 'stale',
            reason: 'action_retired',
        });
        await expect(selected.result).resolves.toEqual({
            kind: 'unavailable',
            reason: 'action_not_found',
        });
        expect(dispatch).not.toHaveBeenCalled();
        await expect(controller.selectExactBoundActionInput({
            action: { pluginId: 'acme.alpha', localId: 'configure-source' },
            expectedOccurrenceId: 'alpha-generation-a',
        })).resolves.toEqual({
            kind: 'unavailable',
            reason: 'action_not_found',
        });
    });

    it('refuses an exact handle whose point/protocol is not in the mounted snapshot', async () => {
        const operation = targetedOperation({ localId: 'setup' });
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({
                id: 'setup',
                scopes: ['settings'],
                surfaces: ['plugin'],
                placementBindings: [],
                inputSchema: null,
                inputHints: null,
            })]),
        });

        await expect(controller.selectActionInput(selectionRequest({
            ...operation,
            point: { pointId: 'other-point', protocol: { id: 'provider', version: 1 } },
        }))).resolves.toEqual({ kind: 'unavailable', reason: 'action_not_found' });
    });

    it('does not reinterpret a literal host-owned selector as a targeted Action', async () => {
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({
                id: 'setup',
                scopes: ['settings'],
                surfaces: ['plugin'],
                placementBindings: [],
                inputSchema: null,
                inputHints: null,
            })]),
        });

        await expect(controller.selectActionInput({
            hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
        })).resolves.toEqual({ kind: 'unavailable', reason: 'invalid_input' });
    });

    it('fails closed for absent mounted membership, secret-bearing, and invalid Connected Account draft selections', async () => {
        const base = action({
            id: 'setup',
            scopes: ['settings'],
            surfaces: ['plugin'],
            placementBindings: [],
            inputSchema: {
                type: 'object',
                properties: { repository: { type: 'string' } },
                additionalProperties: false,
            },
            inputHints: { fields: [{ path: 'repository', title: 'Repository', widget: 'text' }] },
        });
        const operation = targetedOperation({ localId: 'setup' });
        const make = (actions: readonly PluginProjectionAction[], admitted = operation) => createPluginContributedActionController({
            resolveCurrent: () => ({
                ...snapshot([], { targeted: targetedContributions(admitted) }),
                pluginProjectionById: Object.fromEntries(actions.map((entry, index) => [
                    index === 0 ? operation.action.pluginId : `acme.${index}`,
                    plugin({ pluginId: index === 0 ? operation.action.pluginId : `acme.${index}`, actions: [entry] }),
                ])),
            }),
        });
        await expect(make([base], targetedOperation({
            pluginId: 'acme.absent',
            localId: 'setup',
            occurrenceId: 'absent-generation-a',
        })).selectActionInput(selectionRequest(operation))).resolves.toEqual({ kind: 'unavailable', reason: 'action_not_found' });
        await expect(make([{ ...base, inputHints: { fields: [{ path: 'token', title: 'Token', widget: 'secret' }] } }]).selectActionInput(selectionRequest(operation))).resolves.toEqual({ kind: 'unavailable', reason: 'secret_input_unsupported' });
        const accountField = (path: string) => ({
            path,
            title: path,
            widget: 'select' as const,
            connectedAccountOptions: true as const,
        });
        await expect(make([{ ...base, inputHints: { fields: [accountField('one')] } }]).selectActionInput(selectionRequest(operation, { undeclared: true }))).resolves.toEqual({ kind: 'unavailable', reason: 'invalid_draft' });
        await expect(make([action({ ...base, inputSchema: { type: 'object', properties: {
            repository: { type: 'string' }, unhinted: { type: 'boolean' },
        }, additionalProperties: false } })]).selectActionInput(selectionRequest(operation, { unhinted: true })))
            .resolves.toEqual({ kind: 'unavailable', reason: 'invalid_draft' });
    });

    it('settles a saved-secret input hint only as an exact shared reference even with a permissive Action schema', async () => {
        const operation = targetedOperation({ localId: 'pick-secret' });
        const current = snapshot([action({ id: 'pick-secret', scopes: ['settings'], surfaces: ['plugin'], placementBindings: [],
            inputSchema: { type: 'object', properties: { secret: {} }, required: ['secret'], additionalProperties: false },
            inputHints: { fields: [{ path: 'secret', title: 'Secret', widget: 'select', required: true,
                inputType: { hostType: 'savedSecretReference' } }] },
        })], { targeted: targetedContributions(operation) });
        const controller = createPluginContributedActionController({ resolveCurrent: () => current });
        const selected = await controller.selectActionInput(selectionRequest(operation));
        if (selected.kind !== 'form') throw new Error('Expected the canonical secret-reference form');
        for (const secret of [{ ref: 'person_selects' }, { ref: 'private-id', resourceRevision: 3 },
            { ref: 'happier:shared-secret:v1:resource', resourceRevision: 3, value: 'not-a-reference' }]) {
            selected.form.replaceInput({ secret });
            expect(await selected.form.submit()).toEqual({ kind: 'unavailable', reason: 'invalid_input' });
        }
        const secret = { ref: 'happier:shared-secret:v1:resource', resourceRevision: 3 };
        selected.form.replaceInput({ secret });
        expect(await selected.form.submit()).toMatchObject({ kind: 'settled', outcome: { ok: true } });
        expect(await selected.result).toMatchObject({ kind: 'submitted', input: { secret } });
        const canceled = await controller.selectActionInput(selectionRequest(operation));
        if (canceled.kind !== 'form') throw new Error('Expected a cancelable reference form');
        canceled.form.cancel();
        expect(await canceled.result).toEqual({ kind: 'cancelled' });
    });

    it('does not open a secret-capable form without a captured Account lifetime', async () => {
        const initial = snapshot([action({
            id: 'configure',
            inputHints: {
                fields: [{ path: 'token', title: 'Token', widget: 'secret', required: true }],
            },
        })]);
        const current = {
            ...initial,
            host: { ...initial.host, accountLifetime: null },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected eligible Action');

        await expect(controller.open(entry)).resolves.toEqual({
            kind: 'unavailable',
            reason: 'host_unavailable',
        });
    });

    it('keeps a current secret form open while awaiting user input and retains Account retirement cleanup', async () => {
        vi.useFakeTimers();
        try {
            const account = createAccountLifetimeHarness();
            const current = {
                ...snapshot([action({
                    id: 'configure',
                    inputHints: {
                        fields: [{ path: 'token', title: 'Token', widget: 'secret', required: true }],
                    },
                })]),
                host: {
                    ...snapshot([]).host,
                    accountLifetime: account.lifetime,
                },
            };
            const controller = createPluginContributedActionController({
                resolveCurrent: () => current,
            });
            const [entry] = controller.list({ placement: 'primary', scope: 'session' });
            if (!entry) throw new Error('expected eligible Action');
            const opened = await controller.open(entry);
            if (opened.kind !== 'form') throw new Error('expected form Action');

            opened.form.replaceInput({ token: 'clear-on-account-retirement' });
            account.retire();
            expect(opened.form.getInput()).toEqual({});

            const deadlineAccount = createAccountLifetimeHarness();
            const deadlineCurrent = {
                ...current,
                host: { ...current.host, accountLifetime: deadlineAccount.lifetime },
            };
            const deadlineController = createPluginContributedActionController({
                resolveCurrent: () => deadlineCurrent,
            });
            const [deadlineEntry] = deadlineController.list({ placement: 'primary', scope: 'session' });
            if (!deadlineEntry) throw new Error('expected eligible Action');
            const deadlineOpened = await deadlineController.open(deadlineEntry);
            if (deadlineOpened.kind !== 'form') throw new Error('expected form Action');

            deadlineOpened.form.replaceInput({ token: 'keep-while-filling-form' });
            await vi.advanceTimersByTimeAsync(31_000);
            expect(deadlineOpened.form.isRetired()).toBe(false);
            expect(deadlineOpened.form.getInput()).toEqual({ token: 'keep-while-filling-form' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('enumerates only current UI Actions admitted for the requested semantic placement and scope', () => {
        const current = snapshot([
            action({
                id: 'configure',
                title: 'Configure Channels',
                inputHints: {
                    title: 'Configure Channels',
                    fields: [{ path: 'endpoint', title: 'Endpoint', widget: 'url', required: true }],
                },
            }),
            action({ id: 'refresh', inputHints: { fields: [] } }),
            action({ id: 'settings-only', scopes: ['settings'] }),
            action({ id: 'secondary', placementBindings: ['secondary'] }),
            action({ id: 'unavailable', available: false }),
            action({ id: 'plugin-only', surfaces: ['plugin'] }),
        ]);
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
        });

        expect(controller.list({ placement: 'primary', scope: 'session' })).toEqual([
            expect.objectContaining({
                qualifiedActionId: 'acme.channels/configure',
                identity: { pluginId: 'acme.channels', localId: 'configure' },
                kind: 'form',
            }),
            expect.objectContaining({
                qualifiedActionId: 'acme.channels/refresh',
                kind: 'direct',
            }),
        ]);
    });

    it('reads host admission only for Actions declared for the requested placement and scope', () => {
        const current = snapshot([
            action({ id: 'row', placementBindings: ['rowAction'] }),
            ...Array.from({ length: 12 }, (_, index) => action({ id: `palette-${index}`, placementBindings: ['commandPalette'], scopes: ['global'] })),
            action({ id: 'settings-only', placementBindings: ['rowAction'], scopes: ['settings'] }),
            action({ id: 'plugin-only', placementBindings: ['rowAction'], surfaces: ['plugin'] }),
        ]);
        const admissionReads: string[] = [];
        const controller = createPluginContributedActionController({
            resolveCurrent: (identity) => {
                if (identity) admissionReads.push(identity.localId);
                return current;
            },
        });

        expect(controller.list({ placement: 'rowAction', scope: 'session' }).map((entry) => entry.identity.localId)).toEqual(['row']);
        // Each Action outside the selector is rejected from its own declaration before any per-Action host read.
        expect(admissionReads).toEqual(['row']);
    });

    it('requires a placement host to retain an Action before it lists or dispatches it', async () => {
        let admitted = true;
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { refreshed: true } });
        const current = snapshot([action({
            id: 'refresh',
            placementBindings: ['commandPalette'],
            scopes: ['global'],
        })]);
        const controller = createPluginContributedActionController({
            resolveCurrent: () => ({
                ...current,
                host: {
                    ...current.host,
                    isActionCurrent: (identity) => (
                        admitted
                        && identity.pluginId === 'acme.channels'
                        && identity.localId === 'refresh'
                    ),
                },
            }),
            dispatch,
        });

        const [entry] = controller.list({ placement: 'commandPalette', scope: 'global' });
        if (!entry) throw new Error('expected admitted Action');
        expect(entry.qualifiedActionId).toBe('acme.channels/refresh');

        admitted = false;

        expect(controller.list({ placement: 'commandPalette', scope: 'global' })).toEqual([]);
        await expect(controller.open(entry)).resolves.toEqual({
            kind: 'stale',
            reason: 'action_retired',
        });
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('forwards the current raw V2 Action resolver to canonical dispatch', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { refreshed: true } });
        const resolveContributedAction = vi.fn((identity): PluginProjectedActionV2 | null => (
            identity.pluginId === 'acme.channels' && identity.localId === 'refresh'
                ? {
                    id: 'refresh',
                    pluginId: 'acme.channels',
                    occurrenceId: 'channels-occurrence-a',
                    title: 'Refresh',
                    scopes: ['session'],
                    surfaces: ['ui'],
                    execution: { target: 'daemon' },
                    placementBindings: ['primary'],
                    priority: 0,
                    dangerLevel: 'safe',
                    available: true,
                }
                : null
        ));
        const current = {
            ...snapshot([action({ id: 'refresh' })]),
            resolveContributedAction,
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected current Action');

        await expect(controller.open(entry)).resolves.toMatchObject({
            kind: 'direct',
            outcome: { ok: true, result: { refreshed: true } },
        });
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            action: { pluginId: 'acme.channels', localId: 'refresh' },
            resolveContributedAction,
        }));
    });

    it('fails closed instead of assuming an absent target descriptor is daemon-owned', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { shouldNotRun: true } });
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({ id: 'refresh' })], { includeDescriptor: false }),
            dispatch,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected current Action');

        await expect(controller.open(entry)).resolves.toEqual({
            kind: 'unavailable',
            reason: 'host_unavailable',
        });
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('omits a current client Action from the dynamic catalog before its executable registration commits', () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { refreshed: true } });
        const projectedAction: PluginProjectedActionV2 = {
            id: 'refresh',
            pluginId: 'acme.channels',
            occurrenceId: 'channels-occurrence-a',
            title: 'Refresh',
            scopes: ['global'],
            surfaces: ['ui'],
            execution: {
                target: 'client',
                client: {
                    artifactId: 'client-main',
                    exportName: 'activate',
                },
                platforms: ['web'],
            },
            placementBindings: ['commandPalette'],
            priority: 0,
            dangerLevel: 'writesRemote',
            confirmation: {
                title: 'Confirm refresh',
                body: 'This changes remote state.',
            },
            available: true,
        };
        const initial = snapshot([action({
            id: 'refresh',
            scopes: ['global'],
            placementBindings: ['commandPalette'],
            dangerLevel: 'writesRemote',
            confirmation: {
                title: 'Confirm refresh',
                body: 'This changes remote state.',
            },
        })]);
        const current: PluginContributedActionCurrentSnapshot = {
            ...initial,
            pluginUiProjection: initial.pluginUiProjection,
            resolveContributedAction: (identity) => (
                identity.pluginId === projectedAction.pluginId && identity.localId === projectedAction.id
                    ? projectedAction
                    : null
            ),
            host: {
                ...initial.host,
                machineId: null,
            },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });

        expect(controller.list({ placement: 'commandPalette', scope: 'global' })).toEqual([]);
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('lists the same client Action once its executable registration commits', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { refreshed: true } });
        const fixture = createRegisteredClientActionFixture(async () => ({ refreshed: true }));
        const initial = snapshot([action({
            id: CLIENT_REGISTERED_LOCAL_ID,
            scopes: ['global'],
            placementBindings: ['commandPalette'],
        })], { pluginId: CLIENT_REGISTERED_PLUGIN_ID });
        const current: PluginContributedActionCurrentSnapshot = {
            ...initial,
            resolveContributedAction: (identity) => (
                identity.pluginId === CLIENT_REGISTERED_PLUGIN_ID
                    && identity.localId === CLIENT_REGISTERED_LOCAL_ID
                    ? fixture.action
                    : null
            ),
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });

        // Before the executable module commits, the exact registration index is
        // empty and the generic catalog withholds the entry.
        await fixture.composition.unload();
        expect(controller.list({ placement: 'commandPalette', scope: 'global' })).toEqual([]);
        try {
            await fixture.composition.reconcile([fixture.activation]);
            expect(controller.list({ placement: 'commandPalette', scope: 'global' })
                .map((entry) => entry.qualifiedActionId)).toEqual([
                `${CLIENT_REGISTERED_PLUGIN_ID}/${CLIENT_REGISTERED_LOCAL_ID}`,
            ]);
        } finally {
            await fixture.composition.unload();
        }
        expect(dispatch).not.toHaveBeenCalled();
    });

    it.each(['commandPalette', 'composer.primary'] as const)(
        'opens the qualified destination from a client Action through the default %s controller dispatch',
        async (placement) => {
            const opened: unknown[] = [];
            const fixture = createRegisteredClientActionFixture(async (_input, context) => {
                await context.ui.openSurface('review-status', { tab: 'summary' });
                return { opened: true };
            }, { scopes: ['session'], placementBindings: ['commandPalette', 'composer.primary'] });
            const initial = snapshot([action({
                id: CLIENT_REGISTERED_LOCAL_ID,
                scopes: ['session'],
                placementBindings: ['commandPalette', 'composer.primary'],
            })], { pluginId: CLIENT_REGISTERED_PLUGIN_ID });
            const current: PluginContributedActionCurrentSnapshot = {
                ...initial,
                pluginUiProjection: fixture.projection,
                resolveContributedAction: () => fixture.action,
                host: {
                    ...initial.host,
                    currentComposerIntent: () => ({
                        composer: { kind: 'session', sessionId: SESSION_ID },
                        revision: 1,
                    }),
                    openSurface: async (request) => {
                        opened.push(request);
                        return { ok: true };
                    },
                },
            };
            const controller = createPluginContributedActionController({ resolveCurrent: () => current });
            await fixture.composition.unload();
            try {
                await fixture.composition.reconcile([fixture.activation]);
                const [entry] = controller.list({ placement, scope: 'session' });
                if (!entry) throw new Error('expected registered client Action');
                await expect(controller.open(entry)).resolves.toMatchObject({
                    kind: 'direct',
                    outcome: { ok: true, result: { opened: true } },
                });
                expect(opened).toEqual([{
                    destination: { pluginId: CLIENT_REGISTERED_PLUGIN_ID, localId: 'review-status' },
                    input: { tab: 'summary' },
                }]);
            } finally {
                await fixture.composition.unload();
            }
        },
    );

    it.each(['commandPalette', 'secondary'] as const)('opens the Database page from the %s Open database entry, which carries no operand', async placement => {
        const [{ PLUGIN_MANIFEST }, { invokeOpenWorkbench }, { WORKBENCH_PAGE_VIEW_ID }, { databaseActionLocalIdV1 }, { UI_DATABASE_OPEN_ACTION_ID_V1 },
            { normalizePluginActionInputHintsV2 }] = await Promise.all([
            import('../../../../../../packages/plugins/database-workbench/src/manifest'),
            import('../../../../../../packages/plugins/database-workbench/src/ui/surface/openWorkbench'),
            import('../../../../../../packages/plugins/database-workbench/src/ui/surface/views'),
            import('@happier-dev/plugin-sdk/actions'),
            import('@happier-dev/database-protocol'),
            import('@happier-dev/protocol/plugins/actions/v2'),
        ]);
        const declaration = PLUGIN_MANIFEST.contributes.actions!.find(
            candidate => candidate.id === databaseActionLocalIdV1(UI_DATABASE_OPEN_ACTION_ID_V1))!;
        const opened: unknown[] = [];
        const fixture = createRegisteredClientActionFixture((input, context) => invokeOpenWorkbench(input, context),
            { scopes: ['global'], placementBindings: ['commandPalette', 'secondary'] });
        const initial = snapshot([action({
            id: CLIENT_REGISTERED_LOCAL_ID, occurrenceId: 'client-registered-occurrence', scopes: ['global'], placementBindings: ['commandPalette', 'secondary'],
            inputSchema: declaration.inputSchema as PluginJsonSchemaV2,
            inputHints: normalizePluginActionInputHintsV2(declaration.inputHints as PluginActionInputHintsV2 | undefined, declaration.inputSchema as PluginJsonSchemaV2 | undefined) ?? null,
        })], { pluginId: CLIENT_REGISTERED_PLUGIN_ID });
        const current: PluginContributedActionCurrentSnapshot = {
            ...initial, pluginUiProjection: fixture.projection, resolveContributedAction: () => fixture.action,
            host: { ...initial.host, openSurface: async request => { opened.push(request); return { ok: true }; } },
        };
        const controller = createPluginContributedActionController({ resolveCurrent: () => current });
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const [entry] = controller.list({ placement, scope: 'global' });
            if (!entry) throw new Error('expected the Open database entry');
            const outcome = await controller.open(entry);
            expect({ kind: outcome.kind, ...(outcome.kind === 'direct' ? { outcome: outcome.outcome } : {}) }).toMatchObject({
                kind: 'direct', outcome: { ok: true },
            });
            expect(opened).toEqual([{ destination: { pluginId: CLIENT_REGISTERED_PLUGIN_ID, localId: WORKBENCH_PAGE_VIEW_ID } }]);
        } finally {
            await fixture.composition.unload();
        }
    });

    it('runs the confirmed message Action when its bundled Account projection arrives after the Machine', async () => {
        const pluginId = CLIENT_REGISTERED_PLUGIN_ID;
        const id = CLIENT_REGISTERED_LOCAL_ID;
        const message = MessageActionAvailableSnapshotV1Schema.parse({
            sessionId: SESSION_ID, messageId: 'message-a', observedRevision: 'revision-a', role: 'agent',
            contentCategory: 'text', seq: 12, visibleText: 'Selected answer', structuredPresentationSummary: null,
            provenanceCategory: 'owner',
        });
        const answerSchemas = machineRpcWithServerScopeMock.getMockImplementation()!;
        machineRpcWithServerScopeMock.mockImplementation(request => request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE
            ? Promise.resolve({ ok: true, result: message }) : answerSchemas(request));
        const received: unknown[] = [];
        const fixture = createRegisteredClientActionFixture((_input, context) => {
            received.push(context.messageAction);
            return { opened: true };
        }, { scopes: ['global', 'session', 'message'], placementBindings: ['composer.slash', 'commandPalette', 'message.menu'] });
        const key = `${pluginId}/${id}`;
        const machineAction = { ...fixture.action, slash: { tokens: ['/refresh'] } };
        const machine = { ...fixture.projection, actionsById: { [key]: machineAction } };
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            schemaVersion: 2, id: pluginId, version: '1.2.3', displayName: 'Client Actions', runtime: { apiVersion: 1 },
            contributes: { actions: [{ id, title: machineAction.title, scopes: machineAction.scopes, surfaces: machineAction.surfaces,
                placementBindings: machineAction.placementBindings, slash: machineAction.slash, dangerLevel: machineAction.dangerLevel,
                execution: machineAction.execution }] },
        });
        const { host } = snapshot([]);
        let projection: PluginUiProjectionModel = machine;
        const controller = createPluginContributedActionController({ resolveCurrent: () => ({
            host: { ...host, messageActionReference: { v: 1, sessionId: SESSION_ID,
                messageId: message.messageId, observedRevision: message.observedRevision } },
            pluginUiProjection: projection,
            pluginProjectionById: buildV2PluginProjectionById({
                generation: projection.generation, installedPackagesById: projection.installedPackagesById,
                actionsById: projection.actionsById, resourcesById: projection.resourcesById,
            }),
            resolveContributedAction: createPluginUiProjectedActionResolver(projection.actionsById),
        }) });
        storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({
            v: 1, actions: { [`${pluginId}/actions/${id}`]: { approvalRequiredSurfaces: ['ui'] } },
        }) } }));
        const reviewing = createDeferred<() => void>();
        vi.mocked(Modal.show).mockImplementationOnce(({ props }) => {
            const confirm = props?.onConfirm;
            if (typeof confirm !== 'function') throw new Error('Expected confirmation');
            reviewing.resolve(() => confirm());
            return 'message-confirmation';
        });
        await fixture.composition.unload();
        try {
            await fixture.composition.reconcile([fixture.activation]);
            const [entry] = controller.list({ placement: 'message.menu', scope: 'message' });
            if (!entry) throw new Error('Expected the Machine message Action');
            const pending = controller.open(entry);
            const confirm = await Promise.race([reviewing.promise, pending.then(result => { throw new Error(JSON.stringify(result)); })]);
            expect(received).toEqual([]);

            const account = createPluginAccountAvailabilityReader({
                scope: STABLE_ACCOUNT_LIFETIME.scope,
                snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] },
                hostBundledUi: [{ pluginId, pluginVersion: manifest.version, displayName: 'Client Actions',
                    packageName: '@acme/client-actions', normalizedManifest: manifest, artifactGraphs: [CLIENT_REGISTERED_ARTIFACT_GRAPH],
                    entriesById: {} }],
            }).readAccountUiProjection();
            if (!account) throw new Error('Expected the bundled Account projection');
            const [bundle] = resolveProjectedPluginUiClientExecutables({ actionProjection: { projection: account }, platform: 'web' });
            if (!bundle) throw new Error('Expected the Account executable');
            await fixture.composition.reconcile([fixture.activation, { ...fixture.activation, occurrenceId: bundle.occurrenceId,
                executionOrigin: bundle.executionOrigin, authority: bundle.authority, contributes: bundle.contributes }]);
            projection = account;
            expect(controller.list({ placement: 'message.menu', scope: 'message' })).toHaveLength(1);
            confirm();
            const result = await pending;
            expect(result.kind === 'direct' && result.outcome).toEqual({ ok: true, result: { opened: true } });
            expect(received).toEqual([message]);
        } finally {
            await fixture.composition.unload();
        }
    });

    it.each([
        { placement: 'message.menu', resolution: 'available' },
        { placement: 'commandPalette', resolution: 'available' },
        { placement: 'message.menu', resolution: 'stale' },
        { placement: 'message.menu', resolution: 'mismatched' },
    ] as const)(
        'discloses selected-message context only from a current message: $placement / $resolution',
        async ({ placement, resolution }) => {
            const messageAction = MessageActionAvailableSnapshotV1Schema.parse({
                sessionId: SESSION_ID, messageId: 'message-a', observedRevision: 'revision-a',
                role: 'agent', contentCategory: 'text', seq: 12,
                visibleText: '# **Selected answer**\n\n```xml\n<options><option>literal</option></options>\n```\n\n<options>\n<option>Review changes</option>\n<option>Run checks</option>\n</options>',
                structuredPresentationSummary: null,
                provenanceCategory: 'owner',
            });
            const reference = { v: 1 as const, sessionId: SESSION_ID,
                messageId: messageAction.messageId, observedRevision: messageAction.observedRevision };
            const received: unknown[] = [];
            const fixture = createRegisteredClientActionFixture((_input, context) => {
                received.push(context);
                return { received: true };
            }, { scopes: ['message'], placementBindings: ['message.menu', 'commandPalette'] });
            const initial = snapshot([action({ id: CLIENT_REGISTERED_LOCAL_ID,
                scopes: ['message'], placementBindings: ['message.menu', 'commandPalette'] })], { pluginId: CLIENT_REGISTERED_PLUGIN_ID });
            const current: PluginContributedActionCurrentSnapshot = {
                ...initial, pluginUiProjection: fixture.projection,
                resolveContributedAction: () => fixture.action,
                host: { ...initial.host, messageActionReference: reference },
            };
            // Only the machine transport is replaced; controller, executable
            // registration, policy, serialization and client context stay real.
            const answerSchemas = machineRpcWithServerScopeMock.getMockImplementation()!;
            machineRpcWithServerScopeMock.mockImplementation(async (request) => (
                request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE
                    ? resolution === 'stale' ? { ok: false, code: 'plugin_message_action_unavailable' }
                        : { ok: true, result: resolution === 'mismatched' ? { ...messageAction, messageId: 'another-message' } : messageAction }
                    : answerSchemas(request)
            ));
            await fixture.composition.unload();
            try {
                await fixture.composition.reconcile([fixture.activation]);
                const controller = createPluginContributedActionController({ resolveCurrent: () => current });
                const [entry] = controller.list({ placement, scope: 'message' });
                if (!entry) throw new Error('expected registered message client Action');
                if (resolution !== 'available') {
                    await expect(controller.open(entry)).resolves.toMatchObject({ kind: 'direct', outcome: { ok: false } });
                    expect(received).toEqual([]);
                    return;
                }
                await expect(controller.open(entry)).resolves.toMatchObject({
                    kind: 'direct', outcome: { ok: true, result: { received: true } },
                });
                expect(received).toHaveLength(1);
                if (placement === 'message.menu') {
                    expect(received[0]).toHaveProperty('messageAction', {
                        ...messageAction,
                        visibleText: 'Selected answer\n<options><option>literal</option></options>\nReview changes\nRun checks',
                    });
                    expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
                        payload: expect.objectContaining({ messageActionReference: reference,
                            resolveClientMessageContext: true,
                            invocation: { kind: 'hostPresentedMessage', currentMessageIntent: reference } }),
                    }));
                } else {
                    expect(received[0]).not.toHaveProperty('messageAction');
                    expect(machineRpcWithServerScopeMock.mock.calls.some(([request]) =>
                        request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE)).toBe(false);
                }
            } finally { await fixture.composition.unload(); }
        },
    );

    it('projects one current Action into every declared placement binding with its presentation metadata', () => {
        const multiPlacement = Object.assign(action({
            id: 'reconnect',
            placementBindings: [],
        }), {
            placementBindings: ['primary', 'secondary'] as const,
            icon: 'magic-wand',
            priority: -10,
        });
        const laterPrimary = Object.assign(action({
            id: 'later-primary',
            placementBindings: [],
        }), {
            placementBindings: ['primary'] as const,
            icon: 'arrow-right',
            priority: 10,
        });
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([laterPrimary, multiPlacement]),
        });

        expect(controller.list({ placement: 'primary', scope: 'session' })).toEqual([
            expect.objectContaining({
                qualifiedActionId: 'acme.channels/reconnect',
                placement: 'primary',
                icon: 'magic-wand',
                priority: -10,
            }),
            expect.objectContaining({
                qualifiedActionId: 'acme.channels/later-primary',
                placement: 'primary',
                icon: 'arrow-right',
                priority: 10,
            }),
        ]);
        expect(controller.list({ placement: 'secondary', scope: 'session' })).toEqual([
            expect.objectContaining({
                qualifiedActionId: 'acme.channels/reconnect',
                placement: 'secondary',
                icon: 'magic-wand',
                priority: -10,
            }),
        ]);
    });

    it('resolves localized Action form presentation through the same host resolver as Voice', async () => {
        await preloadTranslationsForSettings('es');
        setPreferredLanguageFromSettings('es');
        try {
            const localized = action({
                id: 'reconnect',
                placementBindings: ['primary'],
                inputHints: { fields: [] },
                localizedPresentation: {
                    title: { key: 'actions.reconnect.title', fallback: 'Reconnect' },
                    description: { key: 'actions.reconnect.description', fallback: 'Reconnect the source.' },
                    inputHints: {
                        title: { key: 'actions.reconnect.form.title', fallback: 'Reconnect source' },
                        fields: [{
                            path: 'mode',
                            title: { key: 'actions.reconnect.form.mode', fallback: 'Mode' },
                            widget: 'select',
                            options: [{
                                value: 'safe',
                                label: { key: 'actions.reconnect.form.mode.safe', fallback: 'Safe' },
                            }],
                        }],
                    },
                },
            });
            const pluginUiProjection: PluginUiProjectionModel = Object.freeze({
                ...EMPTY_PLUGIN_UI_PROJECTION,
                translationsByPluginId: Object.freeze({
                    'acme.channels': Object.freeze({
                        id: 'translations:acme.channels',
                        pluginId: 'acme.channels',
                        contributionKind: 'translations' as const,
                        locales: ['en', 'es'],
                        bundles: Object.freeze({
                            en: Object.freeze({}),
                            es: Object.freeze({
                                'actions.reconnect.title': 'Volver a conectar',
                                'actions.reconnect.description': 'Vuelve a conectar la fuente.',
                                'actions.reconnect.form.title': 'Volver a conectar la fuente',
                                'actions.reconnect.form.mode': 'Modo',
                                'actions.reconnect.form.mode.safe': 'Seguro',
                            }),
                        }),
                    }),
                }),
            });
            const controller = createPluginContributedActionController({
                resolveCurrent: () => snapshot([localized], { pluginUiProjection }),
            });

            expect(controller.list({ placement: 'primary', scope: 'session' })).toEqual([
                expect.objectContaining({
                    title: 'Volver a conectar',
                    description: 'Vuelve a conectar la fuente.',
                    kind: 'form',
                    inputHints: {
                        title: 'Volver a conectar la fuente',
                        fields: [{
                            path: 'mode',
                            title: 'Modo',
                            widget: 'select',
                            options: [{ value: 'safe', label: 'Seguro' }],
                        }],
                    },
                }),
            ]);
        } finally {
            setPreferredLanguageFromSettings(null);
        }
    });

    it('projects only exact composer-slash bindings through the controller and retires a withdrawn slash presentation', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { completed: true } });
        const direct = action({
            id: 'review',
            placementBindings: ['composer.primary', 'composer.slash'],
            slash: { tokens: ['/review'] },
            inputHints: { fields: [] },
        });
        const form = action({
            id: 'configure-review',
            placementBindings: ['composer.more', 'composer.slash'],
            slash: { tokens: ['/review'] },
            inputHints: {
                fields: [{ path: 'depth', title: 'Depth', widget: 'integer' }],
            },
        });
        const currentComposerIntent = () => ({
            composer: { kind: 'session' as const, sessionId: SESSION_ID },
            revision: 1,
        });
        const initial = snapshot([direct, form, action({
            id: 'not-a-slash-command',
            placementBindings: ['composer.primary'],
            slash: { tokens: ['/not-a-slash-command'] },
            inputHints: { fields: [] },
        })]);
        let current: PluginContributedActionCurrentSnapshot = {
            ...initial,
            host: {
                ...initial.host,
                currentComposerIntent,
            },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });

        const commands = controller.listSlashCommands();
        expect(commands.map((entry) => ({
            id: entry.qualifiedActionId,
            kind: entry.kind,
            placement: entry.placement,
            slash: entry.slash,
        }))).toEqual([
            {
                id: 'acme.channels/configure-review',
                kind: 'form',
                placement: 'composer.slash',
                slash: { tokens: ['/review'] },
            },
            {
                id: 'acme.channels/review',
                kind: 'direct',
                placement: 'composer.slash',
                slash: { tokens: ['/review'] },
            },
        ]);

        const directCommand = commands.find((entry) => entry.identity.localId === 'review');
        const formCommand = commands.find((entry) => entry.identity.localId === 'configure-review');
        if (!directCommand || !formCommand) throw new Error('expected both slash Actions');

        await expect(controller.open(directCommand)).resolves.toMatchObject({ kind: 'direct' });
        await expect(controller.open(formCommand)).resolves.toMatchObject({ kind: 'form' });

        const withdrawn = snapshot([action({ ...direct, slash: null }), form]);
        current = {
            ...withdrawn,
            host: {
                ...withdrawn.host,
                currentComposerIntent,
            },
        };
        await expect(controller.open(directCommand)).resolves.toEqual({
            kind: 'stale',
            reason: 'action_retired',
        });
    });

    it('dispatches a host-presented Composer Action with its current intent and no fabricated caller', async () => {
        publishMachineAccess('use');
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { completed: true } });
        let composerRevision = 17;
        const initial = snapshot([action({
            id: 'refresh',
            placementBindings: ['composer.primary'],
            inputHints: { fields: [] },
        })]);
        const current: PluginContributedActionCurrentSnapshot = {
            ...initial,
            host: {
                ...initial.host,
                currentComposerIntent: () => ({
                    composer: { kind: 'session', sessionId: SESSION_ID },
                    revision: composerRevision,
                }),
            },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });
        const [refresh] = controller.list({ placement: 'composer.primary', scope: 'session' });
        if (!refresh) throw new Error('expected eligible Action');

        await expect(controller.open(refresh)).resolves.toEqual({
            kind: 'direct',
            action: refresh,
            outcome: { ok: true, result: { completed: true } },
        });
        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            action: { pluginId: 'acme.channels', localId: 'refresh' },
            input: {},
            contributedAction: {
                machineId: MACHINE_ID,
                serverId: SERVER_ID,
                sessionId: SESSION_ID,
            },
            invocation: {
                kind: 'hostPresentedComposer',
                currentComposerIntent: {
                    composer: { kind: 'session', sessionId: SESSION_ID },
                    revision: composerRevision,
                },
            },
        }));
        const dispatchInput = dispatch.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(dispatchInput).not.toHaveProperty('callerPluginId');
        expect(dispatchInput).not.toHaveProperty('callerContributionLocalId');
        expect((dispatchInput.isCurrent as (() => boolean) | undefined)?.()).toBe(true);
    });

    it('fails closed before RPC when a host-presented Composer no longer has a current intent', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { completed: true } });
        const initial = snapshot([action({
            id: 'refresh',
            placementBindings: ['composer.primary'],
            inputHints: { fields: [] },
        })]);
        const current: PluginContributedActionCurrentSnapshot = {
            ...initial,
            host: {
                ...initial.host,
                currentComposerIntent: () => null,
            },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });
        const [refresh] = controller.list({ placement: 'composer.primary', scope: 'session' });
        if (!refresh) throw new Error('expected eligible Action');

        await expect(controller.open(refresh)).resolves.toEqual({
            kind: 'stale',
            reason: 'host_retired',
        });
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('fails closed before RPC when a Composer host is mixed with a Message carrier', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { completed: true } });
        const initial = snapshot([action({
            id: 'refresh',
            placementBindings: ['composer.primary'],
            inputHints: { fields: [] },
        })]);
        const current: PluginContributedActionCurrentSnapshot = {
            ...initial,
            host: {
                ...initial.host,
                currentComposerIntent: () => ({
                    composer: { kind: 'session', sessionId: SESSION_ID },
                    revision: 17,
                }),
                messageActionReference: {
                    v: 1,
                    sessionId: SESSION_ID,
                    messageId: 'message-a',
                    observedRevision: 'revision-a',
                },
            },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });
        const [refresh] = controller.list({ placement: 'composer.primary', scope: 'session' });
        if (!refresh) throw new Error('expected eligible Action');

        await expect(controller.open(refresh)).resolves.toEqual({
            kind: 'unavailable',
            reason: 'host_unavailable',
        });
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('re-reads host-presented Composer intent when an opened Action form settles', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { configured: true } });
        let composerRevision = 4;
        const initial = snapshot([action({
            id: 'configure',
            placementBindings: ['composer.more'],
            inputSchema: {
                type: 'object',
                properties: { endpoint: { type: 'string', minLength: 1 } },
                required: ['endpoint'],
                additionalProperties: false,
            },
            inputHints: {
                fields: [{ path: 'endpoint', title: 'Endpoint', widget: 'url', required: true }],
            },
        })]);
        const current: PluginContributedActionCurrentSnapshot = {
            ...initial,
            host: {
                ...initial.host,
                currentComposerIntent: () => ({
                    composer: { kind: 'session', sessionId: SESSION_ID },
                    revision: composerRevision,
                }),
            },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });
        const [configure] = controller.list({ placement: 'composer.more', scope: 'session' });
        if (!configure) throw new Error('expected eligible Action');
        const opened = await controller.open(configure);
        if (opened.kind !== 'form') throw new Error('expected form Action');

        opened.form.replaceInput({ endpoint: 'https://composer.example.test' });
        composerRevision = 5;
        await expect(opened.form.submit()).resolves.toEqual({
            kind: 'settled',
            outcome: { ok: true, result: { configured: true } },
        });
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            invocation: {
                kind: 'hostPresentedComposer',
                currentComposerIntent: {
                    composer: { kind: 'session', sessionId: SESSION_ID },
                    revision: 5,
                },
            },
        }));
    });

    it('rechecks an immutable structured Action reference with current Message intent, never a retained caller', async () => {
        publishMachineAccess('use');
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { opened: true } });
        const messageActionReference = {
            v: 1 as const,
            sessionId: SESSION_ID,
            messageId: 'message-a',
            observedRevision: 'revision-a',
        };
        const initial = snapshot([action({
                id: 'open-report',
                placementBindings: ['message.menu'],
                scopes: ['message'],
            })]);
        let current: PluginContributedActionCurrentSnapshot = {
            ...initial,
            host: {
                ...initial.host,
                messageActionReference,
            },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });
        const reference = { pluginId: 'acme.channels', localId: 'open-report' };

        expect(controller.isReferenceAvailable(reference)).toBe(true);
        await expect(controller.invokeReference(reference, { reportId: 'report-1' })).resolves.toEqual({
            kind: 'settled',
            outcome: { ok: true, result: { opened: true } },
        });
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            action: reference,
            input: { reportId: 'report-1' },
            contributedAction: expect.objectContaining({ messageActionReference }),
            invocation: {
                kind: 'hostPresentedMessage',
                currentMessageIntent: messageActionReference,
            },
        }));
        const dispatchInput = dispatch.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(dispatchInput).not.toHaveProperty('callerPluginId');
        expect(dispatchInput).not.toHaveProperty('callerContributionLocalId');

        current = {
            ...current,
            pluginProjectionById: {
                'acme.channels': plugin({ actions: [action({
                    id: 'open-report',
                    placementBindings: ['message.menu'],
                    scopes: ['message'],
                    available: false,
                })] }),
            },
        };
        expect(controller.isReferenceAvailable(reference)).toBe(false);
        await expect(controller.invokeReference(reference, { reportId: 'report-1' })).resolves.toEqual({
            kind: 'stale',
            reason: 'action_retired',
        });
        expect(dispatch).toHaveBeenCalledTimes(1);
    });

    it('reads an unloaded plugin slice for a Message reference and never reports its Action as retired', async () => {
        publishMachineAccess('use');
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { opened: true } });
        const messageActionReference = { v: 1 as const, sessionId: SESSION_ID, messageId: 'message-a', observedRevision: 'revision-a' };
        const full = snapshot([action({ id: 'open-report', placementBindings: ['message.menu'], scopes: ['message'] })]);
        const loaded = new Set<string>();
        const loads: string[] = [];
        let current: PluginContributedActionCurrentSnapshot;
        const pluginSlices = {
            isLoaded: (pluginId: string) => loaded.has(pluginId),
            load: async (pluginId: string) => {
                loads.push(pluginId);
                loaded.add(pluginId);
                current = { ...full, pluginSlices, host: { ...full.host, messageActionReference } };
            },
        };
        // The Session read other plugins' slices; acme.channels is not loaded yet.
        current = { ...full, pluginProjectionById: {}, pluginSlices, host: { ...full.host, messageActionReference } };
        const controller = createPluginContributedActionController({ resolveCurrent: () => current, dispatch });
        const reference = { pluginId: 'acme.channels', localId: 'open-report' };

        // Synchronous availability starts one slice read instead of hiding a retired Action.
        expect(controller.isReferenceAvailable(reference)).toBe(false);
        expect(loads).toEqual(['acme.channels']);
        await Promise.resolve();
        await expect(controller.invokeReference(reference, { reportId: 'report-1' })).resolves.toEqual({
            kind: 'settled', outcome: { ok: true, result: { opened: true } } });
        expect(dispatch).toHaveBeenCalledTimes(1);

        // A cold invocation reads the slice itself, then dispatches.
        loaded.clear();
        loads.length = 0;
        current = { ...full, pluginProjectionById: {}, pluginSlices, host: { ...full.host, messageActionReference } };
        await expect(controller.invokeReference(reference, { reportId: 'report-2' })).resolves.toEqual({
            kind: 'settled', outcome: { ok: true, result: { opened: true } } });
        expect({ loads, dispatched: dispatch.mock.calls.length }).toEqual({ loads: ['acme.channels'], dispatched: 2 });

        // Once the slice is loaded, a missing Action is retired.
        current = { ...full, pluginProjectionById: {}, pluginSlices, host: { ...full.host, messageActionReference } };
        await expect(controller.invokeReference(reference, { reportId: 'report-3' })).resolves.toEqual({
            kind: 'stale', reason: 'action_retired' });
        expect({ loads: loads.length, dispatched: dispatch.mock.calls.length }).toEqual({ loads: 1, dispatched: 2 });
    });

    it('retains a mixed legacy Message reference route instead of adding a host-presented Message arm', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { opened: true } });
        const messageActionReference = {
            v: 1 as const,
            sessionId: SESSION_ID,
            messageId: 'message-a',
            observedRevision: 'revision-a',
        };
        const initial = snapshot([action({
            id: 'open-report',
            placementBindings: ['contextMenu', 'message.menu'],
            scopes: ['message'],
        })]);
        const current: PluginContributedActionCurrentSnapshot = {
            ...initial,
            host: {
                ...initial.host,
                messageActionReference,
            },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });
        const reference = { pluginId: 'acme.channels', localId: 'open-report' };

        await expect(controller.invokeReference(reference, { reportId: 'report-1' })).resolves.toEqual({
            kind: 'settled',
            outcome: { ok: true, result: { opened: true } },
        });
        const dispatchInput = dispatch.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(dispatchInput).not.toHaveProperty('invocation');
        expect(dispatchInput).toMatchObject({
            contributedAction: { messageActionReference },
        });
    });

    it('retains the legacy route when a mixed Message Action is opened from its semantic menu descriptor', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { opened: true } });
        const messageActionReference = {
            v: 1 as const,
            sessionId: SESSION_ID,
            messageId: 'message-a',
            observedRevision: 'revision-a',
        };
        const initial = snapshot([action({
            id: 'open-report',
            placementBindings: ['contextMenu', 'message.menu'],
            scopes: ['message'],
        })]);
        const current: PluginContributedActionCurrentSnapshot = {
            ...initial,
            host: {
                ...initial.host,
                messageActionReference,
            },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });
        const [menuAction] = controller.list({ placement: 'message.menu', scope: 'message' });
        if (!menuAction) throw new Error('expected mixed Message Action');

        await expect(controller.open(menuAction)).resolves.toEqual({
            kind: 'direct',
            action: menuAction,
            outcome: { ok: true, result: { opened: true } },
        });
        const dispatchInput = dispatch.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(dispatchInput).not.toHaveProperty('invocation');
        expect(dispatchInput).toMatchObject({
            input: {},
            contributedAction: { messageActionReference },
        });
    });

    it('normalizes form input through SDK-ACTION-FORM, clears transient secret input, and rejects a retired Action before dispatch', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { completed: true } });
        const configure = action({
            id: 'configure',
            inputHints: {
                fields: [
                    { path: 'token', title: 'Token', widget: 'secret', required: true },
                    {
                        path: 'targets',
                        title: 'Targets',
                        widget: 'multiselect',
                        options: [
                            { value: 'one', label: 'One' },
                            { value: 'two', label: 'Two' },
                            { value: 'three', label: 'Three' },
                        ],
                        maxSelections: 2,
                    },
                ],
            },
        });
        let current = snapshot([configure]);
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected eligible Action');

        const opened = await controller.open(entry);
        if (opened.kind !== 'form') throw new Error('expected form Action');
        opened.form.replaceInput({
            token: 'never-persist-this',
            targets: ['one', 'two', 'three'],
        });
        await expect(opened.form.submit()).resolves.toEqual({
            kind: 'settled',
            outcome: { ok: true, result: { completed: true } },
        });
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            input: { token: 'never-persist-this', targets: ['two', 'three'] },
        }));
        expect(opened.form.getInput()).toEqual({});

        const reopened = await controller.open(entry);
        if (reopened.kind !== 'form') throw new Error('expected form Action');
        reopened.form.replaceInput({ token: 'clear-on-retirement' });
        current = snapshot([action({ ...configure, available: false })]);
        reopened.form.replaceInput({ token: 'must-not-reappear-after-retirement' });
        expect(reopened.form.getInput()).toEqual({});
        await expect(reopened.form.submit()).resolves.toEqual({
            kind: 'stale',
            reason: 'action_retired',
        });
        expect(reopened.form.getInput()).toEqual({});
        expect(dispatch).toHaveBeenCalledTimes(1);
    });

    it('clears a failed form attempt without trapping the user in a retired form session', async () => {
        const dispatch = vi.fn()
            .mockResolvedValueOnce({ ok: false, code: 'unavailable', reason: 'temporary_failure' })
            .mockResolvedValueOnce({ ok: true, result: { completed: true } });
        const current = snapshot([action({
            id: 'configure',
            inputHints: {
                fields: [{ path: 'token', title: 'Token', widget: 'secret', required: true }],
            },
        })]);
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected eligible Action');
        const opened = await controller.open(entry);
        if (opened.kind !== 'form') throw new Error('expected form Action');

        opened.form.replaceInput({ token: 'first-attempt' });
        await expect(opened.form.submit()).resolves.toEqual({
            kind: 'settled',
            outcome: { ok: false, code: 'unavailable', reason: 'temporary_failure' },
        });
        expect(opened.form.getInput()).toEqual({});

        opened.form.replaceInput({ token: 'second-attempt' });
        await expect(opened.form.submit()).resolves.toEqual({
            kind: 'settled',
            outcome: { ok: true, result: { completed: true } },
        });
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(opened.form.getInput()).toEqual({});
    });

    it.each(['cancel', 'retire'] as const)(
        'aborts the exact canonical handler signal when form retirement occurs via %s without hiding a known success',
        async (retirement) => {
            let settleDispatch: (outcome: PluginSurfaceActionDispatchOutcome) => void = () => {
                throw new Error('dispatch resolver was not initialized');
            };
            const pendingDispatch = new Promise<PluginSurfaceActionDispatchOutcome>((resolve) => {
                settleDispatch = resolve;
            });
            const dispatch = vi.fn(async (
                _input: DispatchPluginSurfaceActionInput,
            ): Promise<PluginSurfaceActionDispatchOutcome> => await pendingDispatch);
            const outerLifetime = new AbortController();
            const initial = snapshot([action({
                id: 'configure',
                inputHints: {
                    fields: [{ path: 'token', title: 'Token', widget: 'secret', required: true }],
                },
            })]);
            const current = {
                ...initial,
                host: { ...initial.host, signal: outerLifetime.signal },
            };
            const controller = createPluginContributedActionController({
                resolveCurrent: () => current,
                dispatch,
            });
            const [entry] = controller.list({ placement: 'primary', scope: 'session' });
            if (!entry) throw new Error('expected eligible Action');
            const opened = await controller.open(entry);
            if (opened.kind !== 'form') throw new Error('expected form Action');

            opened.form.replaceInput({ token: 'dismiss-while-submitting' });
            const submitting = opened.form.submit();
            await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce());

            const dispatchInput = dispatch.mock.calls[0]?.[0];
            const handlerSignal = dispatchInput?.signal;
            expect(handlerSignal).toBeDefined();
            expect(handlerSignal).not.toBe(outerLifetime.signal);
            expect(handlerSignal?.aborted).toBe(false);
            if (retirement === 'cancel') opened.form.cancel();
            else opened.form.retire();
            expect(handlerSignal?.aborted).toBe(true);
            expect(outerLifetime.signal.aborted).toBe(false);

            settleDispatch({ ok: true, result: { completed: true } });
            await expect(submitting).resolves.toEqual({
                kind: 'settled',
                outcome: { ok: true, result: { completed: true } },
            });
        },
    );

    it('keeps a canonical success when the form retires in the microtask after dispatcher settlement', async () => {
        let effectCount = 0;
        let retireForm: (() => void) | null = null;
        const dispatch = vi.fn(async (): Promise<PluginSurfaceActionDispatchOutcome> => {
            effectCount += 1;
            const outcome = { ok: true as const, result: { completed: true } };
            // The dispatcher has fulfilled its canonical outcome before this
            // presentation-local retirement is observed by either wrapper.
            queueMicrotask(() => retireForm?.());
            return outcome;
        });
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({
                id: 'configure',
                inputHints: {
                    fields: [{ path: 'token', title: 'Token', widget: 'secret', required: true }],
                },
            })]),
            dispatch,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected eligible Action');
        const opened = await controller.open(entry);
        if (opened.kind !== 'form') throw new Error('expected form Action');
        retireForm = () => opened.form.retire();

        opened.form.replaceInput({ token: 'settled-before-retirement' });

        await expect(opened.form.submit()).resolves.toEqual({
            kind: 'settled',
            outcome: { ok: true, result: { completed: true } },
        });
        expect(effectCount).toBe(1);
        expect(dispatch).toHaveBeenCalledOnce();
        expect(opened.form.isRetired()).toBe(true);
    });

    it('retains presentation retirement as terminal when it wins before canonical dispatch', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { completed: true } });
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({
                id: 'configure',
                inputHints: {
                    fields: [{ path: 'token', title: 'Token', widget: 'secret', required: true }],
                },
            })]),
            dispatch,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected eligible Action');
        const opened = await controller.open(entry);
        if (opened.kind !== 'form') throw new Error('expected form Action');

        opened.form.retire();

        await expect(opened.form.submit()).resolves.toEqual({
            kind: 'stale',
            reason: 'action_retired',
        });
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('keeps the exact form handler signal transitively bound to outer host retirement without hiding a known success', async () => {
        let settleDispatch: (outcome: PluginSurfaceActionDispatchOutcome) => void = () => {
            throw new Error('dispatch resolver was not initialized');
        };
        const pendingDispatch = new Promise<PluginSurfaceActionDispatchOutcome>((resolve) => {
            settleDispatch = resolve;
        });
        const dispatch = vi.fn(async (
            _input: DispatchPluginSurfaceActionInput,
        ): Promise<PluginSurfaceActionDispatchOutcome> => await pendingDispatch);
        const outerLifetime = new AbortController();
        const initial = snapshot([action({
            id: 'configure',
            inputHints: {
                fields: [{ path: 'token', title: 'Token', widget: 'secret', required: true }],
            },
        })]);
        const current = {
            ...initial,
            host: { ...initial.host, signal: outerLifetime.signal },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected eligible Action');
        const opened = await controller.open(entry);
        if (opened.kind !== 'form') throw new Error('expected form Action');

        opened.form.replaceInput({ token: 'outer-host-retirement' });
        const submitting = opened.form.submit();
        await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce());

        const handlerSignal = dispatch.mock.calls[0]?.[0]?.signal;
        expect(handlerSignal).toBeDefined();
        expect(handlerSignal).not.toBe(outerLifetime.signal);
        expect(handlerSignal?.aborted).toBe(false);

        outerLifetime.abort();

        expect(handlerSignal?.aborted).toBe(true);
        settleDispatch({ ok: true, result: { completed: true } });
        await expect(submitting).resolves.toEqual({
            kind: 'settled',
            outcome: { ok: true, result: { completed: true } },
        });
    });

    it.each(['Connected Account lookup', 'submitted Action'] as const)(
        'completes a valid %s through the daemon RPC after the former form deadline', async (phase) => {
        vi.useFakeTimers();
        try {
            const account = {
                service: { pluginId: 'com.acme.accounts', localId: 'service' },
                accountId: 'account-a',
            };
            const delayedMethod = phase === 'Connected Account lookup'
                ? RPC_METHODS.DAEMON_PLUGIN_ACTION_FORM_CONNECTED_ACCOUNT_OPTIONS_RESOLVE
                : RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE;
            const defaultRpc = machineRpcWithServerScopeMock.getMockImplementation();
            if (!defaultRpc) throw new Error('expected schema RPC boundary');
            // Model the real transport boundary's authored operation budget and
            // cancellation. Keep schema, lookup, dispatch and settlement real.
            machineRpcWithServerScopeMock.mockImplementation((request: ServerScopedMachineRpcParams<unknown>) => {
                if (request.method !== delayedMethod) return defaultRpc(request);
                request.onIssued?.();
                return new Promise<unknown>((resolve, reject) => {
                    const abort = () => reject(new Error('RPC aborted'));
                    request.signal?.addEventListener('abort', abort, { once: true });
                    const deadline = request.timeoutMs === undefined ? undefined
                        : setTimeout(() => reject(new Error('RPC timed out')), request.timeoutMs);
                    setTimeout(() => {
                        if (deadline !== undefined) clearTimeout(deadline);
                        request.signal?.removeEventListener('abort', abort);
                        resolve(phase === 'Connected Account lookup'
                            ? { ok: true, options: [{ value: account, label: 'Work account' }] }
                            : { ok: true, result: { completed: true } });
                    }, 31_000);
                });
            });
            // A Composer-presented Action carries its host intent, so it executes over the daemon RPC; an unpinned
            // Action rides Home's signed relay instead (machinePluginStructuredMessageActionExecute, 032318e4219).
            const base = snapshot([action({
                id: 'configure',
                placementBindings: ['composer.primary'],
                inputHints: {
                    fields: phase === 'Connected Account lookup'
                        ? [{ path: 'credentialRef', title: 'Account', widget: 'select', connectedAccountOptions: true }]
                        : [{ path: 'token', title: 'Token', widget: 'secret', required: true }],
                },
            })]);
            const current = { ...base, host: { ...base.host, currentComposerIntent: () => ({
                composer: { kind: 'session' as const, sessionId: SESSION_ID }, revision: 1 }) } };
            const controller = createPluginContributedActionController({
                resolveCurrent: () => current,
            });
            const [entry] = controller.list({ placement: 'composer.primary', scope: 'session' });
            if (!entry) throw new Error('expected eligible Action');
            const opening = controller.open(entry);
            if (phase === 'Connected Account lookup') await vi.advanceTimersByTimeAsync(31_000);
            const opened = await opening;
            if (opened.kind !== 'form') throw new Error('expected form Action');
            if (phase === 'Connected Account lookup') {
                expect(opened.form.getFields()[0]?.options).toEqual([{ value: account, label: 'Work account' }]);
                opened.form.retire();
                return;
            }
            opened.form.replaceInput({ token: 'clear-before-late-dispatch' });
            const submitting = opened.form.submit();
            expect(opened.form.getInput()).toEqual({});
            await vi.advanceTimersByTimeAsync(31_000);
            await expect(submitting).resolves.toEqual({
                kind: 'settled',
                outcome: { ok: true, result: { completed: true } },
            });
            expect(opened.form.isRetired()).toBe(false);
            opened.form.retire();
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['catalog', 'session reference', 'exact bound', 'exact bound schema'] as const)('retains a Connected Account options refusal through the real %s path', async (entryPoint) => {
        const current = snapshot([action({
            id: 'configure-account', surfaces: ['ui', 'plugin'],
            inputSchema: { type: 'object', properties: { credentialRef: connectedAccountActionFormSelectionV1JsonSchema() } },
            inputHints: { fields: [{ path: 'credentialRef', title: 'Account', widget: 'select', connectedAccountOptions: true }] },
        })]);
        const controller = createPluginContributedActionController({ resolveCurrent: () => current });
        const [descriptor] = controller.list({ placement: 'primary', scope: 'session' });
        if (!descriptor) throw new Error('expected eligible Action');
        const defaultRpc = machineRpcWithServerScopeMock.getMockImplementation()!;
        let response = DaemonPluginActionFormConnectedAccountOptionsResolveResponseSchema.parse({ ok: true, options: [] });
        let schemaRefused = false;
        machineRpcWithServerScopeMock.mockImplementation(async (request: ServerScopedMachineRpcParams<unknown>) => (
            request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_FORM_CONNECTED_ACCOUNT_OPTIONS_RESOLVE ? response
                : schemaRefused && request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ
                    ? { ok: false, code: 'credential_scope_denied' } : defaultRpc(request)
        ));
        const open = () => entryPoint === 'catalog' ? controller.open(descriptor)
            : entryPoint === 'session reference' ? controller.openSessionReference(descriptor.identity)
                : controller.selectExactBoundActionInput({ action: descriptor.identity, expectedOccurrenceId: 'contributor-generation-a' });
        const control = await open();
        expect(control.kind).toBe('form');
        if (control.kind === 'form') control.form.retire();
        schemaRefused = entryPoint === 'exact bound schema';
        response = DaemonPluginActionFormConnectedAccountOptionsResolveResponseSchema.parse({ ok: false, code: 'credential_scope_denied' });
        vi.mocked(Modal.alert).mockClear();
        const refused = entryPoint === 'catalog' ? await openPluginContributedAction({ controller, action: descriptor })
            : entryPoint === 'session reference' ? await openPluginContributedActionSessionReference({ controller, action: descriptor.identity })
                : await open();
        expect(refused).toMatchObject({ kind: 'unavailable', failure: { ok: false, code: 'credential_scope_denied' } });
        if (entryPoint === 'catalog' || entryPoint === 'session reference') {
            const { t } = await import('@/text');
            expect(vi.mocked(Modal.alert).mock.calls[0]?.[1]).toBe(t('errors.permissionDenied'));
            const technical = vi.mocked(Modal.alert).mock.calls[0]?.[2]?.find(button => button.text === t('approvals.technicalDetails'));
            expect(technical).toBeDefined();
            technical?.onPress?.();
            expect(readActionFailureDetails(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1])).toMatchObject({ code: 'credential_scope_denied' });
        }
    });

    it('offers an account by the name the person gave it, not the provider name the daemon knows', async () => {
        const named = { service: { pluginId: 'com.acme.accounts', localId: 'service' }, accountId: 'account-a' };
        const unnamed = { ...named, accountId: 'account-b' };
        const account = await restoreServerAccountForTest({ serverUrl: 'https://account-names.example.test', accountId: 'account-names',
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: 'account-names' });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1) return Response.json({ status: 'present', revision: 4,
                    content: { t: 'plain', v: { v: 1, entries: [{ v: 1, subject: { kind: 'account', account: named }, label: 'Deploy bot' }] } } });
                return createEmptyAccountBootstrapHttpResponse(path, init) ?? Response.json({ error: 'not_found' }, { status: 404 });
            } });
        onTestFinished(() => account.dispose());
        const context = await captureLazyActionAccountContext(account.home.id);
        onTestFinished(() => context.dispose());
        await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true));
        const current = snapshot([action({ id: 'configure-account', inputHints: { fields: [
            { path: 'credentialRef', title: 'Account', widget: 'select', connectedAccountOptions: true },
        ] } })]);
        const controller = createPluginContributedActionController({
            resolveCurrent: () => ({ ...current, host: { ...current.host, accountLifetime: context.accountLifetime } }),
            dispatch: vi.fn(),
            resolveConnectedAccountOptions: vi.fn().mockResolvedValue({ supported: true, result: { ok: true, options: [
                { value: named, label: 'acme-bot' }, { value: unnamed, label: 'acme-other' },
            ] } }),
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected eligible Action');
        const opened = await controller.open(entry);
        if (opened.kind !== 'form') throw new Error('expected form Action');
        expect(opened.form.presentation.inputHints.fields[0]?.options).toEqual([
            { value: named, label: 'Deploy bot' }, { value: unnamed, label: 'acme-other' },
        ]);
    });

    it.each([
        { name: 'the only one', accountIds: ['account-a'], chosen: 'account-a' },
        { name: 'none of several', accountIds: ['account-a', 'account-b'], chosen: undefined },
    ])('starts a required Connected Account field on $name', async ({ accountIds, chosen }) => {
        const service = { pluginId: 'com.acme.accounts', localId: 'service' };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({ id: 'configure-account', surfaces: ['plugin'], inputHints: { fields: [
                { path: 'credentialRef', title: 'Account', widget: 'select', connectedAccountOptions: true, required: true },
            ] } })]),
            dispatch: vi.fn(),
            resolveConnectedAccountOptions: vi.fn().mockResolvedValue({ supported: true, result: { ok: true,
                options: accountIds.map(accountId => ({ value: { service, accountId }, label: accountId })) } }),
        });
        const opened = await controller.selectExactBoundActionInput({
            action: { pluginId: 'acme.channels', localId: 'configure-account' }, expectedOccurrenceId: 'contributor-generation-a',
        });
        if (opened.kind !== 'form') throw new Error('expected a form');
        expect(opened.form.getInput().credentialRef).toEqual(chosen === undefined ? undefined : { service, accountId: chosen });
        opened.form.retire();
    });

    it('uses one host-resolved Connected Account option result and submits its exact ref through canonical dispatch', async () => {
        const account = {
            service: { pluginId: 'com.acme.accounts', localId: 'service' },
            accountId: 'account-a',
        };
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { completed: true } });
        const resolveConnectedAccountOptions = vi.fn().mockResolvedValue({
            supported: true,
            result: {
                ok: true,
                options: [{ value: account, label: 'Work account' }],
            },
        });
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({
                id: 'configure-account',
                inputHints: {
                    fields: [{
                        path: 'credentialRef',
                        title: 'Account',
                        widget: 'select',
                        connectedAccountOptions: true,
                    }],
                },
            })]),
            dispatch,
            resolveConnectedAccountOptions,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected eligible Action');

        const opened = await controller.open(entry);
        if (opened.kind !== 'form') throw new Error('expected form Action');
        const field = opened.form.presentation.inputHints.fields[0];
        const option = field?.options?.[0];
        if (!option || typeof option.value === 'string') throw new Error('expected host-resolved account ref');
        // The form chooses a Connected Account, so it can offer adding another one.
        expect(opened.form.presentation.choosesConnectedAccount).toBe(true);

        expect(resolveConnectedAccountOptions).toHaveBeenCalledWith(MACHINE_ID, expect.objectContaining({
            serverId: SERVER_ID,
            expectedOccurrenceId: 'contributor-generation-a',
            qualifiedActionId: 'acme.channels/configure-account',
            fieldPath: 'credentialRef',
        }));
        expect(field).not.toHaveProperty('connectedAccountOptions');
        expect(option.value).toEqual(account);

        opened.form.replaceInput({ credentialRef: option.value });
        await expect(opened.form.submit()).resolves.toEqual({
            kind: 'settled',
            outcome: { ok: true, result: { completed: true } },
        });
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            input: { credentialRef: account },
        }));
    });

    it('selects native credentials through the same exact-bound chooser and preserves ordinary native input', async () => {
        const service = { pluginId: 'com.acme.accounts', localId: 'service' };
        const resolveConnectedAccountOptions = vi.fn().mockResolvedValue({ supported: true, result: {
            ok: true, options: [{ value: service, label: 'gh', nativeServicePath: 'nativeService' }],
        } });
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({ id: 'native-source', surfaces: ['plugin'],
                inputSchema: { type: 'object', properties: {
                    nativeService: { type: 'object', properties: {
                        pluginId: { type: 'string' }, localId: { type: 'string' },
                    }, required: ['pluginId', 'localId'], additionalProperties: false },
                }, required: ['nativeService'], additionalProperties: false },
                inputHints: { fields: [{ path: 'credentialRef', title: 'Account', widget: 'select', connectedAccountOptions: true }] },
            })]), dispatch: vi.fn(), resolveConnectedAccountOptions,
        });
        const opened = await controller.selectExactBoundActionInput({
            action: { pluginId: 'acme.channels', localId: 'native-source' }, expectedOccurrenceId: 'contributor-generation-a',
        });
        if (opened.kind !== 'form') throw new Error('expected native chooser');
        opened.form.replaceInput({ credentialRef: service });
        expect((await opened.form.submit()).kind).toBe('settled');
        const selected = await opened.result;
        expect(selected).toMatchObject({ kind: 'submitted', connectedAccount: { kind: 'none' },
            input: { nativeService: service } });
        if (selected.kind !== 'submitted') throw new Error('expected submitted native input');
        expect(reconstructPluginUiSelectedActionInput(selected)).toEqual({ nativeService: service });
        expect(resolveConnectedAccountOptions).toHaveBeenCalledTimes(1);
    });

    it('opens a successful empty Connected Account result with its derived empty marker', async () => {
        const resolveConnectedAccountOptions = vi.fn().mockResolvedValue({
            supported: true,
            result: { ok: true, options: [] },
        });
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({
                id: 'configure-account',
                inputHints: {
                    fields: [{
                        path: 'credentialRef',
                        title: 'Account',
                        widget: 'select',
                        connectedAccountOptions: true,
                    }],
                },
            })]),
            dispatch: vi.fn(),
            resolveConnectedAccountOptions,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected eligible Action');

        const opened = await controller.open(entry);
        if (opened.kind !== 'form') throw new Error('expected an openable empty Action form');

        const field = opened.form.presentation.inputHints.fields[0];
        expect(field).toMatchObject({
            path: 'credentialRef',
            options: [],
            resolvedEmptyConnectedAccountOptions: true,
        });
        expect(field).not.toHaveProperty('connectedAccountOptions');
    });

    it('carries the host setup scope for an empty Connected Account field onto the form', async () => {
        const service = { pluginId: 'acme.channels', localId: 'telegram' };
        const purpose = { consumer: { pluginId: service.pluginId, localId: 'configure-account' }, purpose: 'select-account' };
        const resolveConnectedAccountOptions = vi.fn().mockResolvedValue({
            supported: true,
            result: { ok: true, options: [], service, purpose },
        });
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({
                id: 'configure-account',
                inputHints: { fields: [{ path: 'credentialRef', title: 'Account', widget: 'select', connectedAccountOptions: true }] },
            })]),
            dispatch: vi.fn(),
            resolveConnectedAccountOptions,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected eligible Action');

        const opened = await controller.open(entry);
        if (opened.kind !== 'form') throw new Error('expected an openable empty Action form');

        expect(opened.form.presentation.connectedAccountSetup).toEqual({ credentialRef: { service, purpose } });
    });

    it('keeps a successful empty Connected Account result open through the exact-bound form path', async () => {
        const resolveConnectedAccountOptions = vi.fn().mockResolvedValue({
            supported: true,
            result: { ok: true, options: [] },
        });
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({
                id: 'configure-account',
                surfaces: ['plugin'],
                inputHints: {
                    fields: [{
                        path: 'credentialRef',
                        title: 'Account',
                        widget: 'select',
                        connectedAccountOptions: true,
                    }],
                },
            })]),
            dispatch: vi.fn(),
            resolveConnectedAccountOptions,
        });

        const opened = await controller.selectExactBoundActionInput({
            action: { pluginId: 'acme.channels', localId: 'configure-account' },
            expectedOccurrenceId: 'contributor-generation-a',
        });
        if (opened.kind !== 'form') throw new Error('expected an openable exact-bound Action form');

        const field = opened.form.presentation.inputHints.fields[0];
        expect(field).toMatchObject({
            path: 'credentialRef',
            options: [],
            resolvedEmptyConnectedAccountOptions: true,
        });
        expect(field).not.toHaveProperty('connectedAccountOptions');
    });

    it('rejects deferred Connected Account options when the exact machine host changes', async () => {
        let settleOptions: (value: MachinePluginActionFormConnectedAccountOptionsResult) => void = () => {
            throw new Error('Connected Account options promise was not initialized');
        };
        const pendingOptions = new Promise<MachinePluginActionFormConnectedAccountOptionsResult>((resolve) => {
            settleOptions = resolve;
        });
        const resolveConnectedAccountOptions = vi.fn(async () => await pendingOptions);
        const configure = action({
            id: 'configure-account',
            inputHints: {
                fields: [{
                    path: 'credentialRef',
                    title: 'Account',
                    widget: 'select',
                    connectedAccountOptions: true,
                }],
            },
        });
        let current = snapshot([configure]);
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            resolveConnectedAccountOptions,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected eligible Action');

        const opening = controller.open(entry);
        await vi.waitFor(() => expect(resolveConnectedAccountOptions).toHaveBeenCalledOnce());

        current = {
            ...current,
            host: {
                ...current.host,
                machineId: 'machine-b',
                serverId: 'server-b',
            },
        };
        settleOptions({
            supported: true,
            result: {
                ok: true,
                options: [{
                    value: {
                        service: { pluginId: 'com.acme.accounts', localId: 'service' },
                        accountId: 'account-a',
                    },
                    label: 'Account A',
                }],
            },
        });

        await expect(opening).resolves.toEqual({
            kind: 'stale',
            reason: 'host_retired',
        });
    });

    it('rejects deferred Connected Account options when the current session changes', async () => {
        let settleOptions: (value: MachinePluginActionFormConnectedAccountOptionsResult) => void = () => {
            throw new Error('Connected Account options promise was not initialized');
        };
        const pendingOptions = new Promise<MachinePluginActionFormConnectedAccountOptionsResult>((resolve) => {
            settleOptions = resolve;
        });
        const resolveConnectedAccountOptions = vi.fn(async () => await pendingOptions);
        const configure = action({
            id: 'configure-account',
            inputHints: {
                fields: [{
                    path: 'credentialRef',
                    title: 'Account',
                    widget: 'select',
                    connectedAccountOptions: true,
                }],
            },
        });
        let current = snapshot([configure]);
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            resolveConnectedAccountOptions,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected eligible Action');

        const opening = controller.open(entry);
        await vi.waitFor(() => expect(resolveConnectedAccountOptions).toHaveBeenCalledOnce());

        current = {
            ...current,
            host: {
                ...current.host,
                sessionId: 'session-b',
            },
        };
        settleOptions({
            supported: true,
            result: {
                ok: true,
                options: [{
                    value: {
                        service: { pluginId: 'com.acme.accounts', localId: 'service' },
                        accountId: 'account-a',
                    },
                    label: 'Account A',
                }],
            },
        });

        await expect(opening).resolves.toEqual({
            kind: 'stale',
            reason: 'host_retired',
        });
    });

    it('keeps deferred Connected Account options current when only a peer changes the aggregate projection generation', async () => {
        let settleOptions: (value: MachinePluginActionFormConnectedAccountOptionsResult) => void = () => {
            throw new Error('Connected Account options promise was not initialized');
        };
        const pendingOptions = new Promise<MachinePluginActionFormConnectedAccountOptionsResult>((resolve) => {
            settleOptions = resolve;
        });
        const resolveConnectedAccountOptions = vi.fn(async () => await pendingOptions);
        const configure = action({
            id: 'configure-account',
            occurrenceId: 'configure-account-occurrence-a',
            inputHints: {
                fields: [{
                    path: 'credentialRef',
                    title: 'Account',
                    widget: 'select',
                    connectedAccountOptions: true,
                }],
            },
        });
        let current = snapshot([configure]);
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            resolveConnectedAccountOptions,
        });
        const [entry] = controller.list({ placement: 'primary', scope: 'session' });
        if (!entry) throw new Error('expected eligible Action');

        const opening = controller.open(entry);
        await vi.waitFor(() => expect(resolveConnectedAccountOptions).toHaveBeenCalledOnce());

        const nextGeneration = GENERATION + 1;
        const next = snapshot([configure]);
        current = {
            ...next,
            pluginProjectionById: {
                'acme.channels': plugin({ actions: [configure], generation: nextGeneration }),
            },
            host: next.host,
        };
        settleOptions({ supported: true, result: { ok: true, options: [] } });

        await expect(opening).resolves.toMatchObject({ kind: 'form' });
    });

    it('does not let an opened message Action form migrate to a different Message reference', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { completed: true } });
        const initialMessageReference = {
            v: 1 as const,
            sessionId: SESSION_ID,
            messageId: 'message-a',
            observedRevision: 'revision-a',
        };
        let current: PluginContributedActionCurrentSnapshot = {
            ...snapshot([action({
                id: 'configure-message',
                placementBindings: ['rowAction'],
                scopes: ['message'],
                inputHints: {
                    fields: [{ path: 'token', title: 'Token', widget: 'secret', required: true }],
                },
            })]),
            host: {
                ...snapshot([]).host,
                messageActionReference: initialMessageReference,
            },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });
        const [entry] = controller.list({ placement: 'rowAction', scope: 'message' });
        if (!entry) throw new Error('expected eligible Action');
        const opened = await controller.open(entry);
        if (opened.kind !== 'form') throw new Error('expected form Action');

        current = {
            ...current,
            host: {
                ...current.host,
                messageActionReference: {
                    ...initialMessageReference,
                    messageId: 'message-b',
                    observedRevision: 'revision-b',
                },
            },
        };
        opened.form.replaceInput({ token: 'must-not-cross-message-boundary' });

        await expect(opened.form.submit()).resolves.toEqual({
            kind: 'stale',
            reason: 'action_retired',
        });
        expect(dispatch).not.toHaveBeenCalled();
        expect(opened.form.getInput()).toEqual({});
    });

    it('does not repurpose semantic Action placements as a session-presentation fallback', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { connected: true } });
        const semanticOnly = { pluginId: 'acme.channels', localId: 'semantic-only' };
        const mixed = { pluginId: 'acme.channels', localId: 'mixed' };
        const initial = snapshot([
            action({
                id: semanticOnly.localId,
                placementBindings: ['composer.primary'],
            }),
            action({
                id: mixed.localId,
                // Preserve declaration ordering within the retained legacy
                // route; the semantic binding remains owned by Composer.
                placementBindings: ['composer.primary', 'primary'],
            }),
        ]);
        const current: PluginContributedActionCurrentSnapshot = {
            ...initial,
            host: {
                ...initial.host,
                // A shared Session snapshot may have a Composer supplier, but
                // a legacy presentation must not consume it as its own arm.
                currentComposerIntent: () => ({
                    composer: { kind: 'session', sessionId: SESSION_ID },
                    revision: 9,
                }),
            },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });

        expect(controller.isSessionReferenceAvailable(semanticOnly)).toBe(false);
        await expect(controller.openSessionReference(semanticOnly)).resolves.toEqual({
            kind: 'stale',
            reason: 'action_retired',
        });
        expect(dispatch).not.toHaveBeenCalled();

        expect(controller.isSessionReferenceAvailable(mixed)).toBe(true);
        await expect(controller.openSessionReference(mixed)).resolves.toEqual({
            kind: 'direct',
            action: expect.objectContaining({
                identity: mixed,
                placement: 'primary',
            }),
            outcome: { ok: true, result: { connected: true } },
        });
        expect(dispatch).toHaveBeenCalledOnce();
        expect(dispatch.mock.calls[0]?.[0]).not.toHaveProperty('invocation');
    });

    it('opens a current session action reference with input omitted and rejects a non-session replacement', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { connected: true } });
        const reference = { pluginId: 'acme.channels', localId: 'connect-account' };
        let current: PluginContributedActionCurrentSnapshot = {
            ...snapshot([action({ id: 'connect-account', scopes: ['session'] })]),
            host: {
                ...snapshot([]).host,
            },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => current,
            dispatch,
        });

        expect(controller.isSessionReferenceAvailable(reference)).toBe(true);
        await expect(controller.openSessionReference(reference)).resolves.toEqual({
            kind: 'direct',
            action: expect.objectContaining({ identity: reference }),
            outcome: { ok: true, result: { connected: true } },
        });
        const dispatchInput = dispatch.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(dispatchInput).toMatchObject({ action: reference });
        expect(dispatchInput).not.toHaveProperty('input');
        expect(dispatchInput).not.toHaveProperty('callerPluginId');
        expect(dispatchInput).not.toHaveProperty('callerContributionLocalId');

        current = snapshot([action({ id: 'connect-account', scopes: ['message'] })]);
        expect(controller.isSessionReferenceAvailable(reference)).toBe(false);
        await expect(controller.openSessionReference(reference)).resolves.toEqual({
            kind: 'stale',
            reason: 'action_retired',
        });
        expect(dispatch).toHaveBeenCalledTimes(1);
    });

    it('opens a current session reference form only when input is omitted, dispatching explicit input unchanged', async () => {
        const dispatch = vi.fn().mockResolvedValue({ ok: true, result: { configured: true } });
        const reference = { pluginId: 'acme.channels', localId: 'configure-account' };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot([action({
                id: 'configure-account',
                inputHints: {
                    fields: [{
                        path: 'endpoint',
                        title: 'Endpoint',
                        widget: 'url',
                        required: true,
                    }],
                },
            })]),
            dispatch,
        });

        const opened = await controller.openSessionReference(reference);
        expect(opened.kind).toBe('form');
        expect(dispatch).not.toHaveBeenCalled();
        if (opened.kind !== 'form') throw new Error('Expected a Session reference form');
        opened.form.replaceInput({ endpoint: 'https://channels.example.test' });
        await expect(opened.form.submit()).resolves.toEqual({ kind: 'settled',
            outcome: { ok: true, result: { configured: true } } });
        expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({
            action: reference, input: { endpoint: 'https://channels.example.test' },
        }));

        await expect(controller.openSessionReference(reference, null)).resolves.toEqual({
            kind: 'direct',
            action: expect.objectContaining({ identity: reference }),
            outcome: { ok: true, result: { configured: true } },
        });
        expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({
            action: reference,
            input: null,
        }));

        await expect(controller.openSessionReference(reference, {
            endpoint: 'https://channels.example.test',
        })).resolves.toEqual({
            kind: 'direct',
            action: expect.objectContaining({ identity: reference }),
            outcome: { ok: true, result: { configured: true } },
        });
        expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({
            action: reference,
            input: { endpoint: 'https://channels.example.test' },
        }));
    });

    it('indexes pluginProjectionById by placement and scope once per projection reference so repeated message-row listings do not rescan unrelated plugins', () => {
        let unrelatedActionReads = 0;
        const unrelatedActions = [action({ id: 'open-dashboard', placementBindings: ['primary'], scopes: ['session'] })];
        const pluginsById: Record<string, PluginProjectionEntry> = {};
        for (let i = 0; i < 40; i += 1) {
            const entry = plugin({ pluginId: `acme.unrelated-${i}`, actions: unrelatedActions });
            Object.defineProperty(entry, 'actions', {
                enumerable: true,
                get() {
                    unrelatedActionReads += 1;
                    return unrelatedActions;
                },
            });
            pluginsById[entry.pluginId] = entry;
        }
        const rowAction = action({ id: 'copy-quote', placementBindings: ['rowAction'], scopes: ['message'] });
        const slashAction = action({
            id: 'quick-note',
            placementBindings: ['composer.slash'],
            scopes: ['session'],
            slash: { tokens: ['/note'] },
        });
        const matchingPlugin = plugin({ pluginId: 'acme.message-tools', actions: [rowAction, slashAction] });
        pluginsById[matchingPlugin.pluginId] = matchingPlugin;

        const base: PluginContributedActionCurrentSnapshot = {
            ...snapshot([rowAction, slashAction], {
                pluginId: 'acme.message-tools',
                pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION,
            }),
            pluginProjectionById: pluginsById,
            resolveContributedAction: (identity) => {
                if (identity.pluginId !== 'acme.message-tools') return null;
                const found = [rowAction, slashAction].find((item) => item.id === identity.localId);
                return found ? projectedDaemonAction(identity.pluginId, found) : null;
            },
        };
        const controller = createPluginContributedActionController({ resolveCurrent: () => base });

        for (let i = 0; i < 20; i += 1) {
            expect(controller.list({ placement: 'rowAction', scope: 'message' }).map((a) => a.identity.localId))
                .toEqual(['copy-quote']);
            expect(controller.list({ placement: 'contextMenu', scope: 'message' })).toEqual([]);
            expect(controller.listSlashCommands().map((a) => a.identity.localId)).toEqual(['quick-note']);
        }
        // Unrelated plugins are scanned once to build the projection index, never per message-row render.
        expect(unrelatedActionReads).toBe(40);

        // Live enabled changes on a matched plugin are still respected without stale results.
        (matchingPlugin as { enabled: boolean | null }).enabled = false;
        expect(controller.list({ placement: 'rowAction', scope: 'message' })).toEqual([]);
        expect(controller.listSlashCommands()).toEqual([]);
    });

});
