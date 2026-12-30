import { t } from '@/text';
/**
 * The model picker's ARIA pattern must not move while the popup is open.
 *
 * `OptionPickerOverlay` declares `optionsHostInlineControls` from the presence
 * of `onSelectOptionControlValue` — the surface's WIRING. That declaration is
 * only static if the wiring itself is static, and this adapter used to withdraw
 * the handler whenever the selection was a provider-connection model, which
 * made the declaration selection-derived after all. It was masked in production
 * because both shipped call sites ALSO pass `multiColumn`, and the columns prop
 * forces the grid on its own.
 *
 * So the discriminating probe is single column: `multiColumn` off, where the
 * handler is the ONLY input to the pattern.
 */
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';

import { renderScreen } from '@/dev/testkit';
import { teamCredentialDisplayNameFixture } from '@/dev/testkit/fixtures/teamFixtures';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const BODY_TEST_ID = 'model-picker-overlay-selection-list:body';
const CONTROLS_TEST_ID = 'model-picker-overlay-selected-controls';
const EFFORT_CONTROL_TEST_ID = 'model-picker-overlay-selected-option-control:reasoning_effort';

const connectionId = ProviderConnectionIdSchema.parse('pc_pattern');

const nativeSelection = {
    agentTargetKey: 'agent:happier.agent.codex/codex',
    providerConnectionId: null,
    modelId: 'gpt-5.6-sol',
} as const;

const providerSelection = {
    agentTargetKey: 'agent:happier.agent.codex/codex',
    providerConnectionId: connectionId,
    modelId: 'listed',
} as const;

const providerGroups = [{
    connectionId,
    providerName: 'Gateway',
    connectionName: 'Work',
    connectionRole: 'named' as const,
    connectionDisplayNameMode: 'custom' as const,
    connectionRevision: 1,
    authorization: { authorized: true as const },
    manualModelPolicy: 'catalog-only' as const,
    supportsFreeformModelIds: false,
    suppressedConnectedServiceIds: [],
    modelLoadAction: 'descriptor_absent' as const,
    rows: [{
        ref: providerSelection,
        descriptor: { id: 'listed', name: 'Listed' },
        sources: { manual: false, static: true, probe: false },
        confidence: 'verified_static' as const,
        compatibility: {
            result: {
                status: 'verified' as const,
                selectedProtocol: 'openai-responses' as const,
                evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-07-12' },
            },
            compatibilityFingerprint: 'compatibility:v1:pattern',
            confirmed: true,
        },
        endpointHealth: 'available' as const,
        catalog: { stale: false },
        loadState: 'unknown' as const,
        visibility: 'visible' as const,
    }],
}];

const optionControls = [{
    option: {
        id: 'reasoning_effort',
        name: 'Thinking',
        type: 'select' as const,
        currentValue: 'medium',
        options: [
            { value: 'low', name: 'Low' },
            { value: 'high', name: 'High' },
        ],
    },
    effectiveValue: 'medium',
    isPending: false,
}];

const { SessionModelPicker } = await import('./SessionModelPicker');
const { NewSessionEngineOptionDetail } = await import('@/components/sessions/new/components/NewSessionEngineOptionDetail');
const { NewSessionModelSelectionContent } = await import('@/components/sessions/new/components/NewSessionModelSelectionContent');

