import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

installSettingsViewCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key, params?: Readonly<Record<string, unknown>>) => {
                const translations: Readonly<Record<string, string>> = {
                    'settingsPlugins.diagnosticsTitle': 'Plugin diagnostics',
                    'settingsPlugins.registryDiagnosticsTitle': 'Registry diagnostics',
                    'settingsPlugins.agentUiDiagnosticsTitle': 'Agent interface diagnostics',
                };
                // Keep interpolated values (the technical code) visible, as the
                // real `t` does, so the assertions read what the row shows.
                const values = params ? Object.values(params).map(String).join(' ') : '';
                return [translations[key] ?? key, values].filter(Boolean).join(' ');
            },
        });
    },
});

/**
 * A refusal the shared descriptor interpreter emits for a form it does not
 * support. A bundled Agent's identical field is caught by the generator test in
 * CI; an external Agent's is only ever produced at runtime, so this section is
 * the author's single feedback channel for it.
 */
function refusedAdapterDescriptor(pluginId: string, agentId: string): Readonly<Record<string, unknown>> {
    return {
        kind: 'plugin.ui.v1',
        pluginId,
        agentId,
        version: 1,
        behavior: { payload: { spawnSessionExtras: { kind: 'adapter', adapterId: `${pluginId}.custom` } } },
    };
}

const focusedScope = { serverId: 'home-a', accountId: 'account-a' };

async function publish(machineId: string, descriptorsByAgentId: Readonly<Record<string, unknown>>): Promise<void> {
    const { publishProjectedAgentUiBehaviorDescriptors } = await import(
        '@/agents/registry/agentUiBehaviorProjection'
    );
    publishProjectedAgentUiBehaviorDescriptors({
        machineId, accountScope: focusedScope, accountLifetime: { isCurrent: () => true }, descriptorsByAgentId,
    });
}

afterEach(async () => {
    const { clearProjectedAgentUiBehaviorDescriptors } = await import(
        '@/agents/registry/agentUiBehaviorProjection'
    );
    clearProjectedAgentUiBehaviorDescriptors();
});

describe('PluginDetailDiagnosticsSection agent UI behavior refusals', () => {
    it('shows the author the interpreter refusals their own Agent descriptor produced', async () => {
        await publish('machine-a', {
            'acme.agent': refusedAdapterDescriptor('acme.tools', 'acme.agent'),
        });
        const { PluginDetailDiagnosticsSection } = await import('./PluginDetailDiagnosticsSection');

        const screen = await renderScreen(
            <PluginDetailDiagnosticsSection
                pluginId="acme.tools"
                machineId="machine-a"
                accountScope={focusedScope}
                descriptorProjection={null}
                projection={null}
                registryDiagnostics={[]}
            />,
        );

        const content = screen.getTextContent();
        expect(content).toContain('A16X1_UNSUPPORTED_DESCRIPTOR_ADAPTER');
        expect(content).toContain('Agent interface diagnostics');
    });

    it('leaves a cause the page already opens with out of the issue list', async () => {
        const { PluginDetailDiagnosticsSection } = await import('./PluginDetailDiagnosticsSection');
        const diagnostic = (code: string, stage: 'recovery' | 'runtime') => ({ code, message: `${code} message`, stage });
        const screen = await renderScreen(
            <PluginDetailDiagnosticsSection
                pluginId="acme.tools"
                machineId={null}
                accountScope={null}
                descriptorProjection={null}
                projection={{
                    pluginId: 'acme.tools', title: 'Acme tools', description: null, version: '1.0.0', enabled: true,
                    generation: 1, generationLabel: '1', status: null, provenance: null, actions: [], resources: [],
                    editableSettingsGroups: [], contributionKinds: [],
                    diagnostics: [diagnostic('data_refused', 'recovery'), diagnostic('target_missing', 'runtime')],
                }}
                registryDiagnostics={[]}
            />,
        );
        expect(screen.getTextContent()).toContain('target_missing message');
        expect(screen.getTextContent()).not.toContain('data_refused message');
    });

    it('shows only the routed Account’s latest refusal for a shared Machine id', async () => {
        const { publishProjectedAgentUiBehaviorDescriptors } = await import('@/agents/registry/agentUiBehaviorProjection');
        const { PluginDetailDiagnosticsSection } = await import('./PluginDetailDiagnosticsSection');
        const machineId = 'common-machine';
        const scope = { serverId: 'home-b', accountId: 'account-b' };
        const lifetime = { isCurrent: () => true };
        publishProjectedAgentUiBehaviorDescriptors({
            machineId, descriptorsByAgentId: { 'focused.agent': refusedAdapterDescriptor('acme.tools', 'focused.agent') },
        });
        const descriptors = (agentId: string) => ({
            [agentId]: refusedAdapterDescriptor('acme.tools', agentId),
            'other.agent': refusedAdapterDescriptor('other.tools', 'other.agent'),
        });
        const publishRouted = (agentId: string) => {
            const descriptorProjection = descriptors(agentId);
            publishProjectedAgentUiBehaviorDescriptors({
                machineId, accountScope: scope, accountLifetime: lifetime, descriptorsByAgentId: descriptorProjection,
            });
            return descriptorProjection;
        };
        const render = (descriptorProjection: ReturnType<typeof descriptors>) => {
            const routing = { accountScope: scope, descriptorProjection };
            return <PluginDetailDiagnosticsSection {...routing} pluginId="acme.tools" machineId={machineId}
                projection={null} registryDiagnostics={[]} />;
        };
        const screen = await renderScreen(render(publishRouted('initial.agent')));
        const initial = screen.getTextContent();
        await screen.update(render(publishRouted('updated.agent')));
        const updated = screen.getTextContent();
        expect(initial).toContain('initial.agent');
        expect(updated).toContain('updated.agent');
        expect(updated).not.toContain('initial.agent');
        expect([initial, updated].join(' ')).not.toMatch(/focused\.agent|other\.agent/);
    });

    it('shows nothing for a machine that published no descriptor', async () => {
        await publish('machine-a', {
            'acme.agent': refusedAdapterDescriptor('acme.tools', 'acme.agent'),
        });
        const { PluginDetailDiagnosticsSection } = await import('./PluginDetailDiagnosticsSection');

        const screen = await renderScreen(
            <PluginDetailDiagnosticsSection
                pluginId="acme.tools"
                machineId="machine-b"
                accountScope={focusedScope}
                descriptorProjection={null}
                projection={null}
                registryDiagnostics={[]}
            />,
        );

        expect(screen.getTextContent()).not.toContain('A16X1_UNSUPPORTED_DESCRIPTOR_ADAPTER');
    });
});
