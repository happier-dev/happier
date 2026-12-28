import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createSessionFixture, findTestInstanceByTypeContainingText, pressTestInstanceAsync, renderScreen as renderPanelScreen } from '@/dev/testkit';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { buildAgentUniverseBackendTargetKey } from '@/agents/catalog/agentUniverse';
import { installAgentInputCommonModuleMocks } from './agentInputTestHelpers';
import { settingsDefaults, type Settings } from '@/sync/domains/settings/settings';
import { resolveBrandMarkGlyphSlotPx } from '@/components/ui/icons/iconOpticalAlignment';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX } from './definitions/agentInputChipIconMetrics';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let lastOptionPickerOverlayProps: any = null;
const modalShowMock = vi.fn();
const modalPromptMock = vi.fn();
let lastPopoverProps: any = null;
let lastActionMenuPopoverContentProps: any = null;
let mockAgentInputActionBarLayout: Settings['agentInputActionBarLayout'] = 'wrap';
let mockWindowWidth = 800;
const storageSettings: Settings = {
    ...settingsDefaults,
    agentInputEnterToSend: true,
    agentInputActionBarLayout: 'wrap',
    agentInputChipDensity: 'labels',
    sessionPermissionModeApplyTiming: 'immediate',
};
const codexSessionMetadata = createSessionFixture({
    metadata: { path: '/tmp', host: 'test-host', flavor: 'codex' },
}).metadata!;
const codexAgentTargetKey = buildAgentUniverseBackendTargetKey('codex');

installAgentInputCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('View', props, props.children),
            Text: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('Text', props, props.children),
            Pressable: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('Pressable', props, props.children),
            ScrollView: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('ScrollView', props, props.children),
            ActivityIndicator: (props: Record<string, unknown>) => React.createElement('ActivityIndicator', props, null),
            Platform: {
                OS: 'ios',
                select: (v: any) => v.ios,
            },
            useWindowDimensions: () => ({ width: mockWindowWidth, height: 600 }),
            Dimensions: {
                get: () => ({ width: mockWindowWidth, height: 600, scale: 1, fontScale: 1 }),
            },
        });
    },
    icons: async () => ({
        Ionicons: (props: Record<string, unknown>) => React.createElement('Ionicons', props, null),
        Octicons: (props: Record<string, unknown>) => React.createElement('Octicons', props, null),
    }),
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key: string, params?: { name?: string; agent?: string; mode?: string }) => {
                if (key === 'agentInput.mode.badgeA11y') return `Mode: ${params?.name ?? ''}`;
                if (key === 'agentInput.permissionMode.ownDefaultWithAskFirstDescription') {
                    return `${key}(${params?.agent}, ${params?.mode})`;
                }
                return key;
            },
        });
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        const modalMock = createModalModuleMock();
        modalMock.spies.show.mockImplementation((...args) => modalShowMock(...args));
        modalMock.spies.prompt.mockImplementation((...args) => modalPromptMock(...args));
        return modalMock.module;
    },
});
const runtime = installSessionPaneRuntimeTestHarness();
const { storage } = await import('@/sync/domains/state/storageStore');
async function renderScreen(element: React.ReactElement) {
    storage.setState({ settings: { ...storageSettings, agentInputActionBarLayout: mockAgentInputActionBarLayout } });
    return renderPanelScreen(element, { wrapper: runtime.Wrapper });
}

function findIconNode(
    tree: Awaited<ReturnType<typeof renderScreen>>['tree'] | { root: any } | { findAll: (predicate: (node: any) => boolean) => any[] },
    name: string,
): any {
    const root = 'root' in tree ? tree.root : tree;
    return root.findAll((node: any) => (
        typeof node.type === 'string' &&
        String(node.type) === 'Icon' &&
        (node.props as any)?.name === name
    ))[0];
}

vi.mock('expo-image', () => ({
    Image: (props: Record<string, unknown>) => React.createElement('Image', props, null),
}));

vi.mock('@/agents/presentation/AgentCatalogIdentityIcon', () => ({
    AgentCatalogIdentityIcon: (props: Record<string, unknown>) => React.createElement('AgentCatalogIdentityIcon', props),
}));

vi.mock('@/components/tools/shell/permissions/PermissionFooter', () => ({
    PermissionFooter: () => null,
}));

vi.mock('@/agents/catalog/catalog', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/agents/catalog/catalog')>()),
    getAgentIconSvgXml: (agentId: string) => (
        agentId === 'codex' || agentId === 'pi' || agentId === 'opencode'
            ? '<svg viewBox="0 0 16 16"><path fill="#111111" d="M8 0 16 8 8 16 0 8Z" /></svg>'
            : null
    ),
    getAgentIconSource: () => null,
    getAgentIconTintColor: () => null,
}));

vi.mock('@/components/ui/forms/MultiTextInput', () => ({
    MultiTextInput: (props: Record<string, unknown>) => React.createElement('MultiTextInput', props, null),
}));

vi.mock('@/components/ui/forms/Switch', () => ({
    Switch: (props: Record<string, unknown>) => React.createElement('Switch', props, null),
}));

vi.mock('@/components/ui/theme/haptics', () => ({
    hapticsLight: () => {},
    hapticsError: () => {},
}));

vi.mock('@/components/ui/feedback/Shaker', () => ({
    Shaker: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement(React.Fragment, null, props.children),
}));

vi.mock('@/components/ui/status/StatusDot', () => ({
    StatusDot: () => null,
}));

vi.mock('@/components/ui/popover', () => ({
    Popover: (props: any) => {
        lastPopoverProps = props;
        if (!props.open) return null;
        return typeof props.children === 'function'
            ? props.children({ maxHeight: 600 })
            : props.children ?? null;
    },
    PopoverScope: ({ children }: any) => React.createElement(React.Fragment, null, children),
    usePopoverBoundaryRef: () => React.createRef(),
    MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS: {},
}));

vi.mock('@/components/ui/overlays/FloatingOverlay', () => ({
    FloatingOverlay: (props: any) => React.createElement('FloatingOverlay', props, props.children ?? null),
}));

vi.mock('@/components/ui/scroll/useScrollEdgeFades', () => ({
    useScrollEdgeFades: () => ({
        canScrollX: false,
        visibility: { left: false, right: false },
        onViewportLayout: () => {},
        onContentSizeChange: () => {},
        onScroll: () => {},
        onMomentumScrollEnd: () => {},
    }),
}));

vi.mock('@/components/ui/scroll/ScrollEdgeFades', () => ({
    ScrollEdgeFades: () => null,
}));

vi.mock('@/components/ui/scroll/ScrollEdgeIndicators', () => ({
    ScrollEdgeIndicators: () => null,
}));

vi.mock('@/components/sessions/sourceControl/status', () => ({
    SourceControlStatusBadge: () => null,
    useHasMeaningfulScmStatus: () => false,
}));

vi.mock('@/components/sessions/pickers/OptionPickerOverlay', async () => {
    const { OptionPickerPaneSlotsContext } = await import('@/components/sessions/pickers/optionPickerPaneSlots');
    return {
    OptionPickerOverlay: (props: any) => {
        // The Agent's own options are drawn inside the model list's scroll area.
        const paneSlots = React.useContext(OptionPickerPaneSlotsContext);
        if (props.title === 'agentInput.model.title') {
            lastOptionPickerOverlayProps = props;
        }
        const optionTestIDPrefix = props.optionTestIDPrefix ?? 'model-picker-overlay-option';
        const refreshTestID = props.refreshTestID ?? 'model-picker-overlay-refresh';
        const probe = props.probe;
        return React.createElement(
            'OptionPickerOverlay',
            props,
            props.title,
            props.summary ?? null,
            props.headerAccessory ?? null,
            typeof probe?.onRefresh === 'function' ? React.createElement(
                'Pressable',
                {
                    testID: refreshTestID,
                    onPress: probe.phase === 'idle' ? probe.onRefresh : undefined,
                },
                null,
            ) : null,
            props.options?.map((option: { value: string; label: string }) => React.createElement(
                'Pressable',
                {
                    key: option.value,
                    testID: `${optionTestIDPrefix}:${option.value}`,
                    onPress: () => props.onSelect(option.value),
                },
                option.label,
            )) ?? null,
            paneSlots?.leading ?? null,
            paneSlots?.trailing ?? null,
        );
    },
    };
});

vi.mock('@/hooks/ui/useKeyboardHeight', () => ({
    useKeyboardHeight: () => 0,
}));


