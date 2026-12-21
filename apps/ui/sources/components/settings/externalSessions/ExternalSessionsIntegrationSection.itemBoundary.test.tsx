// @vitest-environment jsdom
import * as React from 'react';
import { findIntegrationAction } from './externalSessionsIntegrationTestControls';
import type { ReactTestInstance } from 'react-test-renderer';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { installUiListsCommonModuleMocks } from '@/components/ui/lists/uiListsTestHelpers';
import type {
    ExternalSessionsAutoLinkSourceDescriptor,
    ExternalSessionsIntegrationDescriptor,
    ExternalSessionsIntegrationOperations,
} from './externalSessionsIntegrationModel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const accessibilityPlatform = vi.hoisted(() => ({
    os: 'web' as 'web' | 'ios' | 'android',
}));
const announceForAccessibilityMock = vi.hoisted(() => vi.fn());
const actionFocusMock = vi.hoisted(() => vi.fn());
const sectionFocusFallbackMock = vi.hoisted(() => vi.fn());
const nativeFocusMock = vi.hoisted(() => vi.fn());
const modalConfirmMock = vi.hoisted(() => vi.fn(async () => false));
let focusTarget: HTMLButtonElement | null = null;

afterEach(() => {
    focusTarget?.remove();
    focusTarget = null;
});

installUiListsCommonModuleMocks({
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            confirmResult: false,
            spies: { confirm: modalConfirmMock },
        }).module;
    },
    reactNative: async () => {
        const {
            createFocusablePressableMock,
            createReactNativeWebMock,
        } = await import('@/dev/testkit/mocks/reactNative');
        const base = await createReactNativeWebMock();
        const FocusableSectionFallbackView = React.forwardRef<
            { focus: () => void },
            Record<string, unknown>
        >(function FocusableSectionFallbackView(props, ref) {
            const focus = props.testID === 'settings-external-sessions-focus-fallback'
                ? sectionFocusFallbackMock
                : () => {};
            React.useImperativeHandle(ref, () => ({ focus }), [focus]);
            return React.createElement('View', props);
        });
        return {
            ...base,
            Pressable: createFocusablePressableMock(actionFocusMock),
            View: FocusableSectionFallbackView,
            findNodeHandle: (target: unknown) => {
                if (
                    typeof target === 'object'
                    && target !== null
                    && 'focus' in target
                    && target.focus === actionFocusMock
                ) {
                    return 101;
                }
                if (
                    typeof target === 'object'
                    && target !== null
                    && 'focus' in target
                    && target.focus === sectionFocusFallbackMock
                ) {
                    return 202;
                }
                return null;
            },
            AccessibilityInfo: {
                ...base.AccessibilityInfo,
                announceForAccessibility: announceForAccessibilityMock,
                setAccessibilityFocus: nativeFocusMock,
            },
            Platform: {
                ...base.Platform,
                get OS() {
                    return accessibilityPlatform.os;
                },
            },
        };
    },
});






vi.mock('expo-clipboard', () => ({
    setStringAsync: vi.fn(),
}));

vi.mock('@legendapp/list/react-native', async importOriginal =>
    (await import('@/dev/testkit/mocks/legendList')).createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(), renderItems: true,
    }).module);




vi.mock('@/components/settings/plugins/diagnostics/PluginDiagnosticsSection', () => ({
    PluginDiagnosticsSection: (props: any) => React.createElement('PluginDiagnosticsSection', props),
}));

function findHostNodeByTestID(
    nodes: readonly ReactTestInstance[],
): ReactTestInstance | undefined {
    return nodes.find((node) => typeof node.type === 'string');
}

function integration(
    key: string,
    state: 'installed_enabled' | 'installed_disabled',
): ExternalSessionsIntegrationDescriptor {
    return {
        key,
        machineId: 'machine-1',
        agent: {
            pluginId: 'acme.external-sessions',
            localId: 'reviewer',
        },
        agentTitle: 'Acme Reviewer',
        state,
        installationId: 'installation-1',
    };
}