describe('SessionModelPicker — the popup pattern survives every selection, single column', () => {
    it.each(['account', 'team', 'engine-team'] as const)('uses the exact %s source descriptor for selected controls and preserves the popup pattern', async (source) => {
        const descriptor = { id: 'listed', name: 'Listed', modelOptions: [{
            ...optionControls[0]!.option,
            currentValue: 'low',
            options: [...optionControls[0]!.option.options, { value: 'medium', name: 'Medium' }],
        }] };
        const teamDescriptor = { ...descriptor, modelOptions: descriptor.modelOptions.map(option =>
            ({ ...option, options: option.options.filter(choice => choice.value !== 'medium') })) };
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: 'resource', teamId: 'team', displayName: teamCredentialDisplayNameFixture('Shared gateway'), resourceRevision: 7,
            readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered',
            sessionUsePolicy: 'personal_allowed', sourcePresentation: null,
            providerModels: [{
                selection: { kind: 'team_credential_provider_model', resourceId: 'resource', teamId: 'team',
                    expectedResourceRevision: 7, deliveryMode: 'brokered',
                    agentTargetKey: providerSelection.agentTargetKey, modelId: 'listed' },
                descriptor: teamDescriptor,
                application: { agentTargetKey: providerSelection.agentTargetKey,
                    implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
                    endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' },
                sourceRevision: 'source-v1', availability: 'available',
            }],
        });
        const onChange = vi.fn();
        const element = (overrides: Readonly<Record<string, string>>) => source === 'engine-team' ? <NewSessionEngineOptionDetail
            backendTarget={{ kind: 'backend', backendId: 'codex' }}
            selectedMachineId={null}
            capabilityServerId="server-1"
            selectedModelId="listed"
            selectedModelSelection={{ v: 1, updatedAt: 1, ref: { ...providerSelection, providerConnectionId: null } }}
            selectedConfigOverrides={overrides}
            teamModels={{ teamCredentialResources: [resource], selectedTeamCredentialModel: resource.providerModels[0]!.selection,
                onSelectOtherModel: () => {} }}
            onSelectionChange={(selection) => onChange('reasoning_effort', selection.configOverrides.reasoning_effort)}
        /> : <SessionModelPicker
            agentTargetKey={providerSelection.agentTargetKey}
            nativeModels={[{ value: 'listed', label: 'Same native id' }]}
            providerGroups={[{ ...providerGroups[0]!, rows: [{ ...providerGroups[0]!.rows[0]!, descriptor }] }]}
            providerProjectionAuthoritative
            selected={source === 'account' ? providerSelection : { ...providerSelection, providerConnectionId: null }}
            selectedTeamCredentialModel={source === 'team' ? resource.providerModels[0]!.selection : null}
            teamCredentialResources={[resource]}
            selectedOptionControls={optionControls}
            modelOptionOverrides={overrides}
            onSelectOptionControlValue={onChange}
            onSelect={() => {}}
        />;
        const screen = await renderScreen(element({ reasoning_effort: 'high' }));
        expect(screen.findByTestId(CONTROLS_TEST_ID)).not.toBeNull();
        expect(screen.findByTestId(BODY_TEST_ID)?.props.role).toBe('grid');
        expect(Boolean(screen.findByTestId('model-picker-overlay-selected-option-control-option:reasoning_effort:medium')))
            .toBe(source === 'account');
        // Source choices and intent are used even when a native row has the same model id.
        expect(screen.findByTestId('model-picker-overlay-selected-option-control-option:reasoning_effort:high')
            ?.props.accessibilityState?.checked).toBe(true);
        await screen.pressByTestIdAsync('model-picker-overlay-selected-option-control-option:reasoning_effort:low');
        expect(onChange).toHaveBeenCalledWith('reasoning_effort', 'low');
        await screen.update(element({ reasoning_effort: 'low' }));
        expect(screen.findByTestId('model-picker-overlay-selected-option-control-option:reasoning_effort:low')
            ?.props.accessibilityState?.checked).toBe(true);
        await screen.unmount();
    });
    it('withdraws native model options while retaining the selected Provider source band', async () => {
        const element = (selected: typeof nativeSelection | typeof providerSelection) => <SessionModelPicker
            agentTargetKey="agent:happier.agent.codex/codex" nativeModels={[{ value: 'gpt-5.6-sol', label: '5.6 Sol' }]}
            providerGroups={providerGroups} providerProjectionAuthoritative selected={selected}
            selectedOptionControls={optionControls}
            onSelectOptionControlValue={() => {}} onSelect={() => {}} />;
        const screen = await renderScreen(element(nativeSelection));
        expect(screen.findByTestId('model-picker-overlay-selection-list')?.findAllByProps({ testID: CONTROLS_TEST_ID }).length).toBeGreaterThan(0);
        expect(screen.findByTestId(EFFORT_CONTROL_TEST_ID)).not.toBeNull();
        await screen.update(element(providerSelection));
        expect(screen.findByTestId(EFFORT_CONTROL_TEST_ID)).toBeNull();
        expect(screen.findByTestId('model-picker-runs-through:value')?.props.children).toBe('Gateway · Work');
        await screen.unmount();
    });
    it('keeps cached choices usable and exposes a failed discovery in the shared picker', async () => {
        const screen = await renderScreen(<NewSessionModelSelectionContent
            modelOptions={[{ value: 'cached-model', label: 'Cached model', description: '' }]}
            providerGroups={[]}
            providerProjectionAuthoritative
            selectedModelId="cached-model"
            selectedIndicatorColor="#fff"
            selectedModelSelection={{ v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'cached-model' } }}
            modelOptionsProbe={{ phase: 'idle', failed: true }}
            onSelectModel={() => {}}
        />);
        expect(screen.getTextContent()).toContain('Cached model');
        expect(screen.getTextContent()).toContain(t('agentInput.model.unavailable'));
        await screen.unmount();
    });

    it('holds the grid pattern across a provider-connection selection and a full control withdrawal', async () => {
        const onSelectOptionControlValue = vi.fn();
        const element = (
            selected: typeof nativeSelection | typeof providerSelection,
            controls: typeof optionControls | undefined,
        ) => (
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[{ value: 'gpt-5.6-sol', label: '5.6 Sol' }]}
                providerGroups={providerGroups}
                providerProjectionAuthoritative
                selected={selected}
                selectedOptionControls={controls}
                onSelectOptionControlValue={onSelectOptionControlValue}
                onSelect={() => {}}
            />
        );

        const screen = await renderScreen(element(nativeSelection, optionControls));
        // Single column: nothing but the wired handler can produce the grid.
        expect(screen.findByTestId(BODY_TEST_ID)?.props['aria-colcount']).toBe(1);
        expect(screen.findByTestId(BODY_TEST_ID)?.props.role).toBe('grid');
        expect(screen.findByTestId(EFFORT_CONTROL_TEST_ID)).not.toBeNull();

        // The Provider has no model options. Its Runs through band remains
        // (260f1c43539), and withdrawing native options must not flip the ARIA pattern.
        await screen.update(element(providerSelection, optionControls));
        expect(screen.findByTestId(EFFORT_CONTROL_TEST_ID)).toBeNull();
        expect(screen.findByTestId('model-picker-runs-through:value')?.props.children).toBe('Gateway · Work');
        expect(screen.findByTestId(BODY_TEST_ID)?.props.role).toBe('grid');

        // Same for a caller that withdraws the control set entirely.
        await screen.update(element(nativeSelection, undefined));
        expect(screen.findByTestId(EFFORT_CONTROL_TEST_ID)).toBeNull();
        expect(screen.findByTestId(BODY_TEST_ID)?.props.role).toBe('grid');

        // …and back, without a pattern flip in either direction.
        await screen.update(element(nativeSelection, optionControls));
        expect(screen.findByTestId(BODY_TEST_ID)?.props.role).toBe('grid');
        expect(screen.findByTestId(EFFORT_CONTROL_TEST_ID)).not.toBeNull();
        await screen.unmount();
    });

    it('keeps the plain listbox for a picker that wires no option controls at all', async () => {
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[{ value: 'gpt-5.6-sol', label: '5.6 Sol' }]}
                providerGroups={[]}
                providerProjectionAuthoritative
                selected={nativeSelection}
                onSelect={() => {}}
            />,
        );
        expect(screen.findByTestId(BODY_TEST_ID)?.props.role).toBe('listbox');
    });
});
