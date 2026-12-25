import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { TeamCredentialRequestPolicySupportOutputV1 } from '@happier-dev/protocol/teams';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';
import { EMPTY_TEAM_CREDENTIAL_POLICY_DRAFT, type TeamCredentialPolicyDraft } from './teamCredentialEditorDraft';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks({ storage: 'real' });

afterEach(() => standardCleanup());

const AVAILABLE_SUPPORT: TeamCredentialRequestPolicySupportOutputV1 = {
    status: 'available',
    models: [{
        descriptor: { id: 'model-1', name: 'Model One', description: 'Canonical model' },
        application: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            implementationIdentity: { pluginId: 'happier.provider.test', localId: 'test' },
            endpointTemplateId: 'responses',
            protocol: 'openai-responses',
        },
        sourceRevision: 'source-1',
        allowedProtocolKinds: ['openai_responses'],
        reasoningEffort: { allowedValues: ['low', 'high'], defaultValue: 'low' },
    }],
};

async function mount(support: TeamCredentialRequestPolicySupportOutputV1) {
    const { TeamCredentialRequestPolicyEditorSection } = await import('./TeamCredentialRequestPolicyEditorSection');
    let latestDraft: TeamCredentialPolicyDraft = EMPTY_TEAM_CREDENTIAL_POLICY_DRAFT;
    function ControlledEditor() {
        const [draft, setDraft] = React.useState(EMPTY_TEAM_CREDENTIAL_POLICY_DRAFT);
        latestDraft = draft;
        return <TeamCredentialRequestPolicyEditorSection draft={draft} setDraft={setDraft} support={support} busy={false} />;
    }
    return { screen: await renderScreen(<ControlledEditor />), draft: () => latestDraft };
}