function autoLinkSource(
    setEnabled: (enabled: boolean) => Promise<void>,
): ExternalSessionsAutoLinkSourceDescriptor {
    return {
        machineId: 'machine-1',
        agent: {
            pluginId: 'acme.external-sessions',
            localId: 'reviewer',
        },
        agentTitle: 'Acme Reviewer',
        sourcePolicyId: 'source-policy-1',
        enabled: true,
        canChange: true,
        setEnabled,
    };
}

// Prepare the real owner after native/router boundaries, outside behavior deadlines.
await import('./ExternalSessionsIntegrationSection');

describe('ExternalSessionsIntegrationSection Item boundary', () => {
    beforeEach(() => {
        standardCleanup();
        accessibilityPlatform.os = 'web';
        announceForAccessibilityMock.mockClear();
        actionFocusMock.mockClear();
        sectionFocusFallbackMock.mockClear();
        nativeFocusMock.mockClear();
        modalConfirmMock.mockReset();
        modalConfirmMock.mockResolvedValue(false);
    });

    it.each([false, true])(
        'discloses machine-local privacy only while a machine is selected (virtualized=%s)',
        async (virtualized) => {
            const { ExternalSessionsIntegrationSection } = await import(
                './ExternalSessionsIntegrationSection'
            );
            const section = (machineId: string | null) => (
                <ExternalSessionsIntegrationSection
                    integrations={null}
                    autoLinkSources={null}
                    machineId={machineId}
                    agent={null}
                    virtualized={virtualized}
                />
            );
            const screen = await renderScreen(section('machine-1'));
            const privacyTestID = 'settings-external-sessions-integration-privacy';
            expect(screen.findByTestId(privacyTestID)).toBeTruthy();

            await act(async () => { screen.tree.update(section(null)); });
            expect(Boolean(screen.findByTestId(privacyTestID))).toBe(false);

            await act(async () => { screen.tree.update(section('machine-1')); });
            expect(screen.findByTestId(privacyTestID)).toBeTruthy();
        },
    );

    it.each(['web', 'ios'] as const)(
        'keeps focus on the monitoring switch when Disable turns its row into Enable on %s',
        async (platformOS) => {
            accessibilityPlatform.os = platformOS;
            const { ExternalSessionsIntegrationSection } = await import(
                './ExternalSessionsIntegrationSection'
            );
            function ActionReplacementHarness() {
                const [integrations, setIntegrations] = React.useState<readonly ExternalSessionsIntegrationDescriptor[]>([
                    integration('enabled', 'installed_enabled'),
                ]);
                const operations = React.useMemo<ExternalSessionsIntegrationOperations>(() => ({
                    reviewAndInstall: async () => {},
                    disable: async () => {
                        setIntegrations([integration('disabled', 'installed_disabled')]);
                    },
                    enable: async () => {},
                    uninstall: async () => {},
                    checkAgain: async () => {},
                }), []);

                return (
                    <ExternalSessionsIntegrationSection
                        integrations={integrations}
                        autoLinkSources={[]}
                        machineId="machine-1"
                        agent={null}
                        operations={operations}
                    />
                );
            }

            const screen = await renderScreen(<ActionReplacementHarness />);
            await act(async () => {
                findIntegrationAction(screen, 'enabled', 'disable')?.press();
                await Promise.resolve();
            });

            // The row's switch now turns monitoring back on; focus stays with it, never jumping to the section.
            expect(screen.findByTestId('settings-external-sessions-action-disabled-enable')).toBeTruthy();
            expect(sectionFocusFallbackMock).not.toHaveBeenCalled();
            expect(nativeFocusMock).not.toHaveBeenCalled();
        },
    );

    it.each(['web', 'ios'] as const)(
        'returns a disappearing user-updated auto-link policy to the section fallback on %s',
        async (platformOS) => {
            accessibilityPlatform.os = platformOS;
            const { ExternalSessionsIntegrationSection } = await import(
                './ExternalSessionsIntegrationSection'
            );
            function AutoLinkFallbackHarness() {
                const [sources, setSources] = React.useState<
                    readonly ExternalSessionsAutoLinkSourceDescriptor[]
                >([]);
                const source = React.useMemo(
                    () => autoLinkSource(async () => {
                        setSources([]);
                    }),
                    [],
                );

                React.useEffect(() => {
                    setSources([source]);
                }, [source]);

                return (
                    <ExternalSessionsIntegrationSection
                        integrations={[]}
                        autoLinkSources={sources}
                        machineId="machine-1"
                        agent={null}
                    />
                );
            }

            const screen = await renderScreen(<AutoLinkFallbackHarness />);
            const source = findHostNodeByTestID(
                screen.findAllByTestId('settings-external-sessions-auto-link-source'),
            );

            await act(async () => {
                source?.props.onPress();
                await Promise.resolve();
            });

            expect(screen.findAllByTestId('settings-external-sessions-auto-link-source')).toHaveLength(0);
            const fallback = screen.findByTestId('settings-external-sessions-focus-fallback');
            expect(fallback?.props).toMatchObject({
                accessibilityLabel: 'externalSessions.settingsIntegrationsGroupTitle',
                accessible: true,
            });
            if (platformOS === 'web') {
                expect(fallback?.props).toMatchObject({ role: 'region', tabIndex: -1 });
                focusTarget = document.createElement('button');
                document.body.appendChild(focusTarget);
                await act(async () => {
                    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
                    focusTarget?.focus();
                    fallback?.props.onFocus?.();
                });
                expect(screen.findByTestId('settings-external-sessions-focus-fallback')?.props.style)
                    .toMatchObject({
                        outlineStyle: 'solid',
                        outlineWidth: 2,
                        outlineColor: expect.any(String),
                    });
            }
            if (platformOS === 'web') {
                expect(sectionFocusFallbackMock).toHaveBeenCalledOnce();
                expect(actionFocusMock).not.toHaveBeenCalled();
            } else {
                expect(nativeFocusMock).toHaveBeenCalledOnce();
                expect(nativeFocusMock).toHaveBeenLastCalledWith(202);
            }
        },
    );

    it.each(['web', 'ios'] as const)(
        'returns a user-uninstalled integration to the surviving integrations region on %s',
        async (platformOS) => {
            accessibilityPlatform.os = platformOS;
            modalConfirmMock.mockResolvedValueOnce(true);
            const { ExternalSessionsIntegrationSection } = await import(
                './ExternalSessionsIntegrationSection'
            );
            function UninstallFallbackHarness() {
                const [integrations, setIntegrations] = React.useState<
                    readonly ExternalSessionsIntegrationDescriptor[]
                >([integration('enabled', 'installed_enabled')]);
                const operations = React.useMemo<ExternalSessionsIntegrationOperations>(() => ({
                    reviewAndInstall: async () => {},
                    disable: async () => {},
                    enable: async () => {},
                    uninstall: async () => {
                        setIntegrations([]);
                    },
                    checkAgain: async () => {},
                }), []);

                return (
                    <ExternalSessionsIntegrationSection
                        integrations={integrations}
                        autoLinkSources={[]}
                        machineId="machine-1"
                        agent={null}
                        operations={operations}
                    />
                );
            }

            const screen = await renderScreen(<UninstallFallbackHarness />);
            const uninstall = findIntegrationAction(screen, 'enabled', 'uninstall');

            await act(async () => {
                uninstall?.press();
                await Promise.resolve();
            });
            await flushHookEffects({ cycles: 2, turns: 2 });

            expect(modalConfirmMock).not.toHaveBeenCalled();
            expect(findIntegrationAction(screen, 'enabled', 'uninstall')).toBeNull();
            expect(screen.findByTestId('settings-external-sessions-focus-fallback')?.props)
                .toMatchObject({
                    accessibilityLabel: 'externalSessions.settingsIntegrationsGroupTitle',
                    accessible: true,
                });
            if (platformOS === 'web') {
                expect(sectionFocusFallbackMock).toHaveBeenCalledOnce();
                expect(actionFocusMock).not.toHaveBeenCalled();
            } else {
                expect(nativeFocusMock).toHaveBeenCalledOnce();
                expect(nativeFocusMock).toHaveBeenLastCalledWith(202);
            }
        },
    );

    it('does not move focus when Check Again leaves its action in place', async () => {
        const { ExternalSessionsIntegrationSection } = await import(
            './ExternalSessionsIntegrationSection'
        );
        const operations: ExternalSessionsIntegrationOperations = {
            reviewAndInstall: async () => {},
            disable: async () => {},
            enable: async () => {},
            uninstall: async () => {},
            checkAgain: async () => {},
        };
        const screen = await renderScreen(
            <ExternalSessionsIntegrationSection
                integrations={[integration('enabled', 'installed_enabled')]}
                autoLinkSources={[]}
                machineId="machine-1"
                agent={null}
                operations={operations}
            />,
        );
        const checkAgain = findIntegrationAction(screen, 'enabled', 'check_again');

        await act(async () => {
            checkAgain?.press();
            await Promise.resolve();
        });

        expect(findIntegrationAction(screen, 'enabled', 'check_again')).toBeTruthy();
        expect(actionFocusMock).not.toHaveBeenCalled();
        expect(sectionFocusFallbackMock).not.toHaveBeenCalled();
        expect(nativeFocusMock).not.toHaveBeenCalled();
    });

    it('does not move focus when a passive inventory update replaces an action', async () => {
        const { ExternalSessionsIntegrationSection } = await import(
            './ExternalSessionsIntegrationSection'
        );
        const operations: ExternalSessionsIntegrationOperations = {
            reviewAndInstall: async () => {},
            disable: async () => {},
            enable: async () => {},
            uninstall: async () => {},
            checkAgain: async () => {},
        };
        const screen = await renderScreen(
            <ExternalSessionsIntegrationSection
                integrations={[integration('enabled', 'installed_enabled')]}
                autoLinkSources={[]}
                machineId="machine-1"
                agent={null}
                operations={operations}
            />,
        );

        await act(async () => {
            screen.tree.update(
                <ExternalSessionsIntegrationSection
                    integrations={[integration('disabled', 'installed_disabled')]}
                    autoLinkSources={[]}
                    machineId="machine-1"
                    agent={null}
                    operations={operations}
                />,
            );
        });

        expect(screen.findByTestId('settings-external-sessions-action-disabled-enable')).toBeTruthy();
        expect(actionFocusMock).not.toHaveBeenCalled();
        expect(sectionFocusFallbackMock).not.toHaveBeenCalled();
        expect(nativeFocusMock).not.toHaveBeenCalled();
    });

    it('renders the retry status as an accessible keyboard-focusable press target', async () => {
        const retryInventory = vi.fn(async () => {});
        const { ExternalSessionsIntegrationSection } = await import(
            './ExternalSessionsIntegrationSection'
        );
        const screen = await renderScreen(
            <ExternalSessionsIntegrationSection
                integrations={[]}
                autoLinkSources={[]}
                machineId="machine-1"
                agent={null}
                inventoryState={{
                    status: 'error',
                    diagnosticCodes: ['operation_failed'],
                }}
                onRetryInventory={retryInventory}
            />,
        );

        const retry = findHostNodeByTestID(
            screen.findAllByTestId('settings-external-sessions-inventory-status'),
        );
        expect(retry?.type).toBe('Pressable');
        expect(retry?.props.role).toBe('button');
        expect(retry?.props.tabIndex).toBe(0);
        expect(retry?.props['aria-label']).toBeTruthy();

        await act(async () => {
            retry?.props.onPress();
            await Promise.resolve();
        });

        expect(retryInventory).toHaveBeenCalledOnce();
    });

    it.each([
        { code: 'permission_denied', retryable: false },
        { code: 'operation_failed', retryable: true },
    ] as const)('offers recovery appropriate to the $code source refusal', async (diagnostic) => {
        const { ExternalSessionsIntegrationSection } = await import('./ExternalSessionsIntegrationSection');
        const retryInventory = vi.fn(async () => {});
        const screen = await renderScreen(
            <ExternalSessionsIntegrationSection
                integrations={[]}
                autoLinkSources={[]}
                machineId="machine-1"
                agent={null}
                inventoryState={{
                    status: 'partial',
                    diagnosticCodes: [diagnostic.code],
                    autoLinkSourceDiagnostic: diagnostic,
                }}
                onRetryInventory={retryInventory}
            />,
        );

        const retry = screen.findAllByTestId('settings-external-sessions-inventory-retry')
            .find((node) => typeof node.type === 'string' && typeof node.props.onPress === 'function');
        expect(Boolean(retry)).toBe(diagnostic.retryable);
        const status = findHostNodeByTestID(screen.findAllByTestId('settings-external-sessions-inventory-status'));
        expect(status).toBeTruthy();
        expect(status?.props.role).not.toBe('button');
        if (retry) await act(async () => retry.props.onPress());
        expect(retryInventory).toHaveBeenCalledTimes(diagnostic.retryable ? 1 : 0);
    });

    it('uses one polite loading status that becomes one assertive inventory alert', async () => {
        const { ExternalSessionsIntegrationSection } = await import(
            './ExternalSessionsIntegrationSection'
        );
        const screen = await renderScreen(
            <ExternalSessionsIntegrationSection
                integrations={[]}
                autoLinkSources={[]}
                machineId="machine-1"
                agent={null}
                inventoryState={{
                    status: 'loading',
                    diagnosticCodes: [],
                }}
            />,
        );

        const loading = screen.findByTestId('settings-external-sessions-inventory-announcement');
        expect(loading?.props.accessibilityLiveRegion).toBe('polite');
        expect(loading?.props.role).toBe('status');
        expect(loading?.props['aria-live']).toBe('polite');
        expect(screen.tree.root.findAll((node) => (
            typeof node.type === 'string'
            && node.props.accessibilityLiveRegion === 'polite'
        ))).toHaveLength(1);

        accessibilityPlatform.os = 'ios';
        await act(async () => {
            screen.tree.update(
                <ExternalSessionsIntegrationSection
                    integrations={[]}
                    autoLinkSources={[]}
                    machineId="machine-1"
                    agent={null}
                    inventoryState={{
                        status: 'error',
                        diagnosticCodes: ['operation_failed'],
                    }}
                    onRetryInventory={async () => {}}
                />,
            );
        });

        const error = screen.findByTestId('settings-external-sessions-inventory-announcement');
        expect(error?.props.accessibilityRole).toBe('alert');
        expect(error?.props.accessibilityLiveRegion).toBe('assertive');
        expect(error?.props.role).toBe('alert');
        expect(error?.props['aria-live']).toBe('assertive');
        expect(screen.tree.root.findAll((node) => (
            typeof node.type === 'string'
            && node.props.accessibilityLiveRegion === 'assertive'
        ))).toHaveLength(1);
        expect(announceForAccessibilityMock).toHaveBeenCalledOnce();
        expect(announceForAccessibilityMock).toHaveBeenLastCalledWith(
            'externalSessions.settingsIntegrationInventoryErrorTitle. externalSessions.settingsIntegrationInventoryErrorSubtitle',
        );
        expect(announceForAccessibilityMock).not.toHaveBeenCalledWith(
            expect.stringContaining('operation_failed'),
        );

        await act(async () => {
            screen.tree.update(
                <ExternalSessionsIntegrationSection
                    integrations={[]}
                    autoLinkSources={[]}
                    machineId="machine-1"
                    agent={null}
                    inventoryState={{
                        status: 'ready',
                        diagnosticCodes: [],
                    }}
                />,
            );
        });
        await act(async () => {
            screen.tree.update(
                <ExternalSessionsIntegrationSection
                    integrations={[]}
                    autoLinkSources={[]}
                    machineId="machine-1"
                    agent={null}
                    inventoryState={{
                        status: 'error',
                        diagnosticCodes: ['operation_failed'],
                    }}
                    onRetryInventory={async () => {}}
                />,
            );
        });

        expect(announceForAccessibilityMock).toHaveBeenCalledTimes(2);
    });
});
