import * as React from 'react';
import { act } from 'react-test-renderer';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_MODEL_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { t } from '@/text';
import { describeBulkRowReason } from '../../bulkCompose/bulkSessionComposePresentation';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkflowStepExecutionSelectionSchema, type WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';
import { WorkflowReplayAgentOverrideV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { SessionModelSelectionSchema } from '@happier-dev/protocol/providers/selection/v2';
import { sessionModelPickerValueFromRef, sessionModelSelectionKey } from '@/components/sessions/modelPicker/sessionModelSelectionKey';
import { WorkflowRunAgentOverrideField, type WorkflowRunAgentChoice } from '@/components/workflows/run/WorkflowRunAgentOverrideField';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import type { AgentInputChipPickerOption } from '@/components/sessions/agentInput/components/AgentInputChipPickerTypes';
import { TeamCredentialResourceCatalogEntryV1Schema, TeamCredentialResourceDiscoverInputV1Schema } from '@happier-dev/protocol/teams';
import { matchesTeamCredentialProviderApplicationV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { DaemonProviderModelProjectionRequestV1Schema, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { renderHook, renderScreen as renderAppScreen, standardCleanup, teamSummaryFixture, createRootLayoutFeaturesResponse, createMachineFixture } from '@/dev/testkit';
import { installAgentInputCommonModuleMocks } from '@/components/sessions/agentInput/agentInputTestHelpers';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness, createProviderModelProjectionFixture,
    installProviderSettingsRpcBoundary, installBundledProviderDeclarationsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';

installAgentInputCommonModuleMocks();
vi.mock('expo-image', () => ({ Image: 'Image' }));
// Native portal measurement is the system boundary; the controlled picker stays real.
vi.mock('@/components/ui/popover', async importOriginal => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal);
});
const rpc = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(rpc);
installBundledProviderDeclarationsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');

function renderScreen(element: React.ReactElement) {
    return renderAppScreen(<InjectedAuthProvider credentials={account.credentials}>{element}</InjectedAuthProvider>);
}
const { useSessionAuthoringEnginePicker } = await import('./useSessionAuthoringEnginePicker');
const { useBulkSessionComposer } = await import('../bulk/useBulkSessionComposer');
const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
const { applySetupAuthoringSelection, EMPTY_SESSION_SETUP, readSetupAuthoringSelection } = await import('../customAgent/setupAuthoringSelection');
afterEach(async () => { await standardCleanup(); await account.reset(); });

async function restoreTeamModelContext(sessionUsePolicy: 'personal_allowed' | 'team_context_required' = 'personal_allowed',
    deliveryMode: 'brokered' | 'vendor-native' | 'direct' = 'brokered') {
    const customDirect = deliveryMode === 'direct';
    const agentTargetKey = 'agent:happier.agent.codex/codex';
    const pluginResource = TeamCredentialResourceCatalogEntryV1Schema.parse({
        id: 'qa-ent-1107-sd-muse', teamId: 'team-b', displayName: {
            content: { t: 'plain', v: 'Team Muse' }, recipientEnvelope: null, legacyPlaintext: true,
        }, resourceRevision: 1,
        readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
        allowedRoutes: [deliveryMode], directMaterialState: 'revoked', sessionUsePolicy,
        connectedServiceSelections: [], sourcePresentation: { kind: 'connected_service',
            service: { pluginId: 'happier.agent.muse', localId: 'muse-account' } },
        providerModels: [{ selection: { kind: 'team_credential_provider_model', resourceId: 'qa-ent-1107-sd-muse',
            teamId: 'team-b', expectedResourceRevision: 1, agentTargetKey, modelId: 'muse-spark-1.3-contributor', deliveryMode },
            descriptor: { id: 'muse-spark-1.3-contributor', name: 'Muse contributor', modelOptions: [{
                id: 'reasoning_effort', name: 'Reasoning effort', type: 'select', currentValue: 'max',
                options: [{ value: 'minimal', name: 'Minimal' }, { value: 'max', name: 'Max' }],
            }] },
            application: { agentTargetKey, implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
                endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' },
            sourceRevision: 'catalog-228', availability: 'available' }],
    });
    const pluginModel = pluginResource.providerModels[0]!;
    const resource: typeof pluginResource = customDirect ? { ...pluginResource,
        displayName: { content: { t: 'plain', v: 'Custom gateway' }, recipientEnvelope: null, legacyPlaintext: true },
        mayBroker: false, mayReceiveDirect: true, directMaterialState: 'current',
        sourcePresentation: { kind: 'provider', provider: null },
        providerModels: [{ ...pluginModel, descriptor: { ...pluginModel.descriptor, name: 'Gateway model' },
            application: { kind: 'custom_direct', agentTargetKey, endpointTemplateId: 'responses', protocol: 'openai-responses' },
            direct: { sourceMemberKey: 'fixture-member', sourceVersion: 'fixture-source-version' },
        }],
    } : pluginResource;
    const genericResource = customDirect ? { ...resource, providerModels: [] } : resource;
    rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, async ({ payload }) => {
        const request = DaemonProviderModelProjectionRequestV1Schema.parse(payload);
        return createProviderModelProjectionFixture({ agentTargetKey, groups: [],
            teamCredentialResources: customDirect ? request.teamCredentialResources ?? [] : [resource],
        });
    });
    rpc.setResponse(RPC_METHODS.CAPABILITIES_INVOKE, { ok: true, result: { availableModels: [{ id: 'gpt-6-luna', name: 'GPT 6 Luna' }],
        supportsFreeform: false, runtimeDescriptorV1Accepted: true, source: 'dynamic' } });
    const { serverId } = await account.restore({ accountId: 'account-b',
        machines: [createMachineFixture({ id: 'machine-a', activeAt: Date.now() })], features: createRootLayoutFeaturesResponse({ features: {
        providers: { enabled: true }, teams: { enabled: true, credentialResources: { enabled: true, externalApi: { enabled: false } } },
    } }), httpAnswers: {
        [ACP_CATALOG_ROWS_ROUTE_V1]: { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: { v: 1, definitions: [] } } } },
        '/v1/teams/list': { body: { items: [teamSummaryFixture({ id: 'team-b' })], nextCursor: null } },
        '/v1/teams/credential-resources/entitled/list': { body: { resources: [genericResource], nextCursor: null } },
        '/v1/teams/credential-resources/entitled/discover': { select: value => {
            const { application, applications, executionMachineId } = TeamCredentialResourceDiscoverInputV1Schema.parse(value);
            const page = (requested?: typeof application) => ({
                resources: [{ ...resource, providerModels: requested && (!customDirect || executionMachineId === 'machine-a')
                    ? resource.providerModels.filter(model => matchesTeamCredentialProviderApplicationV1(requested, model.application))
                    : [] }],
                nextCursor: null,
            });
            return { body: { ...page(application), failures: [],
                ...(applications ? { applicationPages: applications.map(page) } : {}) } };
        } },
    } });
    const entry = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] })[0]!;
    const values = WorkflowStepExecutionSelectionSchema.parse({ agentTarget: { kind: 'agent',
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        sessionConfigOptionOverrides: { v: 1, updatedAt: 1, overrides: { reasoning_effort: { value: 'minimal', updatedAt: 1 } } },
    });
    return { resource, serverId, entry, values, agentTargetKey };
}

