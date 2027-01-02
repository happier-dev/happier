import {
    readHardwareKeyboardShortcutDelivery,
    subscribeToHardwareKeyboardPresence,
} from '@/components/sessions/agentInput/subscribeToIosHardwareShiftEnter';
import { useOptionalWorkspaceNavigation } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { WorkspaceKeyboardShortcuts } from '@/components/appShell/workspace/useWorkspaceKeyboardShortcuts';
import { WorkspaceRecentPlacesBridge } from '@/components/appShell/workspace/WorkspaceRecentPlaces';
import { CommandPalettePluginActionProjectionDemand, useCommandPalettePluginActionPresentation } from './useCommandPalettePluginActionPresentation';
import { KeyboardCommandPaletteBridge } from './KeyboardCommandPaletteBridge';
import { sessionPanelKeyboardCommands } from '@/keyboard/commands';
import { WORKFLOWS_NEW_SUITE_ROUTE } from '@/components/workflows/workflowsRoutes';
import { buildBoardCommands, buildSessionCommands, setSessionCommandPalettePresented, type SessionCommandDemand } from './sessionCommands';
import type { KeyboardCommandControls } from './buildCommandPaletteCommands';
export { useCommandPalettePluginActionPresentation, type CommandPalettePluginActionPresentation } from './useCommandPalettePluginActionPresentation';
import { useOpenExecutionRunLauncherDraft } from '@/components/sessions/runs/launcher/useOpenExecutionRunLauncherDraft';
import React, { useCallback, useMemo } from 'react';
import {
    loadSettingsPagePresentation,
    readSettingsPagePresentation,
    subscribeSettingsPagePresentation,
} from '@/components/settings/catalog/loadSettingsPagePresentation';
import { useToggleThemeMode } from '@/components/settings/appearance/useApplyThemeSelection';
import { Platform } from 'react-native';
import { useCurrentRouteParamsSelector, useCurrentRouteSegments } from '@/components/appShell/workspace/currentRouteLocation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { COMMAND_SURFACE_WEB_PLACEMENT } from '@/modal/components/card/commandSurfaceCard';
import type { UniversalSearchModalProps } from '@/components/appShell/search/UniversalSearchModal';
import {
    UniversalSearchRuntimeProvider,
    resolveUniversalSearchInvocationScope,
    type UniversalSearchFileSearchMode,
    type UniversalSearchRuntime,
    type UniversalSearchOpenOptions,
    type UniversalSearchScopeSeed,
} from '@/components/appShell/search/UniversalSearchRuntimeContext';
import { storage, useSetting } from '@/sync/domains/state/storage';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useVoiceTransportAvailability } from '@/components/voice/attempt/useVoiceTransportAvailability';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { readDocumentFocusReturnTarget } from '@/keyboard/focusReturn';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import { resolvePreferredServerIdForSessionId } from '@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId';
import { settingRendersOnHost } from '@/components/settings/catalog/settingDeclarations';
import { PETS_SETTINGS } from '@/components/settings/pets/petsSettings';
import { requestCodexPetRefresh } from '@/components/settings/pets/petSettingsCommandEvents';
import {
    SEARCH_DESTINATION_ID,
    useActivateAppDestination,
    useCompactAppDestinations,
} from '@/components/appShell/destinations/compactAppDestinationCatalog';
import {
    useAppShellPluginUiProjection,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { selectSessionRunActionOwner } from '@/components/sessions/shell/sessionViewStableSession';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getChangelogEntries } from '@/changelog';
