import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { standardCleanup, type TestGestureChain } from '@/dev/testkit';
import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';
import {
    installSessionSettingsEntryModuleMocks,
    resetSessionSettingsEntryState,
    sessionSettingsEntryState,
} from '../sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const ordering = vi.hoisted(() => ({ keys: ['agent:kiro', 'acpBackend:review', 'agent:codex'], save: vi.fn(), gestures: [] as TestGestureChain[] }));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});
vi.mock('react-native-gesture-handler', async () => {
    const { createGestureHandlerMock } = await import('@/dev/testkit/mocks/gestureHandler');
    return createGestureHandlerMock({ onGestureCreated: (gesture) => ordering.gestures.push(gesture) });
});
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) => fn(...args) }));

installSessionSettingsEntryModuleMocks({
    textModule: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    textSecondary: '#999',
                },
            },
        });
    },
    storageModule: async (importOriginal) => {
        const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleMock({
            importOriginal,
            overrides: {
                useSetting: (key: string) => {
                    if (key === 'backendEnabledByTargetKey') return {};
                    if (key === 'backendOrderTargetKeysV1') return ordering.keys;
                    return undefined;
                },
                // Boundary fixture only persists the ordering preference; other settings are inert.
                useSettingMutable: ((key: string) => key === 'backendOrderTargetKeysV1'
                    ? [ordering.keys, (keys: string[]) => { ordering.keys = keys; ordering.save(keys); }]
                    : [undefined, () => {}]) as typeof import('@/sync/domains/state/storage')['useSettingMutable'],
            },
        });
    },
});

vi.mock('@/components/settings/acpCatalog/AcpCatalogSettingsSections', () => ({
    AcpCatalogSettingsSections: () => React.createElement('AcpCatalogSettingsSections'),
}));

vi.mock('@/agents/catalog/catalog', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/agents/catalog/catalog')>();
    return {
        ...actual,
        AGENT_IDS: ['codex', 'customAcp', 'kiro'],
        getAgentCore: (agentId: Parameters<typeof actual.getAgentCore>[0]) => {
            const core = actual.getAgentCore(agentId);
            return {
                ...core,
                displayNameKey: `agent.${agentId}`,
                availability: { ...core.availability, experimental: agentId === 'kiro' },
                ui: { ...core.ui, agentPickerIconName: 'code-slash-outline' },
            };
        },
    };
});

afterEach(() => {
    ordering.keys = ['agent:kiro', 'acpBackend:review', 'agent:codex'];
    ordering.save.mockClear();
    ordering.gestures.length = 0;
    resetSessionSettingsEntryState();
    standardCleanup();
});

describe('ProviderSettingsIndexScreen', () => {
    it('drags in stored order and saves only on drop, retaining ACP keys and row navigation', async () => {
        const Screen = (await import('@/app/(app)/settings/providers')).default;
        const screen = await renderSettingsView(React.createElement(Screen));
        expect(ordering.gestures).toHaveLength(2);
        expect(screen.findAllByType('Item').filter((node) => node.props.rightElementOutsidePressable).map((node) => node.props.title))
            .toEqual(['agent.kiro', 'agent.codex']);
        expect(screen.findRowByTitle('agent.kiro')?.props.rightElementOutsidePressable).toBe(true);
        const layouts = screen.findAll((node) => typeof node.props.onLayout === 'function');
        await act(async () => { layouts.forEach((node) => node.props.onLayout({ nativeEvent: { layout: { height: 60 } } })); });
        const gesture = ordering.gestures[0];
        await act(async () => {
            gesture.__handlers.onStart?.();
            gesture.__handlers.onUpdate?.({ translationY: 90 });
        });
        expect(ordering.save).not.toHaveBeenCalled();
        expect(sessionSettingsEntryState.routerPushSpy).not.toHaveBeenCalled();
        await act(async () => { gesture.__handlers.onFinalize?.({}, false); });
        expect(ordering.save).not.toHaveBeenCalled();
        await act(async () => {
            gesture.__handlers.onStart?.();
            gesture.__handlers.onUpdate?.({ translationY: 90 });
        });
        await act(async () => { gesture.__handlers.onEnd?.({}, true); gesture.__handlers.onFinalize?.({}, true); });
        expect(ordering.save).toHaveBeenCalledWith(['agent:codex', 'acpBackend:review', 'agent:kiro']);
        await act(async () => { screen.pressRowByTitle('agent.codex'); });
        expect(sessionSettingsEntryState.routerPushSpy).toHaveBeenCalledWith('/settings/providers/codex');
        await screen.unmount();
        const remounted = await renderSettingsView(React.createElement(Screen));
        expect(remounted.findAllByType('Item').filter((node) => node.props.rightElementOutsidePressable).map((node) => node.props.title))
            .toEqual(['agent.codex', 'agent.kiro']);
        const handle = remounted.findRowByTitle('agent.codex')?.props.rightElement.props.children;
        await act(async () => {
            handle.props.onKeyDown({ key: 'ArrowDown', preventDefault: vi.fn(), stopPropagation: vi.fn() });
        });
        expect(ordering.save).toHaveBeenLastCalledWith(['agent:kiro', 'acpBackend:review', 'agent:codex']);
        await act(async () => {
            handle.props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } });
        });
        expect(ordering.save).toHaveBeenLastCalledWith(['agent:kiro', 'acpBackend:review', 'agent:codex']);
    });

    it('renders built-in providers without custom ACP and includes ACP backend sections', async () => {
        const Screen = (await import('@/app/(app)/settings/providers')).default;
        const screen = await renderSettingsView(React.createElement(Screen));

        expect(screen.findRowByTitle('agent.codex')).toBeTruthy();
        expect(screen.findRowByTitle('agent.kiro')).toBeTruthy();
        expect(screen.findRowByTitle('agent.customAcp')).toBeFalsy();

        const acpSections = screen.findAllByType('AcpCatalogSettingsSections' as any);
        expect(acpSections).toHaveLength(1);

        await act(async () => {
            screen.pressRowByTitle('agent.codex');
        });

        expect(sessionSettingsEntryState.routerPushSpy).toHaveBeenCalledWith('/settings/providers/codex');
    });
});