it.each(['personal_allowed', 'team_context_required'] as const)('offers a standalone task only eligible Team models (%s)', async (policy) => {
    const { resource, serverId, entry, values } = await restoreTeamModelContext(policy);
    const { LlmTaskRunnerControls } = await import('@/components/settings/llmTasks/LlmTaskRunnerPicker');
    const { AgentInputChipPickerPopover } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPopover');
    const onChange = vi.fn();
    const screen = await renderScreen(<LlmTaskRunnerControls task="deploy_suggestion"
        value={{ v: 1, mode: 'auto' }} machineId="machine-a" serverId={serverId} onChange={onChange} facts={{
            agentPickerContext: { machineId: 'machine-a', serverId, directory: '/repo' },
            agentTargets: [{ id: entry.backendTargetKey, label: 'Codex', target: values.agentTarget!, agentId: 'codex',
                noTools: true, pickerEntry: entry }],
        }} />);
    const popover = screen.findAllByType(AgentInputChipPickerPopover)[0];
    const options: readonly AgentInputChipPickerOption[] = popover?.props.options ?? [];
    const detail = options.find(option => option.id === entry.backendTargetKey)?.renderDetailContent?.({ onRequestClose: () => {} });
    if (!React.isValidElement(detail)) throw new Error('missing_runner_model_detail');
    const modelScreen = await renderScreen(detail);
    const { kind: _kind, ...ref } = resource.providerModels[0]!.selection;
    const row = `model-picker-overlay-option:${sessionModelSelectionKey(resource.providerModels[0]!.selection)}`;
    if (policy === 'team_context_required') {
        const unavailable = 'selection-list-section-disclosure:unavailable';
        await vi.waitFor(() => expect(modelScreen.findByTestId(unavailable)).toBeTruthy());
        await modelScreen.pressByTestIdAsync(unavailable);
        expect(modelScreen.findByTestId(row)?.props.disabled).toBe(true);
        expect(modelScreen.findByTestId(row)?.props.accessibilityLabel).toMatch(/Team work only/i);
        return;
    }
    await vi.waitFor(() => expect(modelScreen.findByTestId(row)?.props.disabled).toBe(false));
    await modelScreen.pressByTestIdAsync(row);
    await vi.waitFor(() => expect(onChange.mock.lastCall?.[0]).toMatchObject({ modelSelection: { source: 'team_resource', ...ref } }));
});

