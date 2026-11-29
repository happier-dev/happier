import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPluginDeclarativeModelFixture } from '@/dev/testkit/fixtures/pluginDeclarativeModelFixture';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { EMPTY_PLUGIN_SKILL_SOURCE_IDENTITY } from '@/sync/domains/skills/pluginSkillSourceIdentity';
import {
    AppShellPluginUiProjectionValueProvider,
    type AppShellPluginUiProjectionValue,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { PluginSurfaceHost } from './PluginSurfaceHost';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

function createProjectionValue(
    overrides: Partial<AppShellPluginUiProjectionValue> = {},
): AppShellPluginUiProjectionValue {
    return Object.freeze({
        pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION,
        pluginBrowserProjection: null,
        skillSourceIdentity: EMPTY_PLUGIN_SKILL_SOURCE_IDENTITY,
        mountedActionProjections: new Map(),
        connectedAccountProjection: null,
        connectedAccountPurposes: [],
        phase: 'ready' as const,
        interactionEnabled: true,
        machineId: 'machine-1',
        serverId: 'server-1',
        platform: 'web' as const,
        accountLifetime: null,
        reloadConnectedAccountProjection: () => {},
        clientExecutableActivation: { status: 'ready' as const },
        reloadClientExecutables: () => {},
        ...overrides,
    });
}

describe('PluginSurfaceHost activation subscription locality', () => {
    afterEach(standardCleanup);

    it('does not re-render a mounted host when clientExecutableActivation or mountedActionProjections change', async () => {
        const binding = normalizePluginUiDestinationBindingV1({
            pluginId: 'com.acme.sample',
            destinationId: 'panel',
            rendererId: 'panel-renderer',
            container: 'detailsPane',
            target: { kind: 'session' },
        })!;
        const renderer = Object.freeze({
            kind: 'declarative',
            contributionId: 'panel-renderer',
            model: createPluginDeclarativeModelFixture({
                pluginId: 'com.acme.sample',
                localId: 'panel-renderer',
                occurrenceId: 'sample-occurrence-1',
                document: { version: 1, root: { kind: 'text', text: 'Hello' } },
            }),
        });
        const descriptor = Object.freeze({
            id: 'surfacePlacement:com.acme.sample:panel',
            pluginId: 'com.acme.sample',
            occurrenceId: 'sample-occurrence-1',
            contributionKind: 'surfacePlacement' as const,
            descriptorId: 'panel',
            binding,
            target: binding.target,
            renderer,
            display: Object.freeze({ developerFallback: 'Sample' }),
            availability: Object.freeze({ state: 'available' as const, reason: 'available' as const, diagnostics: [] }),
            headerActions: Object.freeze([]),
        });

        let commits = 0;
        const onRender: React.ProfilerOnRenderCallback = () => { commits += 1; };
        const MountedHost = React.memo(function MountedHost() {
            return (
                <React.Profiler id="plugin-surface-host" onRender={onRender}>
                    <PluginSurfaceHost
                        descriptor={descriptor as never}
                        renderer={renderer as never}
                        sessionId="session-1"
                        machineId="machine-1"
                        serverId="server-1"
                        platform="web"
                    />
                </React.Profiler>
            );
        });

        let setValue!: React.Dispatch<React.SetStateAction<AppShellPluginUiProjectionValue>>;
        function Harness() {
            const [value, updateValue] = React.useState<AppShellPluginUiProjectionValue>(() => createProjectionValue());
            setValue = updateValue;
            return (
                <AppShellPluginUiProjectionValueProvider value={value}>
                    <MountedHost />
                </AppShellPluginUiProjectionValueProvider>
            );
        }

        await renderScreen(<Harness />);

        const settledCommits = commits;
        expect(settledCommits).toBeGreaterThan(0);

        await act(async () => {
            setValue(prev => ({
                ...prev,
                clientExecutableActivation: { status: 'establishing' },
            }));
        });
        await act(async () => {
            setValue(prev => ({
                ...prev,
                clientExecutableActivation: { status: 'ready' },
                mountedActionProjections: new Map(),
            }));
        });

        expect(commits).toBe(settledCommits);
    });
});