import { isChangelogHistoryEnabled } from '@/changelog/releaseNotes/featureGate';
import { useApplyLocalSettings, useApplySettings } from '@/sync/store/settingsWriters';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import type { Session } from '@/sync/domains/state/storageTypes';
import { buildCommandPaletteCommands, type FileViewCommandControls, type PetCommandControls } from './buildCommandPaletteCommands';
import { useWorkflowsAvailability } from '@/components/workflows/gating/workflowsAvailability';
import { executeCommandPaletteKeyboardCommand, isPaletteActionShortcutAvailable, registerCommandPaletteActionCatalog } from './commandPaletteActionRuntime';
import { useSavedWorkflowCommands } from '@/components/workflows/run/useSavedWorkflowCommands';
import { readBoundPluginActionKeyboardPluginIds, resolveKeyboardCommands } from '@/keyboard/commands';
import { isActionKeyboardCommand, type KeyboardActionInvocation } from '@/keyboard/runtime';
import { KeyboardShortcutProvider, buildKeyboardShortcutLabels, resolveKeyboardPlatform, type KeyboardShortcutHandlers } from '@/keyboard';
import { useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { useDesktopAppWindowCommands } from '@/desktop/window/useDesktopAppWindowCommands';
import { readCurrentUiContextActionReader } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { projectParameterFreeRoute } from '@/track/parameterFreeRouteProjection';
import { useOpenNewSession } from '@/components/sessions/new/navigation/newSessionEntry';
import { UNIVERSAL_SEARCH_ROUTE } from '@/components/appShell/search/universalSearchRoutePresentation';
import { parseSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { TERMINAL_JUMP_ROUTE_PARAM } from '@/components/sessions/terminal/jump/terminalJumpTarget';
import { NextPendingNavigationHost } from '@/components/sessions/pendingNavigation/NextPendingNavigationHost';
import { t } from '@/text';
import { usePaneArrangement, usePaneArrangementAvailable } from '@/components/appShell/panes/arrangement/usePaneArrangement';
import { readActiveFileViewActionOwner, readShellColumnActionOwner } from '@/sync/ops/actions/scopeActionFamily';
import { TRANSCRIPT_MESSAGE_CURSOR_ACTION_COMMANDS, readTranscriptMessageCursorActions } from '@/components/sessions/transcript/messageCursor/transcriptMessageCursorStore';
import { focusPaneRegion } from '@/components/appShell/panes/paneRegionFocus';
import { useAskHappierStarter } from '@/components/sessions/bots/useAskHappierOffer';
import { useWorkspaceFileOpener } from '@/components/workspaces/files/useWorkspaceFileOpener';
import { readSessionComposerActionChipOffer, readSessionComposerModelFavorites, requestRegisteredSessionComposerActionChip, subscribeSessionComposerModelFavorites } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { SESSION_MODEL_PICKER_CHIP_KEY } from '@/components/sessions/presentation/useSessionModelPickerEntry';
import { readFocusedSessionActionTargetSource } from '@/components/sessions/actions/focusedSessionActionTargets';
import { findWorkspaceRefByScope } from '@/sync/domains/workspaces/workspaceRefs';
import { readProjectWorkspaceRefs } from '@/sync/store/domains/projectAccountRows';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

/** The folder on a computer that the page in front works in; a managed workspace has none. */
function readPresentedCheckout(sessionId: string | null, requestedScope?: UniversalSearchScopeSeed): Readonly<{ serverId: string; machineId: string; rootPath: string }> | null {
    const projectScope = !requestedScope ? readShellColumnActionOwner('main')?.searchScope : null;
    const machine = sessionId ? readMachineControlTargetForSession(sessionId) : null;
    const session = sessionId ? storage.getState().sessions[sessionId] : null;
    const scope = requestedScope ?? projectScope ?? (machine && session?.serverId ? {
        serverId: session.serverId, machineId: machine.machineId, rootPath: machine.basePath,
    } : null);
    if (!scope?.serverId || !scope.machineId || !scope.rootPath || ('workspace' in scope && scope.workspace)) return null;
    if ('accountId' in scope && scope.accountId && scope.accountId !== storage.getState().profileScope?.accountId) return null;
    return { serverId: scope.serverId, machineId: scope.machineId, rootPath: scope.rootPath };
}

function readScriptCheckout(sessionId: string | null, requestedScope?: UniversalSearchScopeSeed): WorkspaceAddressV1 | null {
    const checkout = readPresentedCheckout(sessionId, requestedScope);
    const ref = checkout && findWorkspaceRefByScope(readProjectWorkspaceRefs(storage.getState()), checkout);
    if (!ref) return null;
    const address = workspaceAddressFromRefV2(ref);
    return address.kind === 'managed' ? null : address;
}

/** Where a start without a Session begins: the Project in front, while it lives on the Home the start goes to. */
function readProjectStartPlace(requestedScope?: UniversalSearchScopeSeed): Readonly<{ machineId: string; cwd: string }> | undefined {
    const checkout = readPresentedCheckout(null, requestedScope);
    return checkout && resolveServerProfileScopeIdForIdentifier(checkout.serverId)
        === resolveServerProfileScopeIdForIdentifier(storage.getState().profileScope?.serverId ?? null)
        ? { machineId: checkout.machineId, cwd: checkout.rootPath } : undefined;
}

async function openScripts(workspace: WorkspaceAddressV1, runLastScript = false) {
    const { openProjectScriptPicker } = await import('@/components/projects/projectSetup/ProjectScriptPicker');
    openProjectScriptPicker(workspace, runLastScript);
}

export function readActiveSessionIdFromRoute(
    segments: readonly string[],
    routeId: string | readonly string[] | undefined,
): string | null {
    const route = projectParameterFreeRoute(segments);
    if (route.segments[0] !== 'session' || route.segments[1] !== ':id') return null;
    const sessionId = normalizeSessionId(routeId);
    if (!sessionId || projectParameterFreeRoute([sessionId]).segments[0] === ':id') return null;
    return sessionId;
}

export function CommandPaletteProvider({ children }: { children: React.ReactNode }) {
    return <CommandPaletteRuntime>{children}</CommandPaletteRuntime>;
}

/** The route facts the palette's context reads; a pane's own params (`right=`, `q=`) do not render it. */
const selectPaletteRouteParams = (params: Readonly<Record<string, string | string[] | undefined>>) => ({
    id: params.id, sessionId: params.sessionId, serverId: params.serverId,
});

function CommandPaletteRuntime({ children }: { children: React.ReactNode }) {
    const inputPending = useOptionalWorkspaceNavigation(state => state?.inputPending === true);
    const keyboardDeliveryAvailable = React.useSyncExternalStore(
        subscribeToHardwareKeyboardPresence,
        readHardwareKeyboardShortcutDelivery,
        readHardwareKeyboardShortcutDelivery,
    );
    const router = useRouter();
    const { open: openWorkspaceFile } = useWorkspaceFileOpener();
    const { toggle: togglePaneArrangement } = usePaneArrangement();
    // Registered only where the focused page follows an arrangement, so a phone is never offered the switch.
    const paneArrangementAvailable = usePaneArrangementAvailable();
    const currentUiContextReader = useOptionalCurrentUiContextReader();
    const openNewSession = useOpenNewSession();
    // Sessions are read when commands are built (`buildCommands`) and followed only while the palette
    // is open (below). This provider is always mounted around the whole app shell: subscribing it to
    // every session update re-created its runtime context on each one and re-rendered every consumer.
    const keyboardSingleKeyShortcutsEnabled = useSetting('keyboardSingleKeyShortcutsEnabled');
    const keyboardShortcutDisabledCommandIdsV1 = useSetting('keyboardShortcutDisabledCommandIdsV1');
    const keyboardShortcutOverridesV1 = useSetting('keyboardShortcutOverridesV1');
    const navigateToSession = useNavigateToSession();
    const segments = useCurrentRouteSegments();
    const routeParams = useCurrentRouteParamsSelector(selectPaletteRouteParams);
    const activeSessionId = useMemo(
        () => readActiveSessionIdFromRoute(segments, routeParams.id),
        [routeParams.id, segments],
    );
    const universalSearchRouteActive = useMemo(
        () => projectParameterFreeRoute(segments).segments[0] === 'search',
        [segments],
    );
    const commandContextSessionId = universalSearchRouteActive
        ? normalizeSessionId(routeParams.sessionId) || null
        : activeSessionId;
    const commandContextServerId = normalizeSessionId(routeParams.serverId);
    const universalSearchRouteOpenRequestedRef = React.useRef(universalSearchRouteActive);
    const routeSymbolsRef = React.useRef<UniversalSearchOpenOptions['symbols']>(undefined);
    React.useEffect(() => {
        if (!universalSearchRouteActive) {
            universalSearchRouteOpenRequestedRef.current = false;
            routeSymbolsRef.current = undefined;
        }
    }, [universalSearchRouteActive]);
    const [paletteOpen, setPaletteOpen] = React.useState(false);
    const [savedWorkflowsDemanded, setSavedWorkflowsDemanded] = React.useState(false);
    React.useEffect(() => {
        if (!paletteOpen && !universalSearchRouteActive) {
            setSavedWorkflowsDemanded(false);
        }
    }, [paletteOpen, universalSearchRouteActive]);
    const demandSavedWorkflows = useEventCallback(() => {
        setSavedWorkflowsDemanded(true);
    });
    const keyboardCommandsRef = React.useRef<KeyboardCommandControls | null>(null);
    // A bound plugin Action shortcut runs through the closed palette's catalog, so it keeps the presentation demanded.
    const boundPluginIds = useMemo(() => readBoundPluginActionKeyboardPluginIds(keyboardShortcutOverridesV1 ?? {}),
        [keyboardShortcutOverridesV1]);
    const pluginActionShortcutBound = boundPluginIds.length > 0;
    const pluginActionPresentation = useCommandPalettePluginActionPresentation(commandContextSessionId,
        paletteOpen || universalSearchRouteActive, paletteOpen || universalSearchRouteActive || pluginActionShortcutBound);
    const executionRunsEnabled = useFeatureEnabled('execution.runs');
    const { enabled: voiceEnabled, showControls: showVoiceControls } = useVoiceTransportAvailability();
    const voiceEndOnly = showVoiceControls && !voiceEnabled;
    const petsCompanionEnabled = useFeatureEnabled('pets.companion');
    const { available: workflowsEnabled } = useWorkflowsAvailability();
    const configuredWorkflowIds = React.useMemo(() => Object.keys(keyboardShortcutOverridesV1 ?? {}).filter(id => id.startsWith('workflow:')),
        [keyboardShortcutOverridesV1]);
    const savedWorkflows = useSavedWorkflowCommands(
        workflowsEnabled && (paletteOpen || universalSearchRouteActive),
        configuredWorkflowIds,
        { demanded: savedWorkflowsDemanded },
    );
    const savedWorkflowCommandListeners = React.useRef(new Set<() => void>());
    const subscribeSavedWorkflowCommands = React.useCallback((listener: () => void) => {
        savedWorkflowCommandListeners.current.add(listener);
        return () => { savedWorkflowCommandListeners.current.delete(listener); };
    }, []);
    React.useEffect(() => {
        for (const listener of savedWorkflowCommandListeners.current) listener();
    }, [savedWorkflows.commands]);
    const { start: startAskHappier } = useAskHappierStarter();
    const openNewWorkflow = useCallback(() => { router.push('/workflows/new' as never); }, [router]);
    const openNewSuite = useCallback(() => { router.push(WORKFLOWS_NEW_SUITE_ROUTE as never); }, [router]);
    const compactAppDestinations = useCompactAppDestinations();
    // Search is this palette's own runtime, so it is not listed as a command inside it.
    const paletteDestinations = useMemo(
        () => compactAppDestinations.filter((destination) => destination.id !== SEARCH_DESTINATION_ID),
        [compactAppDestinations],
    );
    const activateCompactAppDestination = useActivateAppDestination();
    const destinationKeyboardHandlers = useMemo<KeyboardShortcutHandlers>(() => Object.fromEntries(
        compactAppDestinations.flatMap(destination => destination.availability === 'available' && destination.shortcut?.startsWith('app.destination:')
            ? [[destination.shortcut, () => activateCompactAppDestination(destination)]] : []),
    ), [compactAppDestinations, activateCompactAppDestination]);
    const applySettings = useApplySettings();
    const applyLocalSettings = useApplyLocalSettings();
    const keyboardPlatform = useMemo(resolveKeyboardPlatform, []);
    const derivedKeyboardCommands = useMemo(
        () => resolveKeyboardCommands(keyboardShortcutOverridesV1 ?? {})
            .filter(({ id }) => isActionKeyboardCommand(id) || (workflowsEnabled && id.startsWith('workflow:'))),
        [keyboardShortcutOverridesV1, workflowsEnabled],
    );
    const labelHandlers = useMemo<KeyboardShortcutHandlers>(
        () => ({
            ...destinationKeyboardHandlers,
            ...Object.fromEntries(sessionPanelKeyboardCommands.map(command => [command.id, () => undefined])),
            'sessionList.source.toggle': () => undefined,
            'permission.open': () => undefined,
            'composer.attachFile': () => undefined,
            'mode.cycle': () => undefined,
            'permission.cycle': () => undefined,
            ...Object.fromEntries(derivedKeyboardCommands.map(command => [command.id, () => undefined])),
            'shell.column.toggle': () => undefined,
            'panes.main.toggle': () => undefined,
            'panes.side.toggle': () => undefined,
            'panes.arrangement.toggle': () => undefined,
            'panes.region.next': () => undefined,
            'panes.region.previous': () => undefined,
            'session.new': () => undefined,
            'shortcutsHelp.open': () => undefined,
            ...(workflowsEnabled ? { 'workflow.new': () => undefined } : {}),
            'settings.open': () => undefined,
            'search.textInFiles': () => undefined,
            'search.replaceInFiles': () => undefined,
            'file.blame.toggle': () => undefined,
            ...Object.fromEntries(Object.values(TRANSCRIPT_MESSAGE_CURSOR_ACTION_COMMANDS).map(id => [id, () => undefined])),
            'search.files': () => undefined,
            'search.symbols': () => undefined,
            'commandPalette.open': () => undefined,
        }),
        [workflowsEnabled, derivedKeyboardCommands, destinationKeyboardHandlers],
    );
    const shortcutLabels = useMemo(
        () => buildKeyboardShortcutLabels(keyboardPlatform, Platform.OS === 'web' ? 'web' : 'native', {
            disabledCommandIds: keyboardShortcutDisabledCommandIdsV1 ?? [],
            overrides: keyboardShortcutOverridesV1 ?? {},
            singleKeyShortcutsEnabled: keyboardSingleKeyShortcutsEnabled === true,
            handlers: labelHandlers,
            context: {
                isEditableTarget: false,
                isComposing: false,
            },
        }),
        [
            keyboardPlatform,
            keyboardShortcutDisabledCommandIdsV1,
            keyboardShortcutOverridesV1,
            keyboardSingleKeyShortcutsEnabled,
            labelHandlers,
        ],
    );
    const actionExecutor = useMemo(() => ({
        execute: createFrontDoorActionExecute(undefined, {
            resolveServerIdForSessionId: (sessionId) => resolvePreferredServerIdForSessionId(sessionId) ?? null,
            openSession: navigateToSession,
        }),
    }), [navigateToSession]);
    const loadThemeCommands = useCallback(async () => {
        const [{ buildThemeCommands }, { getSyncSingleton }, { readThemeProfileReferenceSelection },
            { readSystemTheme, resolveThemeRuntimeVisualTheme }] = await Promise.all([
            import('./themeCommands'), import('@/sync/runtime/getSyncSingleton'),
            import('@/theme/profiles/themeProfilePersistence'), import('@/theme/profiles/themeProfileRuntime'),
        ]);
        const state = storage.getState();
        return getSyncSingleton().withThemeProfileLibrary(async library => buildThemeCommands({
            entries: await library.list(), undoHandle: library.lastUndo(),
            customCssEnabled: state.settings.customThemeCss.enabled,
            mode: resolveThemeRuntimeVisualTheme(state.localSettings.themePreference, readSystemTheme()),
            selection: readThemeProfileReferenceSelection(state.localSettings.themeProfileSelection),
            execute: async (id: ActionId, input) => requireActionSuccess(await actionExecutor.execute(id, input, { surface: 'ui' })),
            push: path => router.push(path as never),
        }));
    }, [actionExecutor, router]);
    const openDesktopWindow = React.useCallback(async (input: import('@happier-dev/protocol/actions/actionSpecs').DesktopWindowsOpenInput) => {
        const result = await actionExecutor.execute('desktop.windows.open', input, { surface: 'ui' });
        return result.ok;
    }, [actionExecutor]);
    const desktopWindowCommands = useDesktopAppWindowCommands(openDesktopWindow);
    // One path for the palette row and a user-bound shortcut: the active File page's `file.view.set`.
    const fileViewControls = useMemo<FileViewCommandControls>(() => ({
        readActive: readActiveFileViewActionOwner,
        toggleBlame: () => {
            const owner = readActiveFileViewActionOwner();
            if (owner?.blameAvailable) void actionExecutor.execute('file.view.set', { blame: !owner.blame }, { surface: 'ui' });
        },
    }), [actionExecutor]);
    const petControls = useMemo<PetCommandControls>(() => {
        const desktop = isDesktopHost();
        const surface = desktop ? 'desktopOverlay' : Platform.OS === 'web' ? 'appShell' : 'none';
        return {
            surface,
            wake: () => {
                applySettings({ petsEnabled: true });
                applyLocalSettings(desktop
                    ? {
                        petsEnabledOverride: 'enabled',
                        desktopPetOverlayEnabledOverride: 'enabled',
                        desktopOverlayEnabled: true,
                        desktopOverlayVisibilityMode: 'always_when_enabled',
                    }
                    : { petsEnabledOverride: 'enabled' });
            },
            tuck: () => {
                applyLocalSettings(desktop
                    ? {
                        desktopPetOverlayEnabledOverride: 'disabled',
                        desktopOverlayEnabled: false,
                    }
                    : { petsEnabledOverride: 'disabled' });
            },
            resetPosition: settingRendersOnHost(PETS_SETTINGS.settings.desktopOverlayResetPosition)
                ? () => {
                    const operation = actionExecutor.execute('settings.invoke', { anchor: PETS_SETTINGS.settings.desktopOverlayResetPosition.anchor }, { surface: 'ui' }).then(() => {});
                    fireAndForget(operation, {
                        tag: 'CommandPaletteProvider.resetDesktopPetOverlayPosition',
                    });
                    return operation;
                }
                : undefined,
            refreshCodexPets: () => {
                router.push('/settings/pets' as any);
                requestCodexPetRefresh();
            },
        };
    }, [actionExecutor, applyLocalSettings, applySettings, router]);

    const openExecutionRunDraft = useOpenExecutionRunLauncherDraft();
    const fileSearchOpener = React.useRef<(mode: UniversalSearchFileSearchMode, scope?: UniversalSearchScopeSeed, symbols?: UniversalSearchOpenOptions['symbols']) => void>(() => undefined);
    const isExactSessionContext = useCallback((requestedActiveSessionId: string | null, requestedScope?: UniversalSearchScopeSeed) => {
        if (requestedActiveSessionId !== commandContextSessionId) return false;
        const ambientSession = requestedActiveSessionId
            ? storage.getState().sessions[requestedActiveSessionId]
            : null;
        const accountScope = captureActiveServerAccountScopeLifetime()?.scope;
        return !requestedScope || !requestedActiveSessionId || (
            resolveServerProfileScopeIdForIdentifier(ambientSession?.serverId ?? null)
                === resolveServerProfileScopeIdForIdentifier(requestedScope.serverId)
            && (requestedScope.accountId === null || accountScope?.accountId === requestedScope.accountId)
        );
    }, [commandContextSessionId]);
    const resolveModelPickerServerId = useCallback((sessionId: string | null, serverId: string | null | undefined) => (
        serverId ?? (sessionId === commandContextSessionId ? commandContextServerId : null)
    ), [commandContextServerId, commandContextSessionId]);
    const subscribeModelFavorites = React.useCallback((sessionId: string | null, serverId: string | null | undefined, listener: () => void) => {
        const address = normalizeSessionAddress(resolveModelPickerServerId(sessionId, serverId), sessionId);
        return address ? subscribeSessionComposerModelFavorites(address, listener) : undefined;
    }, [resolveModelPickerServerId]);
    const buildCommands = useCallback((requestedActiveSessionId: string | null = commandContextSessionId, requestedScope?: UniversalSearchScopeSeed, symbols?: UniversalSearchOpenOptions['symbols'], keyboardCommandId?: import('@/keyboard/types').KeyboardCommandId, includeRecentSessions = false) => {
        // The contributed Action presentation is captured for the rendered
        // route's exact Session. An imperative opener may target another Home
        // or Session, so never attach the ambient Session's Actions to that
        // command inventory. The Search provider catalog still supplies
        // exact-target plugin entities for the requested scope.
        const exactSessionContext = isExactSessionContext(requestedActiveSessionId, requestedScope);
        const scopedPluginActionPresentation = exactSessionContext
            ? pluginActionPresentation
            : null;
        const askHappierLifetime = captureActiveServerAccountScopeLifetime();
        const modelPickerServerId = resolveModelPickerServerId(requestedActiveSessionId, requestedScope?.serverId);
        const modelPickerAddress = normalizeSessionAddress(modelPickerServerId, requestedActiveSessionId);
        const sessionModelPicker = modelPickerAddress
            && readSessionComposerActionChipOffer(modelPickerAddress, SESSION_MODEL_PICKER_CHIP_KEY) === 'offered'
            ? { open: () => { requestRegisteredSessionComposerActionChip(modelPickerAddress, SESSION_MODEL_PICKER_CHIP_KEY); } }
            : undefined;
        const sessionModelFavorites = modelPickerAddress ? readSessionComposerModelFavorites(modelPickerAddress) : [];
        const askHappierCurrentContext = readCurrentUiContextActionReader({ surface: 'ui' })?.readCurrentUiContext() ?? null;
        const focusedSessionTargets = exactSessionContext ? readFocusedSessionActionTargetSource() : null;
        const sessionActionTargets = focusedSessionTargets ?? [];
        const listTarget = sessionActionTargets[0];
        const scriptCheckout = readScriptCheckout(requestedActiveSessionId, requestedScope);
        return buildCommandPaletteCommands({
            projectPlace: requestedActiveSessionId ? undefined : readProjectStartPlace(requestedScope),
            sessionsById: storage.getState().sessions,
            includeRecentSessions,
            isDev: __DEV__ === true,
            activeSessionId: focusedSessionTargets !== null ? listTarget?.sessionId ?? null : requestedActiveSessionId,
            sessionActionTargets,
            selectedActionTargets: exactSessionContext ? currentUiContextReader?.readSelectedActionTargets?.() : undefined,
            activeSessionServerId: focusedSessionTargets !== null ? listTarget?.serverId ?? null : requestedScope?.serverId
                ?? (requestedActiveSessionId === commandContextSessionId ? commandContextServerId : null),
            features: { executionRunsEnabled, voiceEnabled, voiceEndOnly, petsCompanionEnabled, workflowsEnabled },
            savedWorkflowCommands: exactSessionContext && workflowsEnabled ? savedWorkflows.build(requestedActiveSessionId && askHappierLifetime
                ? { serverId: requestedScope?.serverId ?? commandContextServerId ?? askHappierLifetime.scope.serverId, sessionId: requestedActiveSessionId }
                : undefined) : [],
            ...(scriptCheckout ? { projectScripts: {
                open: () => openScripts(scriptCheckout), runLast: () => openScripts(scriptCheckout, true),
            } } : {}),
            shortcutLabels,
            keyboardCommandId,
            ...(keyboardCommandsRef.current ? { keyboardCommands: keyboardCommandsRef.current } : {}),
            boardCommands: exactSessionContext && !requestedActiveSessionId && !keyboardCommandId
                ? buildBoardCommands({ reader: currentUiContextReader,
                    execute: (actionId, input) => actionExecutor.execute(actionId, input, { surface: 'ui' }) })
                : [],
            sessionCommands: exactSessionContext ? buildSessionCommands({ reader: currentUiContextReader, shortcutLabels,
                navigateToSession,
                targetCommandIds: !requestedActiveSessionId ? derivedKeyboardCommands.filter(command => command.id.startsWith('session.action:')).map(command => command.id) : [],
                pickerContext: { sessionId: requestedActiveSessionId, serverId: modelPickerServerId },
                execute: (actionId, input) => actionExecutor.execute(actionId, input, { surface: 'ui' }) }) : [],
            petControls,
            fileViewControls,
            focusedMessageActions: readTranscriptMessageCursorActions(),
            themeCommands: loadThemeCommands,
            ...(sessionModelPicker ? { sessionModelPicker } : {}),
            ...(sessionModelFavorites.length > 0 ? { sessionModelFavorites } : {}),
            paneControls: {
                readColumn: readShellColumnActionOwner,
                focusRegion: direction => { focusPaneRegion(direction); },
                ...(readShellColumnActionOwner('main')?.arrangementAvailable ? { toggleArrangement: () => {
                    if (readShellColumnActionOwner('main')?.arrangementAvailable) togglePaneArrangement();
                } } : {}),
            },
            ...(scopedPluginActionPresentation ? { pluginActionPresentation: scopedPluginActionPresentation } : {}),
            compactAppDestinations: paletteDestinations,
            onActivateCompactAppDestination: activateCompactAppDestination,
            // "About this update" asks about the newest release the changelog owner lists.
            ...(isChangelogHistoryEnabled() && getChangelogEntries()[0]
                ? { askHappierRelease: getChangelogEntries()[0] } : {}),
            nav: {
                push: (path) => router.push(path as any),
                openNewSession,
                ...(desktopWindowCommands.available ? { openNewWindow: desktopWindowCommands.open } : {}),
                openNewWorkflow,
                openNewSuite,
                openAskHappier: async (context) => {
                    await startAskHappier({ lifetime: askHappierLifetime, context, currentUiContext: askHappierCurrentContext });
                },
                openFileSearch: mode => fileSearchOpener.current(mode, requestedScope, symbols),
                openHomePairingModal: async () => {
                    const { showHomePairingModal } = await import('@/components/auth/pairing/HomePairingModal');
                    showHomePairingModal('phone');
                },
                navigateToSession,
                openExecutionRunDraft,
            },
            actions: {
                execute: (actionId, parameters, ctx) => actionExecutor.execute(actionId as any, parameters, ctx),
            },
            alert: async (title, message) => {
                await Modal.alertAsync(title, message);
            },
        });
    }, [derivedKeyboardCommands, savedWorkflows.build, openExecutionRunDraft, isExactSessionContext, commandContextSessionId, resolveModelPickerServerId, commandContextServerId, currentUiContextReader, executionRunsEnabled, voiceEnabled, voiceEndOnly, petsCompanionEnabled, workflowsEnabled, paletteDestinations, activateCompactAppDestination, shortcutLabels, petControls, pluginActionPresentation, router, openNewSession, openNewWorkflow, openNewSuite, navigateToSession, actionExecutor, desktopWindowCommands, fileViewControls, loadThemeCommands, startAskHappier, togglePaneArrangement]);

    const actionCommandBuilder = React.useRef(buildCommands);
    actionCommandBuilder.current = buildCommands;
    const prepareSessionCommands = useEventCallback((modalId?: string | null,
        requestedSessionId: string | null = commandContextSessionId, requestedScope?: UniversalSearchScopeSeed) => setSessionCommandPalettePresented({
        reader: isExactSessionContext(requestedSessionId, requestedScope) ? currentUiContextReader : null, presented: true, modalId,
        execute: (actionId, input) => actionExecutor.execute(actionId, input, { surface: 'ui' }),
    }));
    const prepareSettingsCommands = useCallback(() => voiceEnabled && !readSettingsPagePresentation()
        ? loadSettingsPagePresentation() : undefined, [voiceEnabled]);
    React.useEffect(() => registerCommandPaletteActionCatalog(
        commandId => actionCommandBuilder.current(undefined, undefined, undefined, commandId, commandId === undefined), prepareSettingsCommands,
    ), [prepareSettingsCommands]);
    const sessionCommandDemandRelease = React.useRef<SessionCommandDemand | null>(null);
    React.useEffect(() => () => sessionCommandDemandRelease.current?.(), []);

    const openUniversalSearchModalRef = React.useRef<Readonly<{
        id: string;
        activeSessionId: string | null;
        scope: UniversalSearchScopeSeed;
        symbols?: UniversalSearchOpenOptions['symbols'];
    }> | null>(null);
    const pendingPaletteOpen = React.useRef<object | null>(null);
    const pendingPaletteFocus = React.useRef<ReturnType<typeof readDocumentFocusReturnTarget>>(null);
    // Only a pending open holds Escape; an idle palette must not sit above every page's own keys.
    const [palettePending, setPalettePending] = React.useState(false);
    React.useEffect(() => () => { pendingPaletteOpen.current = null; }, []);
    useEscapeLayer({
        enabled: Platform.OS === 'web' && palettePending,
        priority: ESCAPE_LAYER_PRIORITIES.commandPalette,
        allowEditableTarget: true,
        focusReturnRef: pendingPaletteFocus,
        onEscape: () => {
            if (!pendingPaletteOpen.current) return false;
            pendingPaletteOpen.current = null;
            setPalettePending(false);
            return true;
        },
    });
    // The requested Session's Home and metadata determine its commands. Search owns visible recents.
    const openPaletteSessionFacts = React.useRef<readonly unknown[] | null>(null);
    const readOpenPaletteSessionFacts = (activeSessionId: string | null, serverId?: string | null): readonly unknown[] => {
        const state = storage.getState();
        const sessions = state.sessions as Record<string, (Partial<Pick<Session, 'serverId' | 'metadata' | 'ownerMetadataView'>> & { accountId?: string }) | undefined>;
        const active = activeSessionId ? sessions[activeSessionId] : undefined;
        return [active?.serverId ?? null, active?.accountId ?? null, active?.metadata ?? null, active?.ownerMetadataView ?? null,
            Boolean(activeSessionId && selectSessionRunActionOwner(state, activeSessionId, serverId))];
    };
    const refreshOpenPaletteCommands = React.useCallback(() => {
        const openModal = openUniversalSearchModalRef.current;
        if (!openModal) return;
        openPaletteSessionFacts.current = readOpenPaletteSessionFacts(openModal.activeSessionId, openModal.scope.serverId);
        Modal.update<UniversalSearchModalProps>(openModal.id, {
            commands: buildCommands(openModal.activeSessionId, openModal.scope, openModal.symbols),
            openWorkspaceFile,
        });
    }, [buildCommands, openWorkspaceFile]);
    // Only an open palette follows Session commands and the addressed composer's favorites.
    React.useEffect(() => {
        const openModal = openUniversalSearchModalRef.current;
        if (!paletteOpen || !openModal) return;
        const unsubscribeFavorites = subscribeModelFavorites(openModal.activeSessionId, openModal.scope.serverId, refreshOpenPaletteCommands);
        const unsubscribeContext = currentUiContextReader?.subscribe(refreshOpenPaletteCommands);
        const unsubscribeSettingsPresentation = subscribeSettingsPagePresentation(refreshOpenPaletteCommands);
        const openSessionId = normalizeSessionId(openModal.activeSessionId);
        const unsubscribeSessions = openSessionId
            ? storage.subscribe(() => {
                const openModal = openUniversalSearchModalRef.current;
                const previous = openPaletteSessionFacts.current;
                if (openModal && previous) {
                    const next = readOpenPaletteSessionFacts(openModal.activeSessionId, openModal.scope.serverId);
                    if (next.length === previous.length && next.every((fact, index) => fact === previous[index])) return;
                }
                refreshOpenPaletteCommands();
            }, { sessions: [openSessionId], sessionListRowsByServerId: resolveSessionListHomeSubscriptionKeys(openModal.scope.serverId) })
            : undefined;
        refreshOpenPaletteCommands();
        return () => {
            unsubscribeFavorites?.();
            unsubscribeContext?.();
            unsubscribeSettingsPresentation();
            unsubscribeSessions?.();
        };
    }, [currentUiContextReader, paletteOpen, refreshOpenPaletteCommands, subscribeModelFavorites]);

    // Opening reads the latest route and Account facts when invoked; its identity must not follow them,
    // because the Search runtime and the shortcut handlers are retained by always-mounted consumers.
    const showCommandPalette = useEventCallback((initialQuery?: string, requestedScope?: UniversalSearchScopeSeed, options?: UniversalSearchOpenOptions) => {
        if (inputPending) return;
        const activeAccountScope = captureActiveServerAccountScopeLifetime()?.scope;
        // The presented pane owns file Search, even when focus is in shell chrome.
        // Explicit callers and terminal Jump keep their addressed scope.
        const presentedFile = !requestedScope && !options?.terminals ? readActiveFileViewActionOwner()?.search : undefined;
        const presentedProject = !requestedScope && !options?.terminals
            ? readShellColumnActionOwner('main')?.searchScope : undefined;
        const symbols = options?.symbols ?? presentedFile?.symbols;
        // A Jump is about the session it was opened from, which need not be the route's session (a
        // split workspace shows several); its pane scope names that session exactly.
        const terminalSession = options?.terminals ? parseSessionPaneScopeId(options.terminals.scopeId) : null;
        const ambientSessionId = terminalSession?.sessionId ?? activeSessionId;
        const activeSession = ambientSessionId
            ? (storage.getState().sessions as Record<string, { serverId?: string } | undefined>)[ambientSessionId]
            : null;
        const activeMachineTarget = ambientSessionId ? readMachineControlTargetForSession(ambientSessionId) : null;
        const invocationScope = resolveUniversalSearchInvocationScope({
            requestedScope: requestedScope ?? presentedFile?.scope ?? presentedProject,
            ambientScope: {
                accountId: activeAccountScope?.accountId ?? null,
                serverId: terminalSession?.address?.serverId ?? activeSession?.serverId ?? activeAccountScope?.serverId ?? null,
                sessionId: ambientSessionId,
                machineId: activeMachineTarget?.machineId ?? null,
                rootPath: activeMachineTarget?.basePath ?? null,
            },
        });
        if (Platform.OS !== 'web') {
            if (universalSearchRouteActive || universalSearchRouteOpenRequestedRef.current) return;
            universalSearchRouteOpenRequestedRef.current = true;
            routeSymbolsRef.current = symbols;
            const pushSearchRoute = (release: SessionCommandDemand) => {
                sessionCommandDemandRelease.current = release;
                router.push({
                pathname: UNIVERSAL_SEARCH_ROUTE,
                params: {
                    ...(initialQuery ? { q: initialQuery } : {}),
                    ...(options?.source ? { source: options.source } : {}),
                    ...(options?.replace ? { replace: '1' } : {}),
                    ...(invocationScope.sessionId ? { sessionId: invocationScope.sessionId } : {}),
                    ...(invocationScope.accountId ? { accountId: invocationScope.accountId } : {}),
                    ...(invocationScope.serverId ? { serverId: invocationScope.serverId } : {}),
                    ...(invocationScope.machineId ? { machineId: invocationScope.machineId } : {}),
                    ...(invocationScope.rootPath ? { rootPath: invocationScope.rootPath } : {}),
                    ...(invocationScope.workspace ? { workspace: JSON.stringify(invocationScope.workspace) } : {}),
                    ...(options?.terminals ? { [TERMINAL_JUMP_ROUTE_PARAM]: options.terminals.scopeId } : {}),
                },
                } as never);
            };
            const demand = prepareSessionCommands(null, invocationScope.sessionId, invocationScope);
            const settingsCommands = prepareSettingsCommands();
            if (settingsCommands) {
                fireAndForget(settingsCommands, { tag: 'CommandPaletteProvider.openNativeSettingsPresentation' });
            }
            pushSearchRoute(demand);
            return;
        }
        if (openUniversalSearchModalRef.current || pendingPaletteOpen.current) return;
        const pending = {};
        pendingPaletteOpen.current = pending;
        setPalettePending(true);
        const lifetime = captureActiveServerAccountScopeLifetime();
        const focusReturnRef = { current: typeof document === 'undefined' ? null : readDocumentFocusReturnTarget(document) };
        pendingPaletteFocus.current = focusReturnRef.current;
        const releaseSessionCommands = prepareSessionCommands(undefined, invocationScope.sessionId, invocationScope);
        sessionCommandDemandRelease.current = releaseSessionCommands;
        const settingsCommands = prepareSettingsCommands();
        if (settingsCommands) {
            fireAndForget(settingsCommands, { tag: 'CommandPaletteProvider.openWebSettingsPresentation' });
        }
        const opening = (async () => {
            let UniversalSearchModal: typeof import('@/components/appShell/search/UniversalSearchModal').UniversalSearchModal;
            try {
                ({ UniversalSearchModal } = await import('@/components/appShell/search/UniversalSearchModal'));
            } catch (error) {
                releaseSessionCommands();
                if (sessionCommandDemandRelease.current === releaseSessionCommands) sessionCommandDemandRelease.current = null;
                throw error;
            }
            if (pendingPaletteOpen.current !== pending || (lifetime && !lifetime.isCurrent())) {
                releaseSessionCommands();
                if (sessionCommandDemandRelease.current === releaseSessionCommands) sessionCommandDemandRelease.current = null;
                return;
            }
            let modalId = '';
            const clearOpenPalette = () => {
                if (openUniversalSearchModalRef.current?.id === modalId) {
                    openUniversalSearchModalRef.current = null;
                    setPaletteOpen(false);
                    releaseSessionCommands();
                    if (sessionCommandDemandRelease.current === releaseSessionCommands) sessionCommandDemandRelease.current = null;
                }
            };
            openPaletteSessionFacts.current = readOpenPaletteSessionFacts(invocationScope.sessionId, invocationScope.serverId);
            modalId = Modal.show({
                component: UniversalSearchModal,
                focusReturnRef,
                webPlacement: COMMAND_SURFACE_WEB_PLACEMENT,
                onRequestClose: clearOpenPalette,
                onHostUnmount: () => {
                    clearOpenPalette();
                    releaseSessionCommands();
                    if (sessionCommandDemandRelease.current === releaseSessionCommands) sessionCommandDemandRelease.current = null;
                },
                props: {
                    commands: actionCommandBuilder.current(invocationScope.sessionId, invocationScope, symbols),
                    openWorkspaceFile,
                    navigateToSession,
                    ...(symbols ? { symbols } : {}),
                    ...(initialQuery ? { initialQuery } : {}),
                    ...(options?.source ? { initialSource: options.source } : {}),
                    ...(options?.replace ? { initialReplace: true } : {}),
                    ...(invocationScope.sessionId ? { activeSessionId: invocationScope.sessionId } : {}),
                    initialScope: invocationScope,
                    ...(!options?.source ? { sessionDiscoveryScope: 'allHomes' as const } : {}),
                    ...(options?.terminals ? { terminalJump: options.terminals } : {}),
                    onDemandSavedWorkflows: demandSavedWorkflows,
                },
            });
            releaseSessionCommands.setModalId(modalId);
            openUniversalSearchModalRef.current = {
                id: modalId,
                activeSessionId: invocationScope.sessionId,
                scope: invocationScope,
                ...(symbols ? { symbols } : {}),
            };
            setPaletteOpen(true);
        })().finally(() => {
            if (pendingPaletteOpen.current === pending) {
                pendingPaletteOpen.current = null;
                setPalettePending(false);
            }
        });
        fireAndForget(opening, { tag: 'CommandPaletteProvider.open' });
        return opening;
    });

    const buildRuntimeCommands = useEventCallback(buildCommands);
    const subscribeRuntimeModelFavorites = useEventCallback(subscribeModelFavorites);
    const universalSearchRuntime = useMemo<UniversalSearchRuntime>(() => ({
        open: showCommandPalette,
        buildCommands: buildRuntimeCommands,
        ownsOpenModal: modalId => openUniversalSearchModalRef.current?.id === modalId,
        subscribeSavedWorkflowCommands,
        subscribeModelFavorites: subscribeRuntimeModelFavorites,
        get routeSymbols() { return routeSymbolsRef.current; },
        releaseSessionCommands: () => { sessionCommandDemandRelease.current?.(); sessionCommandDemandRelease.current = null; },
        demandSavedWorkflows,
    }), [buildRuntimeCommands, demandSavedWorkflows, showCommandPalette, subscribeRuntimeModelFavorites, subscribeSavedWorkflowCommands]);
    fileSearchOpener.current = (mode, requestedScope, symbols) => showCommandPalette(undefined, requestedScope, {
        ...mode,
        ...(mode.source !== 'fileContent' && symbols ? { symbols } : {}),
    });

    const toggleTheme = useToggleThemeMode();
    const keyboardHandlers = useMemo<KeyboardShortcutHandlers>(
        () => ({
            ...destinationKeyboardHandlers,
            ...Object.fromEntries(derivedKeyboardCommands.map(command => [command.id, (invocation?: KeyboardActionInvocation) => executeCommandPaletteKeyboardCommand(command.id, invocation)])),
            'commandPalette.open': showCommandPalette,
            'project.script.pick': () => {
                const checkout = readScriptCheckout(commandContextSessionId);
                if (!checkout) return 'pass';
                fireAndForget(openScripts(checkout), { tag: 'project.script.pick' });
                return 'handled';
            },
            'project.script.runLast': () => {
                const checkout = readScriptCheckout(commandContextSessionId);
                if (!checkout) return 'pass';
                fireAndForget(openScripts(checkout, true), { tag: 'project.script.runLast' });
                return 'handled';
            },
            'appearance.theme.toggle': toggleTheme,
            ...(paneArrangementAvailable ? { 'panes.arrangement.toggle': () => {
                if (!readShellColumnActionOwner('main')?.arrangementAvailable) return 'pass';
                togglePaneArrangement();
                return 'handled';
            } } satisfies KeyboardShortcutHandlers : {}),
            'session.new': openNewSession,
            ...(workflowsEnabled ? { 'workflow.new': openNewWorkflow } : {}),
            'search.textInFiles': () => showCommandPalette(undefined, undefined, { source: 'fileContent' }),
            'search.replaceInFiles': () => showCommandPalette(undefined, undefined, { source: 'fileContent', replace: true }),
            'search.files': () => showCommandPalette(undefined, undefined, { source: 'files' }),
            'search.symbols': () => showCommandPalette(undefined, undefined, { source: 'symbols' }),
            'file.blame.toggle': () => {
                if (!readActiveFileViewActionOwner()?.blameAvailable) return 'pass';
                fileViewControls.toggleBlame();
                return 'handled';
            },
            'settings.open': () => {
                router.push('/settings' as any);
            },
        }),
        [commandContextSessionId, workflowsEnabled, derivedKeyboardCommands, destinationKeyboardHandlers, fileViewControls, openNewSession, openNewWorkflow, paneArrangementAvailable, router, showCommandPalette, toggleTheme, togglePaneArrangement],
    );
    return (
        <UniversalSearchRuntimeProvider value={universalSearchRuntime}>
            <KeyboardShortcutProvider
                handlers={keyboardHandlers}
                isPaletteActionAvailable={isPaletteActionShortcutAvailable}
                nativeDeliveryAvailable={keyboardDeliveryAvailable}
                enabled={!inputPending}
            >
                {keyboardDeliveryAvailable ? <><WorkspaceKeyboardShortcuts /><WorkspaceRecentPlacesBridge /></> : null}
                <KeyboardCommandPaletteBridge target={keyboardCommandsRef} />
                <NextPendingNavigationHost />
                {!commandContextSessionId && (paletteOpen || universalSearchRouteActive || pluginActionShortcutBound)
                    ? <CommandPalettePluginActionProjectionDemand boundPluginIds={boundPluginIds} /> : null}
                {children}
            </KeyboardShortcutProvider>
        </UniversalSearchRuntimeProvider>
    );
}
