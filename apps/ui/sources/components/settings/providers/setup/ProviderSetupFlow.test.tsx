import * as React from 'react';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createModalModuleMock, renderScreen } from '@/dev/testkit';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const platformState = vi.hoisted(() => ({ os: 'web' as 'web' | 'ios' }));
const capabilitiesState = vi.hoisted(() => ({
    invoke: vi.fn(async () => ({
        supported: true as const,
        response: { ok: true as const, result: null },
    })),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: 'View',
        Platform: { get OS() { return platformState.os; } },
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
            colors: {
                textSecondary: 'gray',
                accent: {
                    blue: 'blue',
                },
            },
        },
    });
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

vi.mock('@/agents/registry/AgentIcon', () => ({
    AgentIcon: (props: Record<string, unknown>) => React.createElement('AgentIcon', props),
}));

vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => false,
}));

const modalMock = createModalModuleMock({
    spies: {
        confirm: vi.fn(async () => true),
    },
});
vi.mock('@/modal', () => modalMock.module);

vi.mock('@/sync/ops', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/ops')>();
    return {
        ...original,
        machineCapabilitiesInvoke: capabilitiesState.invoke,
    };
});

vi.mock('@/components/ui/cards/ActionCard', () => ({
    ActionCard: (props: Record<string, unknown> & { primaryAction?: { onPress?: () => void } }) =>
        React.createElement('ActionCard', {
            ...props,
            onPress: props.primaryAction?.onPress,
        }),
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: ({ children, title }: { children?: React.ReactNode; title?: React.ReactNode }) =>
        React.createElement('ItemGroup', { title }, children),
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: Record<string, unknown>) => React.createElement('Item', props),
}));

vi.mock('../ProviderCliInstallItem', () => ({
    ProviderCliInstallItem: (props: Record<string, unknown>) => React.createElement('ProviderCliInstallItem', props),
}));

vi.mock('../authentication/ProviderAuthenticationTerminalPane', () => ({
    ProviderAuthenticationTerminalPane: (props: Record<string, unknown>) => React.createElement('ProviderAuthenticationTerminalPane', props),
}));

vi.mock('@/components/settings/server/hooks/usePrimaryMachineFromActiveSelection', () => ({
    usePrimaryMachineFromActiveSelection: () => 'machine-1',
    usePrimaryMachineTargetFromActiveSelection: () => ({ machineId: 'machine-1', serverId: 'server-b' }),
}));

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    return createPartialStorageModuleMock(importOriginal, {
        useMachine: () => ({
            id: 'machine-1',
            metadata: {
                displayName: 'Primary Machine',
            },
        }),
    });
});

vi.mock('@/sync/domains/server/serverProfiles', () => ({
    getActiveServerId: () => 'server-a',
    getActiveServerSnapshot: () => ({ serverId: 'server-a', serverUrl: 'https://relay.example.test', generation: 1 }),
    listServerProfiles: () => [],
}));

const cliRefresh = vi.fn();
let codexInstalled = false;

vi.mock('@/hooks/auth/useCLIDetection', () => ({
    useCLIDetection: () => ({
        available: { codex: codexInstalled, claude: false },
        login: { codex: null, claude: null },
        authStatus: { codex: null, claude: null },
        resolvedPath: { codex: codexInstalled ? '/opt/tools/codex' : null, claude: null },
        resolvedCommand: { codex: null, claude: null },
        resolutionSource: { codex: null, claude: null },
        tmux: null,
        isDetecting: false,
        timestamp: 1,
        refresh: cliRefresh,
    }),
}));

vi.mock('@/hooks/machine/useCapabilityInstallability', () => ({
    useCapabilityInstallability: () => null,
}));

describe('ProviderSetupFlow', () => {
    beforeEach(() => {
        platformState.os = 'web';
        codexInstalled = false;
        modalMock.spies.confirm.mockClear();
        capabilitiesState.invoke.mockClear();
    });

    it('starts the queue from the providers that remain selected', async () => {
        const { ProviderSetupFlow } = await import('./ProviderSetupFlow');
        const screen = await renderScreen(React.createElement(ProviderSetupFlow, {
            providerIds: ['codex', 'claude'],
        }));

        await screen.pressByTestIdAsync('provider-setup-option-codex');
        await screen.pressByTestIdAsync('provider-setup-start-card');

        expect(screen.findByTestId('provider-setup-active-claude')).toBeTruthy();
        expect(screen.findAllByTestId('provider-setup-active-codex')).toHaveLength(0);
    });

    it('batch installs the selected providers with a single confirmation', async () => {
        const { ProviderSetupFlow } = await import('./ProviderSetupFlow');
        const screen = await renderScreen(React.createElement(ProviderSetupFlow, {
            providerIds: ['codex', 'claude'],
        }));

        await screen.pressByTestIdAsync('provider-setup-start-card');

        expect(modalMock.spies.confirm).toHaveBeenCalledTimes(1);
        expect(capabilitiesState.invoke).toHaveBeenCalledTimes(2);
    });

    it.each(['web', 'ios'] as const)('starts machine device-code sign-in from guided setup on %s', async (os) => {
        platformState.os = os;
        codexInstalled = true;

        const { ProviderSetupFlow } = await import('./ProviderSetupFlow');
        const screen = await renderScreen(React.createElement(ProviderSetupFlow, {
            providerIds: ['codex'],
        }));

        expect(screen.findByTestId('settings.providers.setup.desktopOnlyNotice')).toBeNull();
        expect(screen.findByTestId('provider-setup-start-card')).toBeTruthy();
        expect(screen.findByTestId('provider-setup-option-codex')).toBeTruthy();

        await screen.pressByTestIdAsync('provider-setup-start-card');

        expect(screen.findByTestId('provider-setup-active-codex')).toBeTruthy();
        expect(screen.findAllByType('ProviderAuthenticationTerminalPane')).toHaveLength(0);

        await screen.pressByTestIdAsync('settings-provider-auth-device-code');

        const terminal = screen.findByType('ProviderAuthenticationTerminalPane');
        expect(terminal.props).toMatchObject({
            machineId: 'machine-1',
            serverId: 'server-b',
            authLaunch: { kind: 'device_code', initialCommand: '/opt/tools/codex login --device-auth' },
        });
    });

    it('renders provider setup rows through AgentIcon', async () => {
        const { ProviderSetupFlow } = await import('./ProviderSetupFlow');
        const screen = await renderScreen(React.createElement(ProviderSetupFlow, {
            providerIds: ['cursor'],
        }));

        const option = screen.findByTestId('provider-setup-option-cursor');
        const icon = option?.props.icon as React.ReactElement<Record<string, unknown>>;
        expect(typeof icon.type === 'function' ? icon.type.name : icon.type).toBe('AgentIcon');
        expect(icon.props.agentId).toBe('cursor');
    });
});
