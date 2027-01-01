import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';
import { buildCustomProviderTemplate, createCustomProviderDraft, type CustomProviderDraft } from '@/providers/authoring/state';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { CustomProviderAuthoringView } from './CustomProviderAuthoringView';
import { ProviderErrorItems } from '../ProviderErrorItems';
import { createProviderErrorV1, providerErrorFromRpcFailure, type ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

installSettingsViewCommonModuleMocks({ storage: 'real' });

function Editor(props: Readonly<{
    initial: CustomProviderDraft;
    onSave: (draft: CustomProviderDraft) => void;
    onDiscard?: () => void;
    probeError?: ProviderErrorV1 | null;
}>) {
    const [draft, setDraft] = React.useState(props.initial);
    const fieldRef = React.useRef(null);
    return <CustomProviderAuthoringView model={{
        machineId: 'machine-a', currentMachineName: 'Mac', draft,
        presets: [], presetOpen: false,
        invalidField: null, localEndpoint: null, enableAfterSaving: false,
        secretSelected: false, savedSecretSelectionEnabled: true,
        manualModelsError: null, contextWindowError: null, draftHasProbe: true, probeState: 'idle', savePending: false,
        error: null, probeError: props.probeError ?? null, secondaryTextColor: '#777',
        nameFieldRef: fieldRef, baseUrlFieldRef: fieldRef, manualModelsFieldRef: fieldRef,
        contextWindowFieldRef: fieldRef, apiKeyControlRef: fieldRef,
    }} actions={{
        onPresetOpenChange: () => {}, onPresetSelect: () => {},
        onDraftChange: setDraft,
        onNameChange: name => setDraft(current => ({ ...current, name })),
        onBaseUrlChange: baseUrl => setDraft(current => ({ ...current, baseUrl })),
        onManualModelsChange: manualModelsText => setDraft(current => ({ ...current, manualModelsText })),
        onContextWindowChange: manualContextWindowText => setDraft(current => ({ ...current, manualContextWindowText })),
        onEnableAfterSavingChange: () => {}, onPickSecret: () => {}, onReviewConnection: () => {},
        onTest: () => {}, onSave: () => props.onSave(draft), onDiscard: props.onDiscard ?? (() => {}),
    }} />;
}

describe('custom provider authoring', () => {
    afterEach(standardCleanup);

    it('preserves simple endpoint, credential choice and catalog path when Advanced is enabled and saved', async () => {
        const save = vi.fn((draft: CustomProviderDraft) => buildCustomProviderTemplate(draft));
        const screen = await renderScreen(<Editor initial={{
            ...createCustomProviderDraft('openai-chat'), name: 'Gateway',
            baseUrl: 'https://gateway.example.test/v1', requiresApiKey: false, modelsPath: '/our-models',
        }} onSave={save} />);
        await act(async () => screen.findByTestId('settings-provider-authoring-advanced')!.props.onValueChange(true));
        await screen.pressByTestIdAsync('settings-provider-authoring-save');
        expect(save).toHaveReturnedWith(expect.objectContaining({
            endpointTemplates: [expect.objectContaining({ protocol: 'openai-chat', baseUrl: 'https://gateway.example.test/v1' })],
            catalog: expect.objectContaining({ probes: [expect.objectContaining({ path: '/our-models' })] }),
        }));
        expect(save.mock.results[0]?.value.credential).toBeUndefined();
    });

    it('explains how Claude signs in to an address-only provider', async () => {
        const screen = await renderScreen(<Editor initial={{
            ...createCustomProviderDraft('anthropic'), name: 'Gateway',
            baseUrl: 'https://gateway.example.test', requiresApiKey: false,
        }} onSave={() => {}} />);
        const hint = 'settingsProviders.authoring.claudeSignInWithAddress';
        expect(screen.getTextContent()).toContain(hint);
        await act(async () => screen.findByTestId('settings-provider-authoring-requires-api-key')!.props.onValueChange(true));
        expect(screen.getTextContent()).not.toContain(hint);
    });

    it.each([
        { headers: 'Anthropic-Version: 2023-06-01', offersSignIn: true },
        { headers: 'anthropic-version: 2023-06-01\nx-gateway-feature: enabled', offersSignIn: false },
    ])('shows the Claude sign-in hint only for an address and the standard version header ($offersSignIn)', async ({ headers, offersSignIn }) => {
        const draft = createCustomProviderDraft('anthropic');
        const screen = await renderScreen(<Editor initial={{
            ...draft, name: 'Gateway', advanced: true, requiresApiKey: false,
            endpoints: draft.endpoints.map(endpoint => endpoint.protocol === 'anthropic'
                ? { ...endpoint, enabled: true, baseUrl: 'https://gateway.example.test', publicHeadersText: headers }
                : endpoint),
        }} onSave={() => {}} />);
        expect(screen.getTextContent().includes('settingsProviders.authoring.claudeSignInWithAddress')).toBe(offersSignIn);
    });

    it('asks for the key in the details; its header format is set per endpoint in Advanced', async () => {
        const screen = await renderScreen(<Editor initial={{ ...createCustomProviderDraft('openai-chat'), name: 'Gateway' }} onSave={() => {}} />);
        expect(screen.findHostByTestId('settings-provider-authoring-api-key')).not.toBeNull();
        expect(screen.findHostByTestId('settings-provider-authoring-credential-style')).toBeNull();
        expect(screen.findHostByTestId('settings-provider-authoring-credential-header')).toBeNull();
        await act(async () => screen.findByTestId('settings-provider-authoring-advanced')!.props.onValueChange(true));
        expect(screen.findHostByTestId('settings-provider-authoring-api-key')).not.toBeNull();
    });

    it('shows a failed Test as an inline status row in the form, not a page-sized centred card', async () => {
        const screen = await renderScreen(<Editor initial={{ ...createCustomProviderDraft('openai-chat'), name: 'Gateway' }}
            onSave={() => {}} probeError={createProviderErrorV1('provider_endpoint_unreachable', {})} />);
        const failure = screen.findAllByType(ProviderErrorItems);
        expect(failure).toHaveLength(1);
        expect(failure[0]!.props.layout).toBe('inline');
    });

    it('says calmly that only the chosen machine can test the address, and still saves', async () => {
        const save = vi.fn();
        const screen = await renderScreen(<Editor initial={{ ...createCustomProviderDraft('openai-chat'), name: 'Local', baseUrl: 'http://127.0.0.1:8000' }}
            onSave={save} probeError={createProviderErrorV1('provider_machine_unavailable', { machineId: 'machine-a' })} />);
        expect(screen.getTextContent()).toContain('settingsProviders.detail.testOnSelectedMachine');
        expect(screen.findAllByType(ProviderErrorItems)).toHaveLength(0);
        await screen.pressByTestIdAsync('settings-provider-authoring-save');
        expect(save).toHaveBeenCalledOnce();
    });

    it('keeps the failure and its recovery when the chosen machine could not be reached', async () => {
        const unreachable = providerErrorFromRpcFailure(
            Object.assign(new Error('offline'), { rpcErrorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE }), { machineId: 'machine-a' });
        expect(unreachable.code).toBe('provider_machine_unavailable');
        const screen = await renderScreen(<Editor initial={{ ...createCustomProviderDraft('openai-chat'), name: 'Local' }}
            onSave={() => {}} probeError={unreachable} />);
        expect(screen.findAllByType(ProviderErrorItems)).toHaveLength(1);
        expect(screen.getTextContent()).not.toContain('settingsProviders.detail.testOnSelectedMachine');
    });

    it('keeps Save and Cancel directly available in phone navigation', async () => {
        const save = vi.fn();
        const discard = vi.fn();
        const screen = await renderScreen(<DestinationInstanceHost tabId="provider-draft"
            ref={{ kind: 'settings', params: {} }} pathname="/settings/providers/new" focused visible phone
            navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
            <Editor initial={{ ...createCustomProviderDraft('openai-chat'), name: 'Gateway' }} onSave={save} onDiscard={discard} />
        </DestinationInstanceHost>);
        expect(screen.findHostByTestId('settings-provider-authoring-save')).not.toBeNull();
        expect(screen.findHostByTestId('settings-provider-authoring-cancel')).not.toBeNull();
        await screen.pressByTestIdAsync('settings-provider-authoring-save');
        await screen.pressByTestIdAsync('settings-provider-authoring-cancel');
        expect(save).toHaveBeenCalledOnce();
        expect(discard).toHaveBeenCalledOnce();
    });
});
