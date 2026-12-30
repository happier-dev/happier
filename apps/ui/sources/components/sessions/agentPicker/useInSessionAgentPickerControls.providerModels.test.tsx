import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SESSION_CONTINUATION_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { AgentInputChipPickerPanel } from '@/components/sessions/agentInput/components/AgentInputChipPickerPanel';
import { sessionModelSelectionKey } from '@/components/sessions/modelPicker/sessionModelSelectionKey';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createConnectedPurposeCatalogHttpBoundary } from '@/dev/testkit/harness/connectedAccountCatalogBoundary';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import {
    createExperimentalProviderModelProjectionFixture,
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installBundledProviderDeclarationsRpcBoundary,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { publishSessionDraftPickerFixture } from '@/dev/testkit/harness/sessionDraftPickerPresentation';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { buildCustomProviderTemplate, createCustomProviderDraft } from '@/providers/authoring/state';
import * as machineActionTransport from '@/sync/api/externalActionAccountTransport';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';

import { useInSessionAgentPickerControls } from './useInSessionAgentPickerControls';

const rpc = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();

const SESSION_ID = 'c123456789012345678901234';
const MACHINE_ID = 'machine-1';
const HOME_ID = 'srv_continuation_provider_picker';
const RUNNING_AGENT = 'agent:happier.agent.claude/claude';
const TARGET_AGENT = 'agent:happier.agent.codex/codex';
const entries = getResolvedBackendCatalogEntries({ enabledAgentIds: ['claude', 'codex'] });
const custodian = { accountId: 'picker-owner', displayName: 'Machine owner' };
const executeMachineAction = machineActionTransport.executeOriginalAccountMachineAction;

function modelRow(connectionId: string, modelId: string) {
    return `model-picker-overlay-option:${sessionModelSelectionKey({
        agentTargetKey: TARGET_AGENT, providerConnectionId: ProviderConnectionIdSchema.parse(connectionId), modelId,
    })}`;
}

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
    await account.reset();
    rpc.reset();
});