it.each(['brokered', 'direct'] as const)('offers a %s Team provider model and round-trips its exact application', async deliveryMode => {
    const { resource, serverId, entry, values, agentTargetKey } = await restoreTeamModelContext('personal_allowed', deliveryMode);
    const onChangeFields = vi.fn();
    const hook = await renderHook((authored: WorkflowStepExecutionSelection) => useSessionAuthoringEnginePicker({ values: authored, onChangeFields, facts: {
        agentPickerContext: { machineId: 'machine-a', serverId, directory: '/repo' },
        agentTargets: [{ id: entry.backendTargetKey, label: 'Codex', target: values.agentTarget!, agentId: 'codex', pickerEntry: entry }],
    } }), { initialProps: values });
    expect(account.home.requestsFor('/v1/teams/credential-resources/entitled/discover')).toHaveLength(0);
    const detail = hook.getCurrent().options[0]?.renderDetailContent?.({ onRequestClose: () => {} });
    if (!React.isValidElement(detail)) throw new Error('missing_picker_detail');
    const screen = await renderScreen(detail);
    const testID = `model-picker-overlay-option:${sessionModelSelectionKey(resource.providerModels[0]!.selection)}`;
    await vi.waitFor(() => {
        const row = screen.findByTestId(testID);
        expect(row).not.toBeNull();
        expect(row?.props.disabled).toBe(false);
    });
    onChangeFields.mockClear();
    await screen.pressByTestIdAsync(testID);
    await vi.waitFor(() => expect(onChangeFields).toHaveBeenCalled());
    const saved = WorkflowStepExecutionSelectionSchema.parse({ ...values, ...onChangeFields.mock.lastCall?.[0] });
    expect(saved.modelSelection).toBeNull();
    expect(saved.sessionConfigOptionOverrides?.overrides.reasoning_effort?.value).toBe('minimal');
    expect(saved.teamCredentialBindings).toEqual([{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
        teamId: 'team-b', expectedResourceRevision: 1, deliveryMode, providerModelSelection: {
            agentTargetKey, modelId: 'muse-spark-1.3-contributor', application: resource.providerModels[0]!.application,
            executionMachineId: 'machine-a',
        } }]);
    await screen.unmount();
    await hook.rerender(saved);
    const reopenedDetail = hook.getCurrent().options[0]?.renderDetailContent?.({ onRequestClose: () => {} });
    if (!React.isValidElement(reopenedDetail)) throw new Error('missing_reopened_picker_detail');
    const reopened = await renderScreen(reopenedDetail);
    await vi.waitFor(() => expect(reopened.findByTestId(testID.replace('option:', 'option-selected-indicator:'))).not.toBeNull());
});