vi.mock('./components/AgentInputActionMenuPopoverContent', () => ({
    AgentInputActionMenuPopoverContent: (props: any) => {
        lastActionMenuPopoverContentProps = props;
        return React.createElement(
            'View',
            { testID: 'agent-input-action-menu-overlay' },
            Array.isArray(props.actionMenuActions)
                ? props.actionMenuActions.map((action: { id?: string; label?: string; onPress?: () => void }, index: number) => React.createElement(
                    'Pressable',
                    {
                        key: action.id ?? `action-${index}`,
                        testID: `agent-input-action-menu-action:${action.id ?? index}`,
                        onPress: action.onPress,
                    },
                    action.label ?? action.id ?? null,
                )).concat(props.children ?? [])
                : props.children ?? null,
        );
    },
}));

const { AgentInput } = await import('./AgentInput');
const { KeyboardShortcutProvider, useKeyboardCommand } = await import('@/keyboard/KeyboardShortcutProvider');

function KeyboardCommandProbe({ onReady }: { onReady: (execute: ReturnType<typeof useKeyboardCommand>) => void }) {
    const execute = useKeyboardCommand();
    React.useEffect(() => { onReady(execute); }, [execute, onReady]);
    return null;
}

describe('AgentInput (modelOptionsOverride)', () => {
    it('runs registered composer mode and picker commands through the mounted control owners', async () => {
        const { createAttachmentActionChip } = await import('./sessionActions/createAttachmentActionChip');
        let execute: ReturnType<typeof useKeyboardCommand> = () => false;
        const onSessionModeChange = vi.fn();
        const onPermissionModeChange = vi.fn();
        const onPickFile = vi.fn();
        const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}>
            <KeyboardCommandProbe onReady={command => { execute = command; }} />
            <AgentInput value="draft" placeholder="placeholder" onChangeText={() => {}} onSend={() => {}}
                autocompleteKinds={[]} autocompleteSuggestions={async () => []}
                agentType="codex" permissionMode="default" onPermissionModeChange={onPermissionModeChange}
                modelMode="default" onModelModeChange={() => {}}
                extraActionChips={[createAttachmentActionChip({ onPickFile, onPickImage: () => {} })]}
                modelOptionsOverride={[{ value: 'default', label: 'Default', description: '' }]}
                acpSessionModeOptionsOverride={[{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }]}
                acpSessionModeSelectedIdOverride="build" onAcpSessionModeChange={onSessionModeChange} />
        </KeyboardShortcutProvider>);
        const field = screen.tree.root.findAll(node => node.props.testID === 'new-session-composer-input' && typeof node.props.onFocus === 'function')[0];
        expect(field).toBeDefined();
        await act(async () => { field.props.onFocus(); });
        await act(async () => { expect(execute('mode.cycle')).toBe(true); });
        expect(onSessionModeChange).toHaveBeenCalledWith('plan');
        expect(onPermissionModeChange).not.toHaveBeenCalled();
        await act(async () => { expect(execute('permission.cycle')).toBe(true); });
        expect(onPermissionModeChange).toHaveBeenCalled();
        await act(async () => { expect(execute('composer.attachFile')).toBe(true); });
        expect(onPickFile).toHaveBeenCalledOnce();
        await act(async () => { expect(execute('session.model.choose')).toBe(true); });
        expect(lastOptionPickerOverlayProps).not.toBeNull();
    });
    beforeEach(() => {
        modalPromptMock.mockReset();
        modalShowMock.mockReset();
        mockAgentInputActionBarLayout = 'wrap';
        mockWindowWidth = 800;
        lastOptionPickerOverlayProps = null;
        lastPopoverProps = null;
        lastActionMenuPopoverContentProps = null;
    });

    it('closes the plus menu when a source chosen from it opens the model list', async () => {
        const { SessionModelSourceBrowseHandoffContext } = await import('@/components/sessions/modelPicker/SessionModelSourceBrowseHandoff');
        let browse: React.ContextType<typeof SessionModelSourceBrowseHandoffContext> = null;
        let requestControl: ((intent: { chipPopover: string }) => void) | null = null;
        const HandoffProbe = () => { browse = React.useContext(SessionModelSourceBrowseHandoffContext) ?? browse; return null; };
        const screen = await renderScreen(<AgentInput value="draft" placeholder="placeholder" onChangeText={() => {}} onSend={() => {}}
            autocompleteKinds={[]} autocompleteSuggestions={async () => []} agentType="codex"
            permissionMode="default" onPermissionModeChange={() => {}} modelMode="default" onModelModeChange={() => {}}
            modelOptionsOverride={[{ value: 'default', label: 'Default', description: '' }]}
            onComposerControlRequestChange={(request) => { requestControl = request; }}
            extraActionChips={[{ key: 'runs-through', controlId: 'connectedServices',
                placement: { id: 'connectedServices', title: 'Runs through', defaultPlacement: 'overflow' }, render: () => null,
                collapsedContentPopover: { title: 'Runs through', renderContent: () => <HandoffProbe /> } }]} />);
        await act(async () => requestControl?.({ chipPopover: 'runs-through' }));
        // The person comes back to the menu (a dialog over it closed) before the source is known.
        await screen.pressByTestIdAsync('agent-input-action-menu-button');
        expect(screen.findByTestId('agent-input-action-menu-overlay')).toBeTruthy();
        await act(async () => { browse!.browse(codexAgentTargetKey, { connectionId: 'pc_1', label: 'Gateway' }); });
        expect(lastOptionPickerOverlayProps).not.toBeNull();
        expect(screen.findByTestId('agent-input-action-menu-overlay')).toBeNull();
    });

    it('prefers modelOptionsOverride over getModelOptionsForSession()', async () => {

        lastOptionPickerOverlayProps = null;

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    modelOptionsOverride: [
                        { value: 'default', label: 'Default (override)', description: '' },
                        { value: 'override-model', label: 'Override Model', description: '' },
                    ],
                }));
        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(lastOptionPickerOverlayProps).not.toBeNull();
        expect((lastOptionPickerOverlayProps.options ?? []).map((o: any) => o.value)).toEqual(['default', 'override-model']);
    });

    it('adds a description to the CLI settings option when other models include descriptions', async () => {

        lastOptionPickerOverlayProps = null;

        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'codex',
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'default',
            onModelModeChange: () => {},
            modelOptionsOverride: [
                { value: 'default', label: 'Use CLI settings', description: '' },
                { value: 'override-model', label: 'Override Model', description: 'A described model' },
            ],
        }));
        await screen.pressByTestIdAsync('agent-input-agent-chip');

        const defaultOption = (lastOptionPickerOverlayProps?.options ?? []).find((o: any) => o.value === 'default');
        expect(defaultOption).toBeTruthy();
        expect(typeof defaultOption.description).toBe('string');
        expect(String(defaultOption.description).trim().length).toBeGreaterThan(0);
    });

    it('passes probe state through to OptionPickerOverlay when provided', async () => {

        lastOptionPickerOverlayProps = null;
        const onRefresh = vi.fn();

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    modelOptionsOverride: [
                        { value: 'default', label: 'Default (override)', description: '' },
                    ],
                    modelOptionsOverrideProbe: { phase: 'loading', onRefresh },
                } as any));
        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(lastOptionPickerOverlayProps?.probe?.phase).toBe('loading');
        expect(typeof lastOptionPickerOverlayProps?.probe?.onRefresh).toBe('function');
        lastOptionPickerOverlayProps?.probe?.onRefresh?.();
        expect(onRefresh).toHaveBeenCalledTimes(1);
        const refresh = screen.findByTestId('model-picker-overlay-refresh');
        expect(refresh).toBeTruthy();
        expect(refresh?.props?.onPress).toBeUndefined();
    });

    it('submits inline custom models through OptionPickerOverlay without opening a modal prompt', async () => {
        const onModelModeChange = vi.fn();
        lastOptionPickerOverlayProps = null;

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'claude',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange,
                    modelOptionsOverride: [
                        { value: 'default', label: 'Default (override)', description: '' },
                    ],
                }));

        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(typeof lastOptionPickerOverlayProps?.onSubmitCustomValue).toBe('function');

        await act(async () => {
            lastOptionPickerOverlayProps.onSubmitCustomValue('custom-model');
        });

        expect(onModelModeChange).toHaveBeenCalledWith('custom-model');
        expect(modalPromptMock).not.toHaveBeenCalled();
    });

    it('does not report discovery activity from empty metadata alone', async () => {

        lastOptionPickerOverlayProps = null;

        const metadata = {
            ...codexSessionMetadata,
            acpSessionModelsV1: {
                v: 1,
                agentId: 'codex',
                updatedAt: 1,
                currentModelId: 'default',
                availableModels: [],
            },
        } as any;

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    metadata,
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                } as any));
        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(lastOptionPickerOverlayProps?.probe).toBeUndefined();
        expect((lastOptionPickerOverlayProps?.options ?? []).map((o: any) => o.value)).toEqual(['default']);
    });

    it('does not invent a loading probe for an observed empty session catalog', async () => {

        lastOptionPickerOverlayProps = null;

        const metadata = {
            ...codexSessionMetadata,
            sessionModelsV1: {
                v: 1,
                agentId: 'codex',
                updatedAt: 1,
                currentModelId: 'default',
                availableModels: [],
            },
        } as any;

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    metadata,
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                } as any));
        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(lastOptionPickerOverlayProps?.probe).toBeUndefined();
        expect((lastOptionPickerOverlayProps?.options ?? []).map((o: any) => o.value)).toEqual(['default']);
    });

    it('updates the model list when session models arrive', async () => {

        lastOptionPickerOverlayProps = null;

        const metadataLoading = {
            ...codexSessionMetadata,
            acpSessionModelsV1: {
                v: 1,
                agentId: 'codex',
                updatedAt: 1,
                currentModelId: 'default',
                availableModels: [],
            },
        } as any;

        const metadataLoaded = {
            ...metadataLoading,
            acpSessionModelsV1: {
                ...metadataLoading.acpSessionModelsV1,
                updatedAt: 2,
                availableModels: [{ id: 'session-model', name: 'Session Model' }],
            },
        } as any;

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    metadata: metadataLoading,
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                } as any));
        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(lastOptionPickerOverlayProps?.probe).toBeUndefined();

        await act(async () => {
            await screen.update(
                React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    metadata: metadataLoaded,
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                } as any),
            );
        });

        expect(lastOptionPickerOverlayProps?.probe).toBeUndefined();
        expect((lastOptionPickerOverlayProps?.options ?? []).map((o: any) => o.value)).toEqual(['default', 'session-model']);
    });

    it('honors an authoritative empty session model catalog', async () => {

        lastOptionPickerOverlayProps = null;

        const metadataLoaded = {
            ...codexSessionMetadata,
            acpSessionModelsV1: {
                v: 1,
                agentId: 'codex',
                updatedAt: 1,
                currentModelId: 'default',
                availableModels: [{ id: 'session-model', name: 'Session Model' }],
            },
        } as any;

        const metadataRefreshing = {
            ...metadataLoaded,
            acpSessionModelsV1: {
                ...metadataLoaded.acpSessionModelsV1,
                updatedAt: 2,
                availableModels: [],
            },
        } as any;

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    metadata: metadataLoaded,
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                } as any));
        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect((lastOptionPickerOverlayProps?.options ?? []).map((o: any) => o.value)).toEqual(['default', 'session-model']);
        expect(lastOptionPickerOverlayProps?.probe).toBeUndefined();

        await act(async () => {
            await screen.update(
                React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    metadata: metadataRefreshing,
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                } as any),
            );
        });

        expect(lastOptionPickerOverlayProps?.probe).toBeUndefined();
        expect((lastOptionPickerOverlayProps?.options ?? []).map((o: any) => o.value)).toEqual(['default']);
    });

    it('renders an ACP session mode picker from preflight override options when provided', async () => {
        const onAcpSessionModeChange = vi.fn();

        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'opencode',
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'default',
            onModelModeChange: () => {},
            acpSessionModeOptionsOverride: [
                { id: 'default', name: 'Default' },
                { id: 'plan', name: 'Plan', description: 'Reads and proposes a plan; changes nothing yet.' },
                { id: 'build', name: 'Build', description: 'Edits files and runs commands.' },
            ],
            acpSessionModeSelectedIdOverride: null,
            onAcpSessionModeChange,
        } as any));

        const modeChip = screen.findByTestId('agent-input-session-mode-chip');
        expect(modeChip).toBeTruthy();

        // DESIGN.md: never tap-to-cycle. A tap shows every mode with what it does; nothing changes yet.
        await screen.pressByTestIdAsync('agent-input-session-mode-chip');
        expect(onAcpSessionModeChange).not.toHaveBeenCalled();
        expect(screen.findByTestId('agent-input-selection-list-popover')).toBeTruthy();
        expect(screen.getTextContent()).toContain('Reads and proposes a plan; changes nothing yet.');
        expect(screen.getTextContent()).toContain('Edits files and runs commands.');
        await screen.pressByTestIdAsync('selection-list:session-mode-root:option:plan');
        expect(onAcpSessionModeChange).toHaveBeenCalledWith('plan');
    });

    it('opens the Mode picker and requests discovery when only the default is known', async () => {
        const onOpen = vi.fn();
        const onAcpSessionModeChange = vi.fn();
        const props: React.ComponentProps<typeof AgentInput> = {
            value: '', placeholder: 'Message', onChangeText: () => {}, onSend: () => {},
            autocompleteKinds: [], autocompleteSuggestions: async () => [],
            agentType: 'opencode', onAcpSessionModeChange,
            acpSessionModeOptionsOverride: [{ id: 'default', name: 'Default' }],
        };
        const screen = await renderScreen(<AgentInput {...props}
            acpSessionModeOptionsOverrideProbe={{ phase: 'idle', onOpen }}
        />);
        expect(onOpen).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('agent-input-session-mode-chip');
        expect(onOpen).toHaveBeenCalledTimes(1);
        expect(onAcpSessionModeChange).not.toHaveBeenCalled();
        await screen.update(<AgentInput {...props} acpSessionModeOptionsOverride={[
            { id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }, { id: 'build', name: 'Build' },
        ]} />);
        await screen.pressByTestIdAsync('selection-list:session-mode-root:option:plan');
        expect(onAcpSessionModeChange).toHaveBeenCalledWith('plan');
    });

    it.each([null, 'default'] as const)('distinguishes unset permissions from native Default in preflight (%s)', async (selectedModeId) => {
        const onAcpSessionModeChange = vi.fn();
        const screen = await renderScreen(React.createElement(AgentInput, {
            value: '',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'devin',
            metadata: { path: '/tmp', host: 'test-host', flavor: 'devin' },
            onAcpSessionModeChange,
            acpSessionModeOptionsOverride: [
                { id: 'default', name: 'Native Default' },
                { id: 'plan', name: 'Plan' },
                { id: 'auto', name: 'Auto' },
                { id: 'dontAsk', name: "Don't ask" },
            ],
            acpSessionModeSelectedIdOverride: selectedModeId,
        }));

        await screen.pressByTestIdAsync('agent-input-session-mode-chip');
        const clearChoice = screen.findByTestId('selection-list:session-mode-root:option-wrapper');
        const nativeDefaultChoice = screen.findByTestId('selection-list:session-mode-root:option-wrapper:default');
        expect(clearChoice).toBeTruthy();
        expect(nativeDefaultChoice).toBeTruthy();
        const selectedState = (row: NonNullable<typeof clearChoice>) => row.findAll(
            (node) => typeof node.props.accessibilityState?.selected === 'boolean',
        )[0]?.props.accessibilityState.selected;
        expect(selectedState(clearChoice!)).toBe(selectedModeId === null);
        expect(selectedState(nativeDefaultChoice!)).toBe(selectedModeId === 'default');
        await screen.pressByTestIdAsync('selection-list:session-mode-root:option');
        expect(onAcpSessionModeChange).toHaveBeenCalledWith('');
    });

    it('offers a small mapped native-mode list as a choice, including the permission setting', async () => {
        const onAcpSessionModeChange = vi.fn();
        const screen = await renderScreen(React.createElement(AgentInput, {
            value: '',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'devin',
            metadata: { path: '/tmp', host: 'test-host', flavor: 'devin' },
            onAcpSessionModeChange,
            acpSessionModeOptionsOverride: [
                { id: 'default', name: 'Native Default' },
                { id: 'plan', name: 'Plan' },
            ],
            acpSessionModeSelectedIdOverride: 'plan',
        }));

        await screen.pressByTestIdAsync('agent-input-session-mode-chip');
        expect(onAcpSessionModeChange).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('selection-list:session-mode-root:option');
        expect(onAcpSessionModeChange).toHaveBeenCalledWith('');
    });

    it('calls onAcpSessionModeChange when selecting a preflight ACP mode', async () => {
        const onAcpSessionModeChange = vi.fn();

        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'opencode',
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'default',
            onModelModeChange: () => {},
            acpSessionModeOptionsOverride: [
                { id: 'default', name: 'Default' },
                { id: 'plan', name: 'Plan' },
                { id: 'build', name: 'Build' },
                { id: 'review', name: 'Review' },
            ],
            acpSessionModeSelectedIdOverride: null,
            onAcpSessionModeChange,
        } as any));

        await screen.pressByTestIdAsync('agent-input-session-mode-chip');
        expect(screen.findByTestId('agent-input-selection-list-popover')).toBeTruthy();
        await screen.pressByTestIdAsync('selection-list:session-mode-root:option:plan');

        expect(onAcpSessionModeChange).toHaveBeenCalledWith('plan');
    });

    it('opens a choice for the ACP mode chip even with only build and plan', async () => {
        const onAcpSessionModeChange = vi.fn();
        modalShowMock.mockReset();

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'opencode',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    acpSessionModeOptionsOverride: [
                        { id: 'build', name: 'Build' },
                        { id: 'plan', name: 'Plan' },
                    ],
                    acpSessionModeSelectedIdOverride: 'build',
                    onAcpSessionModeChange,
                } as any));

        const modeChip = screen.findByTestId('agent-input-session-mode-chip');
        expect(modeChip).toBeTruthy();
        expect(modeChip?.props.accessibilityLabel).toContain('Build');
        expect(findIconNode(modeChip!, 'rocket-launch')).toBeTruthy();
        expect(findIconNode(modeChip!, 'list')).toBeUndefined();

        await screen.pressByTestIdAsync('agent-input-session-mode-chip');

        expect(onAcpSessionModeChange).not.toHaveBeenCalled();
        expect(modalShowMock).not.toHaveBeenCalled();
        expect(screen.findByTestId('agent-input-selection-list-popover')).toBeTruthy();
        await screen.pressByTestIdAsync('selection-list:session-mode-root:option:plan');
        expect(onAcpSessionModeChange).toHaveBeenCalledWith('plan');
    });

    it('keeps the existing list icon and bare mode label when the selected ACP mode is Plan', async () => {

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'opencode',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    acpSessionModeOptionsOverride: [
                        { id: 'default', name: 'Build' },
                        { id: 'plan', name: 'Plan' },
                    ],
                    acpSessionModeSelectedIdOverride: 'plan',
                    onAcpSessionModeChange: () => {},
                } as any));
        const modeChip = screen.findByTestId('agent-input-session-mode-chip');
        expect(modeChip).toBeTruthy();
        expect(modeChip?.props.accessibilityLabel).toContain('Plan');
        expect(findIconNode(modeChip!, 'list')).toBeTruthy();
        expect(findIconNode(modeChip!, 'rocket-launch')).toBeUndefined();
        expect(screen.findByTestId('agent-input-session-mode-chip-label:plan')).toBeTruthy();
    });

    it('opens ACP mode picker popover instead of cycling when selectable options exceed threshold', async () => {
        const onAcpSessionModeChange = vi.fn();
        modalShowMock.mockReset();

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'opencode',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    acpSessionModeOptionsOverride: [
                        { id: 'default', name: 'Default' },
                        { id: 'plan', name: 'Plan' },
                        { id: 'build', name: 'Build' },
                        { id: 'review', name: 'Review' },
                    ],
                    acpSessionModeSelectedIdOverride: null,
                    onAcpSessionModeChange,
                } as any));
        const modeChip = screen.findByTestId('agent-input-session-mode-chip');
        expect(modeChip).toBeTruthy();

        await screen.pressByTestIdAsync('agent-input-session-mode-chip');

        expect(onAcpSessionModeChange).not.toHaveBeenCalled();
        expect(modalShowMock).not.toHaveBeenCalled();
        expect(screen.findByTestId('agent-input-selection-list-popover')).toBeTruthy();
        expect(screen.findByTestId('selection-list:session-mode-root:option:review')).toBeTruthy();
        await screen.pressByTestIdAsync('selection-list:session-mode-root:option:build');
        expect(onAcpSessionModeChange).toHaveBeenCalledWith('build');
    });

    it('opens env chip popover content instead of invoking the legacy env click callback when custom content exists', async () => {
        const onEnvVarsClick = vi.fn();
        storage.getState().applyLocalSettings({ navigationSurfacePlacementsV1: { composer: { orderedIds: [], placements: { env: 'pinned' } } } });

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    envVarsCount: 2,
                    onEnvVarsClick,
                    envVarsPopover: {
                        renderContent: ({ requestClose }: { requestClose: () => void }) => React.createElement(
                            'Pressable',
                            { testID: 'env-vars-close-button', onPress: requestClose },
                            null,
                        ),
                    },
                } as any));
        const envVarsChip = screen.findByTestId('agent-input-env-vars-chip');
        expect(envVarsChip).toBeTruthy();

        await screen.pressByTestIdAsync('agent-input-env-vars-chip');

        expect(onEnvVarsClick).not.toHaveBeenCalled();
        expect(screen.findByTestId('agent-input-content-popover')).toBeTruthy();
        expect(screen.findByTestId('env-vars-close-button')).toBeTruthy();
        await screen.pressByTestIdAsync('env-vars-close-button');
        expect(screen.findByTestId('agent-input-content-popover')).toBeNull();
    });

    it('shows a cold saved Preset when the profile chip opens and releases its catalog on close', async () => {
        const onProfileClick = vi.fn();
        const closeCatalog = vi.fn();
        storage.getState().applyLocalSettings({ navigationSurfacePlacementsV1: { composer: { orderedIds: [], placements: { profile: 'pinned' } } } });

        function ColdStartComposer() {
            const [catalogOpen, setCatalogOpen] = React.useState(false);
            return React.createElement(AgentInput, {
                value: 'hello',
                placeholder: 'placeholder',
                onChangeText: () => {},
                onSend: () => {},
                autocompleteKinds: [],
                autocompleteSuggestions: async () => [],
                agentType: 'codex',
                permissionMode: 'default',
                onPermissionModeChange: () => {},
                modelMode: 'default',
                onModelModeChange: () => {},
                onProfileClick,
                profilePopover: {
                    onRequestOpen: () => setCatalogOpen(true),
                    onRequestClose: () => {
                        setCatalogOpen(false);
                        closeCatalog();
                    },
                    renderContent: ({ requestClose }) => React.createElement(
                        'Pressable',
                        { testID: catalogOpen ? 'saved-preset-row' : 'built-in-preset-row', onPress: requestClose },
                        catalogOpen ? 'Saved Preset' : 'Code',
                    ),
                },
            });
        }

        const screen = await renderScreen(React.createElement(ColdStartComposer));
        const profileChip = screen.findByTestId('agent-input-profile-chip');
        expect(profileChip).toBeTruthy();
        expect(screen.findByTestId('saved-preset-row')).toBeNull();

        await screen.pressByTestIdAsync('agent-input-profile-chip');

        expect(onProfileClick).not.toHaveBeenCalled();
        expect(screen.findByTestId('saved-preset-row')).toBeTruthy();
        await screen.pressByTestIdAsync('saved-preset-row');
        expect(screen.findByTestId('agent-input-content-popover')).toBeNull();
        expect(closeCatalog).toHaveBeenCalledOnce();
    });

    it.each([
        { agentType: 'claude', canChangeMode: true, showsAskFirst: true },
        { agentType: 'claude', canChangeMode: false, showsAskFirst: false },
        { agentType: 'qwen', canChangeMode: true, showsAskFirst: false },
    ] as const)('shows the Ask first option and hint only when available ($agentType, $canChangeMode)', async ({
        agentType, canChangeMode, showsAskFirst,
    }) => {
        const onAcpSessionModeChange = vi.fn();
        const screen = await renderScreen(React.createElement(AgentInput, {
            value: '',
            placeholder: 'Message',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType,
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            ...(canChangeMode ? { onAcpSessionModeChange } : {}),
        }));
        await screen.pressByTestIdAsync('agent-input-permission-chip');
        const defaultOption = screen.findByTestId('permission-mode-default');
        expect(defaultOption).toBeTruthy();
        const defaultDescription = screen.getTextContent(defaultOption!);
        expect(defaultDescription).toContain(showsAskFirst
            ? 'agentInput.permissionMode.ownDefaultWithAskFirstDescription(agentInput.agent.claude, settingsActions.modes.askFirst)'
            : 'agentInput.permissionMode.ownDefaultDescription');
        if (showsAskFirst) {
            await screen.pressByTestIdAsync('agent-input-session-mode-chip');
            expect(screen.getTextContent()).toContain('settingsActions.modes.askFirst');
            expect(screen.getTextContent()).toContain('agentInput.mode.askFirstDescription');
            await screen.pressByTestIdAsync('selection-list:session-mode-root:option:ask-first');
            expect(onAcpSessionModeChange).toHaveBeenCalledWith('ask-first');
        }
    });

    it('opens the permission chip with the shared popover instead of invoking the legacy permission click callback', async () => {
        const onPermissionClick = vi.fn();

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    permissionMode: 'default',
                    onPermissionClick,
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                } as any));

        await screen.pressByTestIdAsync('agent-input-permission-chip');

        expect(onPermissionClick).not.toHaveBeenCalled();
        expect(screen.findByTestId('agent-input-content-popover')).toBeTruthy();
    });

    it('closes the action menu when opening the permission chip popover', async () => {
        mockAgentInputActionBarLayout = 'wrap';

        try {
            const screen = await renderScreen(React.createElement(AgentInput, {
                        value: 'hello',
                        placeholder: 'placeholder',
                        onChangeText: () => {},
                        onSend: () => {},
                        autocompleteKinds: [],
                        autocompleteSuggestions: async () => [],
                        agentType: 'codex',
                        permissionMode: 'default',
                        onPermissionModeChange: () => {},
                        modelMode: 'default',
                        onModelModeChange: () => {},
                    } as any));
            expect(screen.findByTestId('agent-input-action-menu-button')).toBeTruthy();
            await screen.pressByTestIdAsync('agent-input-action-menu-button');

            expect(screen.findByTestId('agent-input-action-menu-overlay')).toBeTruthy();
            await screen.pressByTestIdAsync('agent-input-permission-chip');
            expect(screen.findByTestId('agent-input-action-menu-overlay')).toBeNull();
            expect(screen.findByTestId('agent-input-content-popover')).toBeTruthy();
        } finally {
            mockAgentInputActionBarLayout = 'wrap';
        }
    });

    it('reopens settings through the shared content popover transport after closing the permission chip popover', async () => {
        mockAgentInputActionBarLayout = 'wrap';

        try {
            const screen = await renderScreen(React.createElement(AgentInput, {
                        value: 'hello',
                        placeholder: 'placeholder',
                        onChangeText: () => {},
                        onSend: () => {},
                        autocompleteKinds: [],
                        autocompleteSuggestions: async () => [],
                        agentType: 'codex',
                        permissionMode: 'default',
                        onPermissionModeChange: () => {},
                        modelMode: 'default',
                        onModelModeChange: () => {},
                    } as any));
            await screen.pressByTestIdAsync('agent-input-permission-chip');
            expect(screen.findByTestId('agent-input-content-popover')).toBeTruthy();

            expect(screen.findByTestId('agent-input-action-menu-button')).toBeTruthy();
            await screen.pressByTestIdAsync('agent-input-action-menu-button');

            expect(screen.findByTestId('agent-input-content-popover')).toBeTruthy();
            expect(screen.findByTestId('agent-input-action-menu-overlay')).toBeTruthy();
        } finally {
            mockAgentInputActionBarLayout = 'wrap';
        }
    });

    it('opens the agent chip with the shared chip popover when engine picker props are provided', async () => {
        const onAgentPickerSelect = vi.fn();
        modalShowMock.mockReset();

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'claude',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    agentPickerTitle: 'Select engine',
                    agentPickerOptions: [
                        { id: 'agent:claude', label: 'Claude' },
                        { id: 'agent:codex', label: 'Codex' },
                    ],
                    agentPickerSelectedOptionId: 'agent:claude',
                    onAgentPickerSelect,
                    onAgentClick: () => {
                        throw new Error('fallback agent click should not run when picker props exist');
                    },
                } as any));

        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(modalShowMock).not.toHaveBeenCalled();
        expect(screen.findByTestId('agent-input-chip-picker-popover')).toBeTruthy();
        await screen.pressByTestIdAsync('agent-input-chip-picker.option:agent:codex');

        expect(onAgentPickerSelect).toHaveBeenCalledWith('agent:codex');
    });

    it('extends its own Agent row with the Agents a caller contributes', async () => {
        const composedFrom: Array<ReadonlyArray<{ id: string }>> = [];

        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'claude',
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'default',
            onModelModeChange: () => {},
            agentPickerTitle: 'Select engine',
            composeAgentPickerOptions: (currentAgentOptions: ReadonlyArray<{ id: string }>) => {
                composedFrom.push(currentAgentOptions);
                return [...currentAgentOptions, { id: 'backend:codex', label: 'Codex', detailTitle: 'Continue with Codex' }];
            },
        } as any));

        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(screen.findByTestId('agent-input-chip-picker-popover')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.option:engine:claude')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.option:backend:codex')).toBeTruthy();
        // The composer hands over the row it owns, so the caller never rebuilds the
        // running Agent's model and configuration detail for itself.
        expect(composedFrom.at(-1)?.map((option) => option.id)).toEqual(['engine:claude']);
    });

    it('keeps the Agent picker as it was when a caller contributes no other Agent', async () => {

        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'claude',
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'default',
            onModelModeChange: () => {},
            agentPickerTitle: 'Select engine',
            composeAgentPickerOptions: (currentAgentOptions: ReadonlyArray<unknown>) => currentAgentOptions,
        } as any));

        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(screen.findByTestId('agent-input-chip-picker-popover')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.option:engine:claude')).toBeTruthy();
    });

    it('opens on the running Agent, not on a row a caller leads the rail with', async () => {
        const { buildRolesRailPickerOption } = await import('@/components/roles/rail/buildRolesRailPickerOption');
        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'claude',
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'default',
            onModelModeChange: () => {},
            agentPickerTitle: 'Select engine',
            // A running session has nothing armed, so it names no selected row of its own.
            composeAgentPickerOptions: (currentAgentOptions: ReadonlyArray<{ id: string }>) => [
                buildRolesRailPickerOption({ value: null, onChange: () => {}, roles: [] }),
                ...currentAgentOptions,
            ],
        } as any));

        await screen.pressByTestIdAsync('agent-input-agent-chip');

        // The chip names the running model, so the popover opens on that Agent's model cards.
        expect(screen.findByTestId('agent-input-chip-picker.option:engine:claude')?.props.accessibilityState)
            .toEqual(expect.objectContaining({ selected: true }));
        expect(screen.findByTestId('agent-input-chip-picker.option:roles')?.props.accessibilityState)
            .toEqual(expect.objectContaining({ selected: false }));
    });

    it('changes the live Role independently of its unavailable default Agent', async () => {
        const { buildRolesRailPickerOption } = await import('@/components/roles/rail/buildRolesRailPickerOption');
        const onChange = vi.fn();
        const onAgentChange = vi.fn();
        const roles = [
            { roleId: 'orchestrator', name: 'Orchestrator', purpose: 'Lead one piece of work.' },
            { roleId: 'builder', name: 'Builder', purpose: 'Implement the brief.', engineLabel: 'Codex', unavailable: 'engine' as const },
        ];
        const renderWithRole = (value: string | null) => renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'claude',
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'default',
            onModelModeChange: () => {},
            agentPickerTitle: 'Select engine',
            onAgentPickerSelect: onAgentChange,
            composeAgentPickerOptions: (currentAgentOptions: ReadonlyArray<{ id: string }>) => [
                buildRolesRailPickerOption({
                    value,
                    onChange,
                    roles,
                    sessionId: 'active-session',
                    // The session caller's consequence: a role on another Agent starts a new session.
                    describeConsequence: (item) => (item.roleId === 'builder' ? 'roles.rail.startsNewSession' : null),
                }),
                ...currentAgentOptions,
            ],
        } as any));
        const findRolesOverlay = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAll((node: any) => (
            String(node.type) === 'OptionPickerOverlay' && node.props.title === 'roles.rail.title'
        ))[0];

        const screen = await renderWithRole('orchestrator');
        await screen.pressByTestIdAsync('agent-input-agent-chip');
        expect(screen.findByTestId('agent-input-chip-picker.option:engine:claude')).toBeTruthy();
        await screen.pressByTestIdAsync('agent-input-chip-picker.option:roles');

        const overlay = findRolesOverlay(screen);
        expect(overlay.props.selectedValue).toBe('orchestrator');
        // The text mock returns keys; RolesRailDetail.test owns the "Uses {role} · {model}" wording.
        expect(overlay.props.summary).toBe('roles.rail.uses');
        const builder = overlay.props.options.find((option: { value: string }) => option.value === 'builder');
        expect(builder.description).toContain('roles.rail.startsNewSession');

        await screen.pressByTestIdAsync('roles-rail-option:builder');
        expect(onChange).toHaveBeenCalledWith('builder');
        expect(onAgentChange).not.toHaveBeenCalled();

        // Controlled: only the caller's next value moves the check.
        const next = await renderWithRole('builder');
        await next.pressByTestIdAsync('agent-input-agent-chip');
        await next.pressByTestIdAsync('agent-input-chip-picker.option:roles');
        expect(findRolesOverlay(next).props.selectedValue).toBe('builder');
        expect(findRolesOverlay(next).props.summary).toBe('roles.rail.uses');

        // No role: the rail row carries no "in use" mark and nothing is checked.
        const none = await renderWithRole(null);
        await none.pressByTestIdAsync('agent-input-agent-chip');
        await none.pressByTestIdAsync('agent-input-chip-picker.option:roles');
        expect(findRolesOverlay(none).props.selectedValue).toBe('');
        expect(none.findAllByTestId('agent-input-chip-picker.option:roles')
            .every((node: any) => node.props.accessibilityLabel !== 'roles.rail.activeAccessibilityLabel')).toBe(true);
    });

    it('renders a single refresh control in the model section that refreshes the engine popover probes', async () => {
        const onRefresh = vi.fn();

        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'claude',
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'default',
            onModelModeChange: () => {},
            modelOptionsOverride: [
                { value: 'default', label: 'Use CLI settings', description: '' },
                { value: 'claude-3.7', label: 'Claude 3.7', description: 'Latest' },
            ],
            modelOptionsOverrideProbe: {
                phase: 'loading',
                onRefresh,
            },
        } as any));

        await screen.pressByTestIdAsync('agent-input-agent-chip');
        expect(screen.findByTestId('agent-input-agent-picker-refresh')).toBeNull();
        expect(screen.findByTestId('model-picker-overlay-refresh')).toBeTruthy();
    });

    it('disables the model refresh control while the probe is busy', async () => {
        const onRefresh = vi.fn();

        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'claude',
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'default',
            onModelModeChange: () => {},
            modelOptionsOverride: [
                { value: 'default', label: 'Use CLI settings', description: '' },
                { value: 'claude-3.7', label: 'Claude 3.7', description: 'Latest' },
            ],
            modelOptionsOverrideProbe: {
                phase: 'refreshing',
                onRefresh,
            },
        } as any));

        await screen.pressByTestIdAsync('agent-input-agent-chip');
        expect(screen.findByTestId('agent-input-agent-picker-refresh')).toBeNull();
        const refresh = screen.findByTestId('model-picker-overlay-refresh');
        expect(refresh).toBeTruthy();
        expect(refresh?.props?.onPress).toBeUndefined();
    });

    it('invokes the model refresh control when idle', async () => {
        const onRefresh = vi.fn();

        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'claude',
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'default',
            onModelModeChange: () => {},
            modelOptionsOverride: [
                { value: 'default', label: 'Use CLI settings', description: '' },
                { value: 'claude-3.7', label: 'Claude 3.7', description: 'Latest' },
            ],
            modelOptionsOverrideProbe: {
                phase: 'idle',
                onRefresh,
            },
        } as any));

        await screen.pressByTestIdAsync('agent-input-agent-chip');
        expect(screen.findByTestId('agent-input-agent-picker-refresh')).toBeNull();
        await screen.pressByTestIdAsync('model-picker-overlay-refresh');
        expect(onRefresh).toHaveBeenCalledTimes(1);
    });

    it('closes the permission popover before showing the shared engine picker in wrap layout', async () => {

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'claude',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    agentPickerTitle: 'Select engine',
                    agentPickerOptions: [
                        { id: 'agent:claude', label: 'Claude' },
                        { id: 'agent:codex', label: 'Codex' },
                    ],
                    agentPickerSelectedOptionId: 'agent:claude',
                    onAgentPickerSelect: () => {},
                } as any));

        await screen.pressByTestIdAsync('agent-input-permission-chip');
        expect(screen.findByTestId('agent-input-content-popover')).toBeTruthy();

        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(screen.findByTestId('agent-input-content-popover')).toBeNull();
        expect(screen.findByTestId('agent-input-chip-picker-popover')).toBeTruthy();
    });

    it('prefers the shared live engine picker over the legacy agent click callback when live model access exists', async () => {
        const onAgentClick = vi.fn();
        lastOptionPickerOverlayProps = null;

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    onAgentClick,
                    metadata: {
                        ...codexSessionMetadata,
                        sessionModelsV1: {
                            v: 1,
                            updatedAt: 1,
                            agentId: 'codex',
                            availableModels: [
                                { id: 'session-model', name: 'Session Model' },
                            ],
                        },
                    },
                } as any));

        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(onAgentClick).not.toHaveBeenCalled();
        expect(screen.findByTestId('agent-input-chip-picker-popover')).toBeTruthy();
        expect((lastOptionPickerOverlayProps?.options ?? []).map((o: any) => o.value)).toEqual(['default', 'session-model']);
    });

    it('opens the agent chip with a live engine detail picker when model selection is available', async () => {
        const onModelModeChange = vi.fn();
        lastOptionPickerOverlayProps = null;
        lastPopoverProps = null;

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange,
                    metadata: {
                        ...codexSessionMetadata,
                        sessionModelsV1: {
                            v: 1,
                            updatedAt: 1,
                            agentId: 'codex',
                            availableModels: [
                                { id: 'session-model', name: 'Session Model' },
                            ],
                        },
                    },
                } as any));

        const agentChip = screen.findByTestId('agent-input-agent-chip');
        expect(agentChip).toBeTruthy();
        if (!agentChip) {
            throw new Error('Expected agent chip');
        }

        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(screen.findByTestId('agent-input-chip-picker-popover')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.option:engine:codex')).toBeTruthy();
        expect(lastPopoverProps?.anchorRef).toBe(agentChip.props.ref);
        // With a detail pane the engine picker may span the composer column; without one, 570 (below).
        const { layout } = await import('@/components/ui/layout/layout');
        expect(lastPopoverProps?.maxWidthCap).toBe(layout.maxWidth);
        expect((lastOptionPickerOverlayProps?.options ?? []).map((o: any) => o.value)).toEqual(['default', 'session-model']);

        await act(async () => {
            lastOptionPickerOverlayProps.onSelect('session-model');
        });

        expect(onModelModeChange).toHaveBeenCalledWith('session-model');
    });

    it('marks the last-used applied model without moving selection away from the requested model', async () => {
        lastOptionPickerOverlayProps = null;

        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'codex',
            metadata: {
                ...codexSessionMetadata,
                sessionModelsV1: {
                    v: 1,
                    agentId: 'codex',
                    updatedAt: 10,
                    activeSelectionV1: { v: 1, source: 'runtime_readback',
                        selection: { agentTargetKey: codexAgentTargetKey, providerConnectionId: null, modelId: 'session-model' },
                        runner: { pid: 42, processStartTimeMs: 10 } },
                    currentModelId: 'session-model',
                    availableModels: [{ id: 'session-model', name: 'Session Model' }],
                },
                sessionAppliedModelV1: {
                    v: 1,
                    provider: 'codex',
                    updatedAt: 11,
                    modelId: 'session-model',
                    selection: {
                        agentTargetKey: codexAgentTargetKey,
                        providerConnectionId: null,
                        modelId: 'session-model',
                    },
                },
            },
            sessionActive: false,
            currentRunnerProcessIdentity: { pid: 42, processStartTimeMs: 10 },
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'default',
            onModelModeChange: () => {},
        } as any));

        act(() => {
            screen.pressByTestId('agent-input-agent-chip');
        });

        expect(lastOptionPickerOverlayProps?.selectedValue).toBe('default');
        const currentOption = lastOptionPickerOverlayProps?.options?.find(
            (option: any) => option.value === 'session-model',
        );
        expect(currentOption?.trailingStatusIcon).toBeTruthy();
        expect(currentOption?.icon).toBeUndefined();
        expect(currentOption?.accessibilityLabel).toContain('agentInput.model.lastUsed');
        expect(lastOptionPickerOverlayProps?.summary).toContain('agentInput.model.lastUsed');
        // One freshness line: when the change applies sits beside what last ran, never again as a note.
        expect(lastOptionPickerOverlayProps?.summary).toContain('agentInput.model.selectedForResume');
        expect(lastOptionPickerOverlayProps?.notes ?? []).not.toContain('agentInput.model.selectedForResume');
    });

    it('keeps the check/background on selected while the running icon stays on applied', async () => {
        lastOptionPickerOverlayProps = null;

        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'codex',
            metadata: {
                ...codexSessionMetadata,
                sessionModelsV1: {
                    v: 1,
                    agentId: 'codex',
                    updatedAt: 12,
                    activeSelectionV1: { v: 1, source: 'runtime_readback',
                        selection: { agentTargetKey: codexAgentTargetKey, providerConnectionId: null, modelId: 'applied-model' },
                        runner: { pid: 42, processStartTimeMs: 10 } },
                    currentModelId: 'applied-model',
                    availableModels: [
                        { id: 'applied-model', name: 'Applied Model' },
                        { id: 'selected-model', name: 'Selected Model' },
                    ],
                },
                sessionAppliedModelV1: {
                    v: 1,
                    provider: 'codex',
                    updatedAt: 11,
                    modelId: 'applied-model',
                    selection: {
                        agentTargetKey: codexAgentTargetKey,
                        providerConnectionId: null,
                        modelId: 'applied-model',
                    },
                },
            },
            sessionActive: true,
            currentRunnerProcessIdentity: { pid: 42, processStartTimeMs: 10 },
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'selected-model',
            onModelModeChange: () => {},
        } as any));

        act(() => {
            screen.pressByTestId('agent-input-agent-chip');
        });

        expect(lastOptionPickerOverlayProps?.selectedValue).toBe('selected-model');
        const appliedOption = lastOptionPickerOverlayProps?.options?.find(
            (option: any) => option.value === 'applied-model',
        );
        expect(appliedOption?.trailingStatusIcon?.props?.status).toBe('running');
        expect(appliedOption?.accessibilityLabel).toContain('agentInput.model.running');
    });

    it('renders the selected model label and provider logo in the engine chip', async () => {

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'session-model',
                    onModelModeChange: () => {},
                    metadata: {
                        ...codexSessionMetadata,
                        sessionModelsV1: {
                            v: 1,
                            updatedAt: 1,
                            agentId: 'codex',
                            availableModels: [
                                { id: 'session-model', name: 'Session Model' },
                            ],
                        },
                    },
                } as any));

        const agentChip = screen.findByTestId('agent-input-agent-chip');
        expect(agentChip).toBeTruthy();
        if (!agentChip) {
            throw new Error('Expected agent chip');
        }

        expect(agentChip.props.accessibilityRole).toBe('button');
        expect(agentChip.props.accessibilityLabel).toBe('Session Model');
        expect(findTestInstanceByTypeContainingText(agentChip, 'Text', 'Session Model')).toBeTruthy();
        expect(findTestInstanceByTypeContainingText(agentChip, 'Text', 'agents.codex')).toBeUndefined();

        // A brand mark inks at the chip glyphs' visual size inside their slot, not across the whole slot.
        const logo = screen.findByTestId('agent-input-agent-chip-logo');
        expect(logo?.type).toBe('SvgXml');
        expect(logo?.props.width).toBe(resolveBrandMarkGlyphSlotPx(AGENT_INPUT_CHIP_ICON_SIZE_PX));
        expect(logo?.props.width).toBeLessThan(AGENT_INPUT_CHIP_ICON_SIZE_PX);
        expect(logo?.props.height).toBe(logo?.props.width);
    });

    it('applies provider picker icon scale to the engine chip logo', async () => {

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'pi',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'pi-model',
                    onModelModeChange: () => {},
                    modelOptionsOverride: [
                        { value: 'pi-model', label: 'Pi Model', description: '' },
                    ],
                } as any));

        expect(findTestInstanceByTypeContainingText(screen.findByTestId('agent-input-agent-chip')!, 'Text', 'Pi Model')).toBeTruthy();

        const logo = screen.findByTestId('agent-input-agent-chip-logo');
        expect(logo?.type).toBe('SvgXml');
        expect(logo?.props.width).toBe(resolveBrandMarkGlyphSlotPx(AGENT_INPUT_CHIP_ICON_SIZE_PX, 0.9));
        expect(logo?.props.width).toBeLessThan(resolveBrandMarkGlyphSlotPx(AGENT_INPUT_CHIP_ICON_SIZE_PX));
        expect(logo?.props.height).toBe(logo?.props.width);
    });

    it('reuses non-Pi picker-row scaling for the engine chip logo', async () => {

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'opencode',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'open-model',
                    onModelModeChange: () => {},
                    modelOptionsOverride: [
                        { value: 'open-model', label: 'Open Model', description: '' },
                    ],
                } as any));

        expect(findTestInstanceByTypeContainingText(screen.findByTestId('agent-input-agent-chip')!, 'Text', 'Open Model')).toBeTruthy();

        const logo = screen.findByTestId('agent-input-agent-chip-logo');
        expect(logo?.type).toBe('SvgXml');
        expect(logo?.props.width).toBe(resolveBrandMarkGlyphSlotPx(AGENT_INPUT_CHIP_ICON_SIZE_PX, 0.9));
        expect(logo?.props.width).toBeLessThan(resolveBrandMarkGlyphSlotPx(AGENT_INPUT_CHIP_ICON_SIZE_PX));
        expect(logo?.props.height).toBe(logo?.props.width);
    });

    it('renders an external engine chip through the exact machine-qualified catalog identity', async () => {
        const entry = {
            agentId: 'acme.review',
            qualifiedId: 'acme.plugin/review',
            identity: { pluginId: 'acme.plugin', localId: 'review' },
            isBuiltIn: false,
        };
        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'acme.review',
            agentLabel: 'Acme Review',
            agentCatalogIdentity: {
                entry,
                machineId: 'machine-a',
                serverId: 'server-a',
                current: true,
            },
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'review-model',
            onModelModeChange: () => {},
            modelOptionsOverride: [
                { value: 'review-model', label: 'Review Model', description: '' },
            ],
        } as any));

        expect(screen.findByTestId('agent-input-agent-chip-logo')?.type).toBe('AgentCatalogIdentityIcon');
        expect(screen.findByTestId('agent-input-agent-chip-logo')?.props).toMatchObject({
            entry,
            machineId: 'machine-a',
            serverId: 'server-a',
            current: true,
        });
    });

    it('caps the engine popover at 570px when no Agent has a detail to show beside it', async () => {
        lastOptionPickerOverlayProps = null;
        lastPopoverProps = null;

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    agentPickerOptions: [
                        {
                            id: 'agent:codex',
                            label: 'Codex',
                        },
                        {
                            id: 'agent:claude',
                            label: 'Claude',
                        },
                    ],
                    agentPickerSelectedOptionId: 'agent:codex',
                    onAgentPickerSelect: () => {},
                } as any));

        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(screen.findByTestId('agent-input-chip-picker-popover')).toBeTruthy();
        expect(lastPopoverProps?.maxWidthCap).toBe(570);
    });

    it('opens the shared engine picker from an engine placed in overflow', async () => {
        storage.getState().applyLocalSettings({ navigationSurfacePlacementsV1: { composer: { orderedIds: [], placements: { engine: 'overflow' } } } });
        lastOptionPickerOverlayProps = null;
        lastPopoverProps = null;

        try {
            const screen = await renderScreen(React.createElement(AgentInput, {
                        value: 'hello',
                        placeholder: 'placeholder',
                        onChangeText: () => {},
                        onSend: () => {},
                        autocompleteKinds: [],
                        autocompleteSuggestions: async () => [],
                        agentType: 'codex',
                        permissionMode: 'default',
                        onPermissionModeChange: () => {},
                        modelMode: 'session-model',
                        onModelModeChange: () => {},
                        metadata: {
                            ...codexSessionMetadata,
                            sessionModelsV1: {
                                v: 1,
                                updatedAt: 1,
                                agentId: 'codex',
                                availableModels: [
                                    { id: 'session-model', name: 'Session Model' },
                                ],
                            },
                        },
                    } as any));
            expect(screen.findByTestId('agent-input-action-menu-button')).toBeTruthy();
            await screen.pressByTestIdAsync('agent-input-action-menu-button');

            expect(screen.findByTestId('agent-input-action-menu-overlay')).toBeTruthy();
            expect(lastOptionPickerOverlayProps).toBeNull();
            const engineAction = (lastActionMenuPopoverContentProps?.actionMenuActions ?? [])
                .find((action: { id?: string }) => action.id === 'agent');
            expect(engineAction).toBeDefined();

            await screen.pressByTestIdAsync('agent-input-action-menu-action:agent');

            // The engine picker opens beside its + menu row as a submenu; the menu stays open.
            expect(screen.findByTestId('agent-input-action-menu-overlay')).toBeTruthy();
            expect(screen.findByTestId('agent-input-chip-picker-popover')).toBeTruthy();
            expect(lastPopoverProps?.anchorRef).not.toBe(screen.findByTestId('agent-input-action-menu-button')!.props.ref);
            expect(lastPopoverProps?.placement).toBe('auto-horizontal');
            expect((lastOptionPickerOverlayProps?.options ?? []).map((o: any) => o.value)).toEqual(['default', 'session-model']);
        } finally {
            mockAgentInputActionBarLayout = 'wrap';
        }
    });

    it('opens the shared session mode choice from a mode placed in overflow', async () => {
        storage.getState().applyLocalSettings({ navigationSurfacePlacementsV1: { composer: { orderedIds: [], placements: { mode: 'overflow' } } } });
        lastPopoverProps = null;
        const onAcpSessionModeChange = vi.fn();

        try {
            const screen = await renderScreen(React.createElement(AgentInput, {
                        value: 'hello',
                        placeholder: 'placeholder',
                        onChangeText: () => {},
                        onSend: () => {},
                        autocompleteKinds: [],
                        autocompleteSuggestions: async () => [],
                        agentType: 'codex',
                        metadata: {
                            path: '/tmp', host: 'test-host', flavor: 'codex',
                            sessionModesV1: { v: 1, provider: 'codex', updatedAt: 1, currentModeId: 'build', availableModes: [
                                { id: 'build', name: 'Build', description: 'Default behavior' },
                                { id: 'plan', name: 'Plan', description: 'Think first' },
                            ] },
                        },
                        permissionMode: 'default',
                        onPermissionModeChange: () => {},
                        onAcpSessionModeChange,
                    } as any));
            expect(screen.findByTestId('agent-input-action-menu-button')).toBeTruthy();
            await screen.pressByTestIdAsync('agent-input-action-menu-button');

            expect(screen.findByTestId('agent-input-action-menu-overlay')).toBeTruthy();
            const modeAction = screen.findByTestId('agent-input-action-menu-action:mode');
            expect(modeAction).toBeTruthy();

            await pressTestInstanceAsync(modeAction, 'Build pressable');

            // The overflow row leads to the same visible choice as the chip, never a silent cycle.
            expect(onAcpSessionModeChange).not.toHaveBeenCalled();
            expect(screen.findByTestId('agent-input-selection-list-popover')).toBeTruthy();
            expect(screen.getTextContent()).toContain('Think first');
            await screen.pressByTestIdAsync('selection-list:session-mode-root:option:plan');
            expect(onAcpSessionModeChange).toHaveBeenCalledWith('plan');
        } finally {
            mockAgentInputActionBarLayout = 'wrap';
        }
    });

    it('renders preflight session mode controls for Claude even when static session modes exist', async () => {
        const onRefresh = vi.fn();
        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'claude',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    modelOptionsOverride: [
                        { value: 'default', label: 'Use CLI settings', description: '' },
                        { value: 'claude-3.7', label: 'Claude 3.7', description: 'Latest' },
                    ],
                    acpSessionModeOptionsOverride: [
                        { id: 'default', name: 'Build' },
                        { id: 'plan', name: 'Plan' },
                    ],
                    acpSessionModeSelectedIdOverride: 'plan',
                    acpSessionModeOptionsOverrideProbe: { phase: 'idle', onRefresh },
                    onAcpSessionModeChange: () => {},
                } as any));
        const modeChip = screen.findByTestId('agent-input-session-mode-chip');
        expect(modeChip).toBeTruthy();
        expect(modeChip?.props.accessibilityLabel).toContain('Plan');

        await screen.pressByTestIdAsync('agent-input-agent-chip');
        expect(screen.findByTestId('agent-input-agent-picker-refresh')).toBeNull();
        expect(screen.findByTestId('model-picker-overlay-refresh')).toBeTruthy();

    });

    it('calls refresh handler for preflight ACP mode lists when provided', async () => {
        const onRefresh = vi.fn();

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'opencode',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    modelOptionsOverride: [
                        { value: 'default', label: 'Use CLI settings', description: '' },
                        { value: 'open-code', label: 'OpenCode', description: 'Fast' },
                    ],
                    acpSessionModeOptionsOverride: [
                        { id: 'default', name: 'Default' },
                        { id: 'plan', name: 'Plan' },
                    ],
                    acpSessionModeSelectedIdOverride: null,
                    acpSessionModeOptionsOverrideProbe: { phase: 'idle', onRefresh },
                    onAcpSessionModeChange: () => {},
                } as any));
        await screen.pressByTestIdAsync('agent-input-agent-chip');

        const refresh = screen.findByTestId('model-picker-overlay-refresh');
        expect(refresh).toBeTruthy();
        await screen.pressByTestIdAsync('model-picker-overlay-refresh');

        expect(onRefresh).toHaveBeenCalledTimes(1);
    });

    it('renders preflight ACP config options in the agent picker and applies local overrides', async () => {
        const onAcpConfigOptionChange = vi.fn();

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    // No model claims Speed here, so it is the Agent's own option.
                    modelOptionsOverride: [{ value: 'default', label: 'Default', description: '' }],
                    acpConfigOptionsOverride: [
                        {
                            id: 'speed',
                            name: 'Speed',
                            type: 'select',
                            currentValue: 'standard',
                            options: [
                                { value: 'standard', name: 'Standard' },
                                { value: 'fast', name: 'Fast' },
                            ],
                        },
                    ],
                    acpConfigOptionOverridesOverride: {
                        v: 1,
                        updatedAt: 123,
                        overrides: {
                            speed: { updatedAt: 123, value: 'fast' },
                        },
                    },
                    onAcpConfigOptionChange,
                } as any));
        await screen.pressByTestIdAsync('agent-input-agent-chip');

        expect(screen.findByTestId('agent-input-config-option:speed')).toBeTruthy();
        expect(screen.getTextContent()).toContain('Speed');
        expect(screen.getTextContent()).toContain('agentInput.acp.pendingValue');

        await screen.pressByTestIdAsync('agent-input-config-option-option:["speed","fast"]');

        expect(onAcpConfigOptionChange).toHaveBeenCalledWith('speed', 'fast');
    });

    it('renders a config-options loading affordance when ACP config preflight is still loading', async () => {

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    modelOptionsOverride: [
                        { value: 'default', label: 'Use CLI settings', description: '' },
                        { value: 'gpt-5.4', label: 'GPT 5.4', description: 'Latest' },
                    ],
                    acpConfigOptionsOverrideProbe: { phase: 'loading', onRefresh: () => {} },
                    onAcpConfigOptionChange: () => {},
                } as any));
        await screen.pressByTestIdAsync('agent-input-agent-chip');

        const refresh = screen.findByTestId('model-picker-overlay-refresh');
        expect(refresh).toBeTruthy();
        expect(refresh?.props?.onPress).toBeUndefined();
    });

    it('calls refresh handler for preflight ACP config options when no options are loaded yet', async () => {
        const onRefresh = vi.fn();

        const screen = await renderScreen(React.createElement(AgentInput, {
                    value: 'hello',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    agentType: 'codex',
                    permissionMode: 'default',
                    onPermissionModeChange: () => {},
                    modelMode: 'default',
                    onModelModeChange: () => {},
                    modelOptionsOverride: [
                        { value: 'default', label: 'Use CLI settings', description: '' },
                        { value: 'gpt-5.4', label: 'GPT 5.4', description: 'Latest' },
                    ],
                    acpConfigOptionsOverrideProbe: { phase: 'idle', onRefresh },
                    onAcpConfigOptionChange: () => {},
                } as any));
        await screen.pressByTestIdAsync('agent-input-agent-chip');

        const refresh = screen.findByTestId('model-picker-overlay-refresh');
        expect(refresh).toBeTruthy();
        await pressTestInstanceAsync(refresh, 'model-picker-overlay-refresh');

        expect(onRefresh).toHaveBeenCalledTimes(1);
    });

    it('routes the descriptor-owned extended-context toggle through model selection', async () => {
        const onModelModeChange = vi.fn();

        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'claude',
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'claude-sonnet-4-6',
            onModelModeChange,
            modelOptionsOverride: [{
                value: 'claude-sonnet-4-6',
                label: 'Sonnet 4.6',
                description: 'Balanced',
                extendedContextModelId: 'claude-sonnet-4-6[1m]',
            }],
        } as any));
        await screen.pressByTestIdAsync('agent-input-agent-chip');

        const contextControl = lastOptionPickerOverlayProps?.selectedOptionControls?.find(
            (control: any) => control.option.id === 'extended_context_model',
        );
        expect(contextControl?.effectiveValue).toBe('false');
        lastOptionPickerOverlayProps?.onSelectOptionControlValue?.('extended_context_model', 'true');
        expect(onModelModeChange).toHaveBeenCalledWith('claude-sonnet-4-6[1m]');
    });

    it('keeps base controls visible for an extended-context selection and toggles back', async () => {
        const onModelModeChange = vi.fn();

        const screen = await renderScreen(React.createElement(AgentInput, {
            value: 'hello',
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            agentType: 'claude',
            permissionMode: 'default',
            onPermissionModeChange: () => {},
            modelMode: 'claude-sonnet-4-6[1m]',
            onModelModeChange,
            onAcpConfigOptionChange: () => {},
            modelOptionsOverride: [{
                value: 'claude-sonnet-4-6',
                label: 'Sonnet 4.6',
                description: 'Balanced',
                extendedContextModelId: 'claude-sonnet-4-6[1m]',
                modelOptions: [{
                    id: 'reasoning_effort',
                    name: 'Thinking',
                    type: 'select',
                    currentValue: 'high',
                    options: [{ value: 'high', name: 'High' }],
                }],
            }],
        } as any));
        await screen.pressByTestIdAsync('agent-input-agent-chip');

        const controls = lastOptionPickerOverlayProps?.selectedOptionControls ?? [];
        expect(controls.find((control: any) => control.option.id === 'extended_context_model')?.effectiveValue)
            .toBe('true');
        expect(controls.some((control: any) => control.option.id === 'reasoning_effort')).toBe(true);
        lastOptionPickerOverlayProps?.onSelectOptionControlValue?.('extended_context_model', 'false');
        expect(onModelModeChange).toHaveBeenCalledWith('claude-sonnet-4-6');
    });

});