describe('Provider models when changing Agent in a running Session', () => {
    it.each(['owner', 'guest'] as const)('reads the %s’s models once on choosing the alternate Agent', async viewer => {
        const guest = viewer === 'guest';
        const accountId = guest ? 'picker-guest' : custodian.accountId;
        const connectionId = ProviderConnectionIdSchema.parse(`pc_${viewer}`);
        const machine = createMachineFixture({ id: MACHINE_ID, active: true, activeAt: Date.now(),
            ...(guest ? {
                isShared: true, accessClass: 'restricted' as const,
                access: { custodian, role: 'use' as const, resourceMode: 'plain' as const, accessState: 'ready' as const },
                managedMachineRef: { homeId: HOME_ID, managedId: 'shared-computer' },
            } : {}),
        });
        const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'),
            name: 'Saved models', baseUrl: 'https://models.example/v1', requiresApiKey: false,
        });
        const features = createRootLayoutFeaturesResponse({ features: {
            sessions: { enabled: true, agentSwitching: { enabled: true } }, providers: { enabled: true },
        }, capabilities: { serverIdentity: { serverIdentityId: HOME_ID } } });
        rpc.state.machines.push(machine);
        installBundledProviderDeclarationsRpcBoundary(rpc);
        const machineProjection = vi.fn(() => ({
            ...createExperimentalProviderModelProjectionFixture({
                agentTargetKey: TARGET_AGENT, connectionId: 'pc_owner', modelId: 'owner-model',
            }),
            combinedProjection: { savedConnections: { status: 'success', groupCount: 1 }, managedSources: { status: 'success' } },
        }));
        rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, machineProjection);
        const sync = await loadSyncSingletonForTests();
        const scope = await account.restore({ accountId, currentAccount: true, serverIdentityId: HOME_ID, machines: [machine],
            features, waivedActions: ['providers.connections.enabled.set'],
            catalog: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{
                v: 1, id: connectionId, source: { kind: 'custom', template }, role: 'named',
                displayName: 'Saved models', displayNameMode: 'custom', deployment: { kind: 'external' },
                revision: 1, createdAt: 1, updatedAt: 1,
            }], modelPickerVisibilityByConnectionId: { [connectionId]: true } },
        });
        const session = publishSessionDraftPickerFixture(scope, SESSION_ID);
        account.home.answer(scope.serverId, `/v2/sessions/${SESSION_ID}`, {
            body: createPlainSessionByIdResponseFixture({ ...session, active: true }),
        });
        const purposes = createConnectedPurposeCatalogHttpBoundary();
        account.home.answer(scope.serverId, purposes.path, { select: async (_body, request) => {
            const response = await purposes.handle(request.url, request.init);
            return { body: await response!.json() };
        } });
        await purposes.hydrate(scope);
        const machineBoundary = { machineId: MACHINE_ID, machine, tokenEpoch: 0,
            ...(guest ? { custodian, sharedMachineRole: 'use' as const, accessClass: 'restricted' as const } : {}),
        };
        // The daemon answers whether this exact target can continue the running Session.
        // Leave the picker, Action admission, Session lookup and Provider transports real.
        const inspect = vi.fn((_request: { accountId: string; machineId: string; input: unknown }) => ({
            ok: true as const, result: { status: 'batch', inspections: [{
                status: 'answered', inspection: { type: 'available', protocolVersion: 1, sameSessionTransition: true },
            }] },
        }));
        vi.spyOn(machineActionTransport, 'executeOriginalAccountMachineAction').mockImplementation(async params => (
            params.actionId === SESSION_CONTINUATION_INSPECT_ACTION_ID_V1
                ? inspect({ accountId: params.account.accountId, machineId: params.machineId, input: params.input })
                : executeMachineAction(params)
        ));
        if (guest) {
            await answerExternalActionAccountForHome(account.home, scope.serverId, {
                ...machineBoundary, actionId: 'providers.connections.enabled.set', execute: () => { throw new Error('Expected requester Account enable'); },
            });
            await answerExternalActionAccountForHome(account.home, scope.serverId, {
                ...machineBoundary, actionId: 'providers.models.projection', execute: () => { throw new Error('Expected requester Account projection'); },
            });
            const executor = createDefaultActionExecutor();
            for (const grant of ['account', 'machine'] as const) {
                const result = await executor.execute('providers.connections.enabled.set', {
                    action: 'setEnabled', scope: grant, enabled: true, connectionId, ...(grant === 'machine' ? { machineId: MACHINE_ID } : {}),
                }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                    serverId: scope.serverId, expectedAccountId: scope.accountId });
                expect(result).toMatchObject({ ok: true });
            }
        }

        const guestModels = vi.fn(() => Response.json({ object: 'list', data: [{ id: 'guest-model', object: 'model' }] }));
        const restoreFetch = pushRuntimeFetchOverlay(next => async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.origin === 'https://models.example' && url.pathname === '/v1/models') return guestModels();
            return next(input, init);
        });
        const credentials = account.credentials;
        if (!credentials) throw new Error('Expected the picker Account credentials');

        function Picker() {
            const controls = useInSessionAgentPickerControls({
                sessionId: SESSION_ID, accountScope: scope, currentAgentId: 'claude', currentAgentLabel: 'Claude',
                projectionCurrent: true, entries, featureDecision: { state: 'enabled' },
                source: { currentBackendTargetKey: RUNNING_AGENT, storageKind: 'persisted',
                    canEditSession: true, machinePresence: 'online', namesNoMachine: false, hasConversationToCarry: true },
                machine: { machineId: MACHINE_ID, serverId: scope.serverId, connectionGeneration: 1, daemonGeneration: 1 },
                detail: { machineId: MACHINE_ID, capabilityServerId: scope.serverId, cwd: '/repo' },
            });
            React.useEffect(() => controls.onAgentPickerVisibilityChange(true), [controls.onAgentPickerVisibilityChange]);
            return <AgentInputChipPickerPanel
                title="Agent"
                options={controls.composeAgentPickerOptions([{ id: RUNNING_AGENT, label: 'Claude' }])}
                selectedOptionId={controls.agentPickerSelectedOptionId ?? RUNNING_AGENT}
                onSelect={() => {}}
                onRequestClose={() => {}}
            />;
        }

        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><Picker /></InjectedAuthProvider>);
            const otherAgent = `agent-input-chip-picker.option:${TARGET_AGENT}`;
            await waitForHomeGovernance(() => {
                expect(inspect).toHaveBeenCalledWith({
                    accountId, machineId: MACHINE_ID, input: expect.objectContaining({ sessionId: SESSION_ID }),
                });
                expect(screen.findByType(AgentInputChipPickerPanel).props.options)
                    .toContainEqual(expect.objectContaining({ id: TARGET_AGENT, disabled: false }));
            });
            expect(machineProjection).not.toHaveBeenCalled();
            expect(guestModels).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync(otherAgent);
            await waitForHomeGovernance(() => {
                expect(guestModels, 'requests to the guest Provider').toHaveBeenCalledTimes(guest ? 1 : 0);
                expect(machineProjection, 'requests to the Machine').toHaveBeenCalledTimes(guest ? 0 : 1);
                expect(screen.findByTestId(modelRow(connectionId, `${viewer}-model`))).not.toBeNull();
            });
            await flushHookEffects();
            expect(guestModels).toHaveBeenCalledTimes(guest ? 1 : 0);
            expect(machineProjection).toHaveBeenCalledTimes(guest ? 0 : 1);
            if (guest) expect(screen.findByTestId(modelRow('pc_owner', 'owner-model'))).toBeNull();
        } finally {
            restoreFetch();
            sync.dispose();
        }
    });
});