it.each(['team', 'default'] as const)('sends and retries the %s model chosen for Bulk Compose', async choice => {
    const { resource, serverId, entry, values } = await restoreTeamModelContext();
    const teamModel = resource.providerModels[0]!.selection;
    const agentTarget = values.agentTarget!;
    const agentId = 'happier.agent.codex/codex';
    const addresses = ['first', 'second'].map(sessionId => ({ serverId, sessionId }));
    const machineId = 'machine-a';
    const targets = addresses.map(address => ({ address, agentId, agentTarget, machineId }));
    const facts = { agentPickerContext: { machineId, serverId, directory: '/repo' },
        agentTargets: [{ id: entry.backendTargetKey, label: 'Codex', target: agentTarget, agentId: 'codex', pickerEntry: entry }] };
    const engineOptions = [{ id: entry.backendTargetKey, label: 'Codex' }];
    const calls: unknown[] = [];
    let retrying = false;
    const executeConfirmed: NonNullable<Parameters<typeof useBulkSessionComposer>[0]['executeConfirmed']> = async (actionId, input) => {
        calls.push({ actionId, input });
        const recipients = (input as { sessionId: { addresses: typeof addresses } }).sessionId.addresses;
        return { ok: true, result: { kind: 'fanout', results: recipients.map(target => ({
            target,
            result: actionId === SESSION_MODEL_SET_ACTION_ID_V1
                ? !retrying && choice === 'team' && target.sessionId === 'second'
                    ? { ok: false, errorCode: 'model_not_granted', error: 'model_not_granted' }
                    : { ok: true, result: { status: 'intent_updated' } }
                : !retrying && choice === 'default' && target.sessionId === 'second'
                    ? { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' }
                    : { ok: true, result: { status: 'accepted', localId: target.sessionId } },
        })) } };
    };
    const hook = await renderHook(() => {
        const composer = useBulkSessionComposer({ targets, initialText: 'Hello', executeConfirmed });
        const picker = useSessionAuthoringEnginePicker({ values: composer.selection, facts, engineOptions,
            onChangeFields: fields => composer.setSelection({ ...composer.selection, ...fields }) });
        return { composer, picker };
    });
    const openPicker = async () => {
        const detail = hook.getCurrent().picker.options[0]?.renderDetailContent?.({ onRequestClose: () => {} });
        if (!React.isValidElement(detail)) throw new Error('missing_picker_detail');
        return renderScreen(detail);
    };
    const screen = await openPicker();
    const teamRow = `model-picker-overlay-option:${sessionModelSelectionKey(teamModel)}`;
    await vi.waitFor(() => expect(screen.findByTestId(teamRow)?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync(teamRow);
    await screen.unmount();
    if (choice === 'default') {
        const selected = await openPicker();
        await vi.waitFor(() => expect(selected.findByTestId('model-picker-native-source')).toBeTruthy());
        await selected.pressByTestIdAsync('model-picker-native-source');
        await selected.unmount();
    }

    const modelInput = choice === 'team' ? { teamCredentialModel: teamModel } : { modelId: 'default', providerConnectionId: null };
    const sendInput = choice === 'team' ? {} : { modelOverride: null, providerConnectionId: null };
    const sessionId = (recipients: typeof addresses) => ({ selector: 'sessions', addresses: recipients });
    const message = (recipients: typeof addresses) => ({
        actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
        input: { sessionId: sessionId(recipients), message: 'Hello', localId: expect.any(String), ...sendInput },
    });
    await act(async () => { await hook.getCurrent().composer.send(); });
    const initialCalls = calls.splice(0);
    const initialRows = hook.getCurrent().composer.rows;
    retrying = true;
    await act(async () => { await hook.getCurrent().composer.retryFailed(); });

    expect(initialCalls).toEqual([
        { actionId: SESSION_MODEL_SET_ACTION_ID_V1, input: { sessionId: sessionId(addresses), ...modelInput } },
        message(choice === 'team' ? addresses.slice(0, 1) : addresses),
    ]);
    if (choice === 'team') {
        const refused = initialRows.find(row => row.target.sessionId === addresses[1]?.sessionId);
        expect(refused).toMatchObject({ target: addresses[1], state: 'failed',
            code: 'model_not_granted', result: { ok: false, errorCode: 'model_not_granted' } });
        expect(describeBulkRowReason(refused!)).toBe(t('session.pendingMessages.admissionRejected.modelNotGranted'));
    }
    expect(calls).toEqual([
        { actionId: SESSION_MODEL_SET_ACTION_ID_V1, input: { sessionId: sessionId(addresses.slice(1)), ...modelInput } },
        message(addresses.slice(1)),
    ]);
    expect(hook.getCurrent().composer.rows.map(row => row.state)).toEqual(['sent', 'sent']);
});

it.each([false, true])('lists a Team key the cloud provider sets in without offering it to a Workflow step (already saved: %s)', async alreadySaved => {
    const { resource, serverId, entry, values, agentTargetKey } = await restoreTeamModelContext('personal_allowed', 'vendor-native');
    const model = resource.providerModels[0]!;
    const authored = alreadySaved ? WorkflowStepExecutionSelectionSchema.parse({ ...values, modelSelection: null,
        teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id, teamId: 'team-b',
            expectedResourceRevision: 1, deliveryMode: 'vendor-native', providerModelSelection: {
                agentTargetKey, modelId: model.selection.modelId, application: model.application, executionMachineId: 'machine-a' } }] }) : values;
    const onChangeFields = vi.fn();
    const openList = async (forWorkflowStep: boolean) => {
        const hook = await renderHook(() => useSessionAuthoringEnginePicker({ values: authored, onChangeFields, facts: {
            ...(forWorkflowStep ? { forWorkflowStep } : {}),
            agentPickerContext: { machineId: 'machine-a', serverId, directory: '/repo' },
            agentTargets: [{ id: entry.backendTargetKey, label: 'Codex', target: values.agentTarget!, agentId: 'codex', pickerEntry: entry }],
        } }));
        const detail = hook.getCurrent().options[0]?.renderDetailContent?.({ onRequestClose: () => {} });
        if (!React.isValidElement(detail)) throw new Error('missing_picker_detail');
        return renderScreen(detail);
    };
    const row = `model-picker-overlay-option:${sessionModelSelectionKey(model.selection)}`;
    // The same list for a Session the person starts themselves offers it.
    const ownStart = await openList(false);
    await vi.waitFor(() => expect(ownStart.findByTestId(row)?.props.disabled).toBe(false));
    await ownStart.unmount();
    onChangeFields.mockClear();

    const step = await openList(true);
    const unavailable = 'selection-list-section-disclosure:unavailable';
    if (!alreadySaved) {
        await vi.waitFor(() => expect(step.findByTestId(unavailable)).toBeTruthy());
        await step.pressByTestIdAsync(unavailable);
    }
    await vi.waitFor(() => expect(step.findByTestId(row)?.props.disabled).toBe(true));
    expect(step.findByTestId(row)?.props.accessibilityLabel).toContain(t('session.startFailure.teamCredentialBinding.ownStartRequired'));
    // Looking at a saved key never empties it.
    expect(onChangeFields).not.toHaveBeenCalled();
});

it('offers a Team model for a cloud preset with no computer awake, and ties the choice to no computer', async () => {
    const { resource, serverId, entry, values, agentTargetKey } = await restoreTeamModelContext();
    const onChangeFields = vi.fn();
    const hook = await renderHook(() => useSessionAuthoringEnginePicker({ values, onChangeFields, facts: {
        agentPickerContext: { machineId: null, serverId, directory: '/repo', presetAsleep: true },
        agentTargets: [{ id: entry.backendTargetKey, label: 'Codex', target: values.agentTarget!, agentId: 'codex', pickerEntry: entry }],
    } }));
    const detail = hook.getCurrent().options[0]?.renderDetailContent?.({ onRequestClose: () => {} });
    if (!React.isValidElement(detail)) throw new Error('missing_picker_detail');
    const screen = await renderScreen(detail);
    const testID = `model-picker-overlay-option:${sessionModelSelectionKey(resource.providerModels[0]!.selection)}`;
    await vi.waitFor(() => expect(screen.findByTestId(testID)?.props.disabled).toBe(false));
    // The signed-in accounts' models are missing here, so the list says when it is whole.
    expect(screen.getTextContent()).toContain(t('agentInput.model.presetAsleepNote'));
    onChangeFields.mockClear();
    await screen.pressByTestIdAsync(testID);
    await vi.waitFor(() => expect(onChangeFields).toHaveBeenCalled());
    const saved = WorkflowStepExecutionSelectionSchema.parse({ ...values, ...onChangeFields.mock.lastCall?.[0] });
    expect(saved.teamCredentialBindings).toEqual([{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
        teamId: 'team-b', expectedResourceRevision: 1, deliveryMode: 'brokered',
        providerModelSelection: { agentTargetKey, modelId: 'muse-spark-1.3-contributor' } }]);
});

it('keeps a Setup’s Team model when editing effort and replaces it on an explicit model choice', async () => {
    const { resource, serverId, entry, values } = await restoreTeamModelContext();
    const { kind: _kind, ...ref } = resource.providerModels[0]!.selection;
    const teamModel = SessionModelSelectionSchema.parse({ v: 2, updatedAt: 1, ref: { source: 'team_resource', ...ref } });
    let saved = applySetupAuthoringSelection(EMPTY_SESSION_SETUP, { ...values, modelSelection: teamModel }, 2);
    const hook = await renderHook((authored: WorkflowStepExecutionSelection) => useSessionAuthoringEnginePicker({
        values: authored,
        onChangeFields: fields => { saved = applySetupAuthoringSelection(saved, fields, 3); },
        facts: {
            agentPickerContext: { machineId: 'machine-a', serverId, directory: '/repo' },
            agentTargets: [{ id: entry.backendTargetKey, label: 'Codex', target: values.agentTarget!, agentId: 'codex', pickerEntry: entry }],
        },
    }), { initialProps: readSetupAuthoringSelection(saved) });
    const open = async () => {
        const detail = hook.getCurrent().options[0]?.renderDetailContent?.({ onRequestClose: () => {} });
        if (!React.isValidElement(detail)) throw new Error('Missing engine details');
        return renderScreen(detail);
    };
    const screen = await open();
    const effort = 'model-picker-overlay-selected-option-control-option:reasoning_effort:max';
    await vi.waitFor(() => expect(screen.findByTestId(effort)).not.toBeNull());
    await screen.pressByTestIdAsync(effort);
    expect(saved.configuration?.options.reasoning_effort?.value).toBe('max');
    expect(saved.preferredModelSelection).toEqual(teamModel);

    await screen.unmount();
    await hook.rerender(readSetupAuthoringSelection(saved));
    const reopened = await open();
    await reopened.pressByTestIdAsync('model-picker-native-source');
    const selection = saved.preferredModelSelection;
    expect(selection?.v === 2 ? selection.ref.source : undefined).not.toBe('team_resource');
});

it.each(['native', 'team_resource'] as const)('keeps a %s model when reselected in a Workflow Run override', async source => {
    const { resource, serverId, values, agentTargetKey } = await restoreTeamModelContext();
    // Imported Workflows carry V2 selections, before the picker projects a Team binding.
    const { kind: _kind, ...teamRef } = resource.providerModels[0]!.selection;
    const modelSelection = SessionModelSelectionSchema.parse({ v: 2, updatedAt: 1, ref: source === 'native'
        ? { source, agentTargetKey, modelId: 'gpt-6-luna' }
        : { source, ...teamRef } });
    const onChange = vi.fn();
    const initial: WorkflowRunAgentChoice = { agentTarget: values.agentTarget!, modelSelection,
        ...(source === 'team_resource' ? { sessionConfigOptionOverrides: values.sessionConfigOptionOverrides } : {}) };
    const screen = await renderScreen(<WorkflowRunAgentOverrideField step="Review" value={initial}
        disabled={false} serverId={serverId} machineId="machine-a" directory="/repo" onChange={onChange} />);
    await screen.pressByTestIdAsync('workflow-run-another-agent-field');
    // The native popover defers its detail mount; open its real controlled option.
    const openDetail = async (field: Awaited<ReturnType<typeof renderScreen>>) => {
        let detail: React.ReactNode;
        await vi.waitFor(() => {
            const popover = field.findAll(node => Array.isArray(node.props.options)
                && node.props.options.some((row: AgentInputChipPickerOption) => row.id === agentTargetKey))[0];
            const option = (popover?.props.options as readonly AgentInputChipPickerOption[] | undefined)?.find(row => row.id === agentTargetKey);
            detail = option?.renderDetailContent?.({ onRequestClose: () => {} });
            expect(React.isValidElement(detail)).toBe(true);
        });
        if (!React.isValidElement(detail)) throw new Error("Expected the model picker details element");
        return renderScreen(detail);
    };
    const picker = await openDetail(screen);
    const testID = `model-picker-overlay-option:${sessionModelSelectionKey(sessionModelPickerValueFromRef(modelSelection.ref))}`;
    await vi.waitFor(() => expect(picker.findByTestId(testID)?.props.disabled).toBe(false));
    await picker.pressByTestIdAsync(testID);
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
    const saved = WorkflowReplayAgentOverrideV1Schema.parse({ sourceKey: '$root', blockId: 'review', ...onChange.mock.lastCall?.[0] });
    expect(saved.agentTarget).toEqual(initial.agentTarget);
    if (source === 'native') {
        expect(saved.modelSelection?.ref).toMatchObject({ agentTargetKey, modelId: 'gpt-6-luna' });
        expect(saved.teamCredentialBindings).toBeUndefined();
    } else {
        expect(saved.sessionConfigOptionOverrides?.overrides.reasoning_effort?.value).toBe('minimal');
        expect(saved.modelSelection).toBeNull();
        expect(saved.teamCredentialBindings).toEqual([{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
            teamId: 'team-b', expectedResourceRevision: 1, deliveryMode: 'brokered', providerModelSelection: {
                agentTargetKey, modelId: 'muse-spark-1.3-contributor', application: resource.providerModels[0]!.application,
                executionMachineId: 'machine-a',
            } }]);
        await picker.unmount();
        await screen.unmount();
        const reopened = await renderScreen(<WorkflowRunAgentOverrideField step="Review" value={saved}
            disabled={false} serverId={serverId} machineId="machine-a" directory="/repo" onChange={onChange} />);
        await reopened.pressByTestIdAsync('workflow-run-another-agent-field');
        const reopenedPicker = await openDetail(reopened);
        await vi.waitFor(() => expect(reopenedPicker.findByTestId(testID.replace('option:', 'option-selected-indicator:'))).not.toBeNull());
    }
});