describe('TeamCredentialRequestPolicyEditorSection', () => {
    it('presents descriptor effort names without narrowing native effort values', async () => {
        const { OptionPickerOverlay } = await import('@/components/sessions/pickers/OptionPickerOverlay');
        const base = AVAILABLE_SUPPORT.status === 'available' ? AVAILABLE_SUPPORT.models[0]! : null;
        if (!base) throw new Error('available support fixture missing');
        const { screen, draft } = await mount({
            status: 'available',
            models: [{
                ...base,
                descriptor: {
                    ...base.descriptor,
                    capabilities: { reasoningControls: 'supported' },
                    modelOptions: [{
                        id: 'reasoning_effort', name: 'Thinking', type: 'select', currentValue: 'ultra',
                        options: [{ value: 'low', name: 'Quick' }, { value: 'ultra', name: 'Deepest' }],
                    }],
                },
                reasoningEffort: { allowedValues: ['low', 'ultra'], defaultValue: 'ultra' },
            }],
        });
        const picker = () => screen.findAllByType(OptionPickerOverlay)
            .find((node) => node.props.optionTestIDPrefix === 'team-credential-request-policy-effort')!;
        expect(picker().props.options).toEqual(expect.arrayContaining([
            { value: 'low', label: 'Quick' }, { value: 'ultra', label: 'Deepest' },
        ]));
        await screen.pressByTestIdAsync('team-credential-request-policy-effort:ultra');
        expect(draft().reasoningEffort).toEqual({ allowedValues: ['ultra'], defaultValue: 'ultra' });
        expect(picker().props.effectiveLabel).toBe('Deepest');
        expect(screen.findAllByType(OptionPickerOverlay)
            .find((node) => node.props.optionTestIDPrefix === 'team-credential-request-policy-effort-default')?.props.effectiveLabel)
            .toBe('Deepest');

        const standard = await mount(AVAILABLE_SUPPORT);
        expect(standard.screen.findAllByType(OptionPickerOverlay)
            .find((node) => node.props.optionTestIDPrefix === 'team-credential-request-policy-effort')?.props.options)
            .toEqual(expect.arrayContaining([{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }]));
        const native = await mount({
            status: 'available',
            models: [{ ...base, reasoningEffort: { allowedValues: ['ultra'], defaultValue: 'ultra' } }],
        });
        expect(native.screen.findAllByType(OptionPickerOverlay)
            .find((node) => node.props.optionTestIDPrefix === 'team-credential-request-policy-effort')?.props.options)
            .toEqual(expect.arrayContaining([{ value: 'ultra', label: 'ultra' }]));
    });

    it('renders only fields explicitly advertised by the canonical support projection', async () => {
        const { screen } = await mount(AVAILABLE_SUPPORT);

        expect(screen.findByTestId('team-credential-request-policy-model:model-1')).not.toBeNull();
        expect(screen.findByTestId('team-credential-request-policy-protocol:openai_responses')).not.toBeNull();
        expect(screen.findByTestId('team-credential-request-policy-protocol:anthropic_messages')).toBeNull();
        expect(screen.findByTestId('team-credential-request-policy-effort:low')).not.toBeNull();
        // A request policy has no caller-authored token ceiling to offer.
        expect(screen.findByTestId('team-credential-request-policy-max-output')).toBeNull();
        expect(screen.findByTestId('team-credential-request-policy-max-thinking')).toBeNull();
    });

    it('offers protocols backed by an application for each selected model', async () => {
        const base = AVAILABLE_SUPPORT.status === 'available' ? AVAILABLE_SUPPORT.models[0]! : null;
        if (!base) throw new Error('available support fixture missing');
        const { screen, draft } = await mount({
            status: 'available',
            models: [
                base,
                {
                    ...base,
                    application: { ...base.application, endpointTemplateId: 'chat', protocol: 'openai-chat' },
                    allowedProtocolKinds: ['openai_chat_completions'],
                    reasoningEffort: { allowedValues: ['high'], defaultValue: 'high' },
                },
                {
                    ...base,
                    descriptor: { id: 'model-2', name: 'Model Two' },
                    reasoningEffort: { allowedValues: ['high'], defaultValue: 'high' },
                },
            ],
        });
        expect(screen.findByTestId('team-credential-request-policy-protocol:openai_responses')).not.toBeNull();
        expect(screen.findByTestId('team-credential-request-policy-protocol:openai_chat_completions')).toBeNull();
        expect(screen.findByTestId('team-credential-request-policy-effort:high')).not.toBeNull();
        expect(screen.findByTestId('team-credential-request-policy-effort:low')).toBeNull();

        await screen.pressByTestIdAsync('team-credential-request-policy-model:model-1');
        expect(screen.findByTestId('team-credential-request-policy-protocol:openai_chat_completions')).not.toBeNull();
        await screen.pressByTestIdAsync('team-credential-request-policy-protocol:openai_responses');
        expect(draft()).toMatchObject({ allowedModelIds: ['model-1'], protocols: ['openai_responses'] });
        expect(screen.findByTestId('team-credential-request-policy-stored-unsupported')).toBeNull();
    });

    it('renders an explicit unavailable state without inferring controls', async () => {
        const { t } = await import('@/text');
        const { screen } = await mount({ status: 'unavailable', reason: 'source_unavailable' });

        // Nothing is limited yet, so the row names itself and nothing speaks of current choices.
        expect(screen.findByTestId('team-credential-request-policy-support-unavailable')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('teams.credentials.requestPolicy.title'));
        expect(screen.getTextContent()).not.toContain(t('teams.credentials.requestPolicy.catalogUnavailable'));
        expect(screen.findByTestId('team-credential-request-policy-max-output')).toBeNull();
        expect(screen.findByTestId('team-credential-request-policy-protocol:openai_responses')).toBeNull();
    });

    it('keeps an existing policy visible without offering to clear it while support is unavailable', async () => {
        const { TeamCredentialRequestPolicyEditorSection } = await import('./TeamCredentialRequestPolicyEditorSection');
        let latestDraft: TeamCredentialPolicyDraft = {
            ...EMPTY_TEAM_CREDENTIAL_POLICY_DRAFT,
            allowedModelIds: ['stored-model'],
        };
        function ControlledEditor() {
            const [draft, setDraft] = React.useState(latestDraft);
            latestDraft = draft;
            return <TeamCredentialRequestPolicyEditorSection
                draft={draft}
                setDraft={setDraft}
                support={{ status: 'unavailable', reason: 'source_unavailable' }}
                busy={false}
            />;
        }
        const screen = await renderScreen(<ControlledEditor />);

        expect(screen.findByTestId('team-credential-request-policy-stored-unsupported')).not.toBeNull();
        const clear = screen.findByTestId('team-credential-request-policy-clear');
        expect(clear?.props.accessibilityState?.disabled ?? clear?.props.disabled).toBe(true);
        expect(latestDraft.allowedModelIds).toEqual(['stored-model']);
    });
});
