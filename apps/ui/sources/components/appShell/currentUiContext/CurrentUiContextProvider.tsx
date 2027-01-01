import * as React from 'react';
import { useCurrentRouteParamsSelector, useCurrentRouteSegments } from '@/components/appShell/workspace/currentRouteLocation';
import { Platform } from 'react-native';

import { randomUUID } from '@/platform/randomUUID';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { useVisibleModalKind } from '@/modal';
import { useModalContentId, useVisibleModalId } from '@/modal/ModalProvider';
import { useAppPaneContext } from '@/components/appShell/panes/AppPaneProvider';
import type { AppPaneContextValue } from '@/components/appShell/panes/AppPaneContext';
import {
    useAppShellPluginUiProjectionModel,
    useProjectedPluginLocalizedTextResolver,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import {
    readPluginPageRouteIdentity,
} from '@/components/plugins/pages/pluginPageRoute';
import {
    resolvePluginPageForRoute,
    usePluginPages,
    selectPluginPagePlacements,
} from '@/components/plugins/pages/pluginPages';
import { resolvePluginSurfaceDestinationLabel } from '@/components/plugins/surfaces/pluginSurfaceDestinations';
import { useResolvedSettingsPageNavigation } from '@/components/settings/catalog/runtime/useResolvedSettingsPageIdentity';
import { useMainAppTabState } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { usePluginSurfaceCurrentUiContextEligibility } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { getFocusedSessionId, useFocusedSessionAddress } from '@/sync/domains/session/sessionSurfaceVisibility';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { CurrentUiContextCommandsProvider, CurrentUiContextWorkspaceCommandsBoundary, useCurrentUiContextCommandInventory } from './CurrentUiContextCommands';
import { readVoicePrivacySettings } from '@/sync/domains/settings/readVoicePrivacySettings';
import type { Settings } from '@/sync/domains/settings/settings';
import { useServerScopedMachine, useSessionDisplayNameSource, useSettingsSelector } from '@/sync/store/hooks';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { readMachineName } from '@/utils/sessions/machineDisplayNames';
import { projectParameterFreeRoute } from '@/track/parameterFreeRouteProjection';
import { readHostActivelyViewed, subscribeToHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { useIsTablet } from '@/utils/platform/responsive';
import {
    CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1,
} from '@happier-dev/protocol/plugins/ui';
import type {
    CurrentUiContextReadResultV1,
    CurrentUiContextSnapshotV1,
} from '@happier-dev/protocol/plugins/ui';

import {
    canActivateCurrentUiContextMount,
    composeCurrentUiContextSnapshot,
    composeCurrentUiContextSnapshotFromNavigation,
    hasActiveDetailsWorkspace,
    hasCurrentSessionRoute,
    readCurrentUiContextSettingsPage,
    type CurrentUiContextAgentEdit,
    type CurrentUiContextMountedEnrichment,
    type CurrentUiContextMountedCommand,
    type CurrentUiContextMountProjection,
    type CurrentUiContextRecordRef,
} from './currentUiContextModel';

/** `workspaceHosted`: this mount is content of the Details workspace, so it stays current while that workspace is. */
type CurrentUiContextMountOwner = Readonly<{ workspaceHosted?: true; modalId?: string }>;

/**
 * Lazy retirement handle: avoids allocating Blink/Node `AbortController` instances and dispatching
 * DOM abort events for mounted records and commands whose `AbortSignal` is never observed.
 */
type LazyRetirement = {
    aborted: boolean;
    controller: AbortController | null;
};

let sharedAbortedRetirementSignal: AbortSignal | null = null;

function getSharedAbortedRetirementSignal(): AbortSignal {
    if (!sharedAbortedRetirementSignal) {
        const controller = new AbortController();
        controller.abort();
        sharedAbortedRetirementSignal = controller.signal;
    }
    return sharedAbortedRetirementSignal;
}

function createLazyRetirement(): LazyRetirement {
    return { aborted: false, controller: null };
}

function readLazyRetirementSignal(retirement: LazyRetirement): AbortSignal {
    if (retirement.controller) return retirement.controller.signal;
    if (retirement.aborted) return getSharedAbortedRetirementSignal();
    const controller = new AbortController();
    retirement.controller = controller;
    return controller.signal;
}

function abortLazyRetirement(retirement: LazyRetirement): void {
    if (retirement.aborted) return;
    retirement.aborted = true;
    const controller = retirement.controller;
    if (controller) {
        controller.abort();
    }
}

/**
 * The semantic command records remain private to the sole current mount
 * record. The snapshot receives `projection` only; EU06 resolves an opaque
 * descriptor through this same owner without exposing a callback or command
 * payload here.
 */
type CurrentUiContextMountRecord = Readonly<{
    owner: CurrentUiContextMountOwner;
    enrichment: CurrentUiContextMountedEnrichment;
    projection: CurrentUiContextMountProjection;
    defaultProjection: CurrentUiContextMountProjection;
    hasForegroundCommands: boolean;
    retirement: LazyRetirement;
    semanticCommands: readonly Readonly<{
        id: string;
        command: CurrentUiContextMountedCommand;
        actionInputKeys?: readonly string[];
        retirement: LazyRetirement;
        foreground?: NonNullable<CurrentUiContextMountedEnrichment['commands']>[number]['foreground'];
        workspaceHosted?: true;
    }>[];
}>;

const EMPTY_SEMANTIC_COMMANDS: CurrentUiContextMountRecord['semanticCommands'] = Object.freeze([]);
const EMPTY_COMMAND_DESCRIPTORS: NonNullable<CurrentUiContextMountProjection['commands']> = Object.freeze([]);

type CurrentUiContextLocation = Readonly<{
    navigation: CurrentUiContextSnapshotV1['navigation'];
    sessionId: string | null;
    sessionAddress: SessionAddress | null;
    sessionRouteId: string | null;
    sessionRunId: string | null;
    visibleModalId: string | null;
    modalVisible: boolean;
}>;

function readSessionRouteHydration(
    location: CurrentUiContextLocation,
    record: CurrentUiContextMountRecord | null,
    area: CurrentUiContextSnapshotV1['navigation']['area'],
) {
    const hydration = currentMountProjection(record, area, location.visibleModalId, location.modalVisible)?.sessionRouteHydration;
    return hydration?.sessionId === location.sessionRouteId ? hydration : null;
}

function resolveSessionAddress(
    location: CurrentUiContextLocation,
    record: CurrentUiContextMountRecord | null,
    area: CurrentUiContextSnapshotV1['navigation']['area'],
): SessionAddress | null {
    if (location.sessionAddress) return location.sessionAddress;
    // Direct Info routes get their Session from the mounted hydration owner.
    if (location.navigation.screen !== 'session/:id/info') return null;
    const hydration = readSessionRouteHydration(location, record, area);
    return hydration?.serverId ? { sessionId: hydration.sessionId, serverId: hydration.serverId } : null;
}

export type CurrentUiContextMountPublication = Readonly<{
    publish: (enrichment: CurrentUiContextMountedEnrichment | null, covered?: boolean) => boolean;
    /** Explicit user focus, unlike non-preemptive background publication. */
    activateCurrent: (enrichment: CurrentUiContextMountedEnrichment, signal?: AbortSignal) => Promise<boolean>;
    /** Temporarily removes this mount; the presentation owner republishes on restoration. */
    clear: () => void;
    /** Permanently retires this exact mount. */
    dispose: () => void;
}>;

/**
 * Provider-local factory for exact mounted controllers. It is neither a
 * registry nor a dispatcher: the composer has one guarded current-record slot
 * and never exposes semantic command payloads to consumers.
 */
export type CurrentUiContextMountPublisher = Readonly<{
    createMount: (options?: CurrentUiContextMountOwner) => CurrentUiContextMountPublication;
}>;

/**
 * The one private semantic record paired with a public opaque command
 * descriptor. Callers must re-resolve it immediately before an effect; it is
 * never serialized with the current UI snapshot.
 */
export type CurrentUiContextResolvedCommand = Readonly<{
    id: string;
    title?: string;
    command: CurrentUiContextMountedCommand;
    actionInputKeys?: readonly string[];
    onActionResult?: CurrentUiContextMountedEnrichment['onActionResult'];
    /** Aborts synchronously when this exact private command record retires. */
    retirementSignal: AbortSignal;
}>;

/**
 * Provider-local read port for current UI context consumers such as voice.
 * It owns no cache or registration: reads and command qualification always
 * target the provider's one current committed snapshot/record.
 */
export type CurrentUiContextReader = Readonly<{
    readCurrentUiContext: (
        recordPin?: CurrentUiContextRecordRef,
        recordScope?: ServerAccountScope,
        includeRevealTargets?: boolean,
        projection?: 'voice',
    ) => CurrentUiContextReadResultV1 | null;
    readCurrentRecordRef?: (recordScope?: ServerAccountScope) => CurrentUiContextRecordRef | null;
    /** Host-private Action scope authority; never serialized into the safe snapshot. */
    readCurrentSessionId?: () => string | null;
    readCurrentSessionAddress?: () => SessionAddress | null;
    readCurrentSessionRouteHydration?: () => import('@/sync/domains/session/sessionRouteHydrationState').SessionRouteHydrationState | null;
    readSelectedActionTargets?: () => readonly import('./currentUiContextSelection').CurrentUiSelectedActionTarget[];
    /** The pinned (or current) mounted record's last agent edit; host-private, never serialized. */
    readAgentEdit?: (recordPin?: CurrentUiContextRecordRef, recordScope?: ServerAccountScope) => CurrentUiContextAgentEdit | null;
    resolveCurrentUiCommand: (commandId: string, recordPin?: CurrentUiContextRecordRef, recordScope?: ServerAccountScope, purpose?: 'reveal') => CurrentUiContextResolvedCommand | null;
    subscribe: (listener: () => void) => () => void;
}>;

const CurrentUiContextMountPublisherContext = React.createContext<CurrentUiContextMountPublisher | null>(null);
const CurrentUiContextReaderContext = React.createContext<CurrentUiContextReader | null>(null);

/** Re-provide the incumbent ports after modal reparenting without creating another context owner. */
export function CurrentUiContextBridge(props: Readonly<{
    publisher: CurrentUiContextMountPublisher | null;
    reader: CurrentUiContextReader | null;
    children: React.ReactNode;
}>): React.ReactElement {
    return (
        <CurrentUiContextMountPublisherContext.Provider value={props.publisher}>
            <CurrentUiContextReaderContext.Provider value={props.reader}>
                {props.children}
            </CurrentUiContextReaderContext.Provider>
        </CurrentUiContextMountPublisherContext.Provider>
    );
}

function retiresCurrentUiContextMountWhenNotViewed(): boolean {
    return Platform.OS !== 'web' && !isDesktopHost();
}

export function readCurrentUiContextMountLifecycleActive(): boolean {
    return !retiresCurrentUiContextMountWhenNotViewed() || readHostActivelyViewed();
}

function retireCurrentUiContextMountRecord(
    record: CurrentUiContextMountRecord | null,
    replacement?: CurrentUiContextMountRecord | null,
): void {
    if (record === null || record.retirement.aborted) return;
    abortLazyRetirement(record.retirement);
    const commands = record.semanticCommands;
    if (commands.length === 0) return;
    if (!replacement || replacement.semanticCommands.length === 0) {
        for (let i = 0; i < commands.length; i += 1) {
            abortLazyRetirement(commands[i]!.retirement);
        }
        return;
    }
    // A Set keeps a Session switch linear in its commands (it was a nested scan per command).
    const kept = new Set(replacement.semanticCommands);
    for (let i = 0; i < commands.length; i += 1) {
        const command = commands[i]!;
        if (!kept.has(command)) abortLazyRetirement(command.retirement);
    }
}

/**
 * Native background retires mounted semantic context; web and Tauri only
 * withdraw reader authority while their still-mounted record remains live.
 * Surface publishers consume this one lifecycle fact to restore retained
 * enrichment through their incumbent publication path on native foreground.
 */
export function useCurrentUiContextMountLifecycleActive(): boolean {
    // Web and Tauri never retire the record, so their constant fact renders nobody when the host hides.
    return React.useSyncExternalStore(subscribeToHostActivelyViewed, readCurrentUiContextMountLifecycleActive, () => true);
}

function readMountCommandMatchKey(command: CurrentUiContextMountedCommand, title: string) {
    // Surface and Action declarations can match structurally. Host commands require identity.
    return command.kind === 'openSurface' || command.kind === 'executeAction' ? title : command;
}

function createMountRecord(input: Readonly<{
    owner: CurrentUiContextMountOwner;
    enrichment: CurrentUiContextMountedEnrichment;
    nextCommandId: () => string;
    previous: CurrentUiContextMountRecord | null;
}>): CurrentUiContextMountRecord {
    const retirement = createLazyRetirement();
    const rawCommands = input.enrichment.commands;
    let semanticCommands: CurrentUiContextMountRecord['semanticCommands'];
    let projectedCommands: NonNullable<CurrentUiContextMountProjection['commands']>;
    if (!rawCommands || rawCommands.length === 0) {
        semanticCommands = EMPTY_SEMANTIC_COMMANDS;
        projectedCommands = EMPTY_COMMAND_DESCRIPTORS;
    } else {
        const prior = input.previous;
        const hasPriorCommands = prior !== null && prior.projection.commands.length > 0;
        let sameEntity = false;
        let retained: Set<CurrentUiContextMountRecord['semanticCommands'][number]> | null = null;
        let priorByMatchKey: Map<string | CurrentUiContextMountedCommand, number[]> | null = null;
        if (hasPriorCommands) {
            const sameOwner = prior.owner === input.owner;
            sameEntity = sameOwner && sameStrictJsonValue(prior.enrichment.entity, input.enrichment.entity)
                && sameStrictJsonValue(prior.enrichment.recordRef, input.enrichment.recordRef)
                && sameStrictJsonValue(prior.enrichment.recordScope, input.enrichment.recordScope);
            retained = new Set();
            priorByMatchKey = new Map();
            const priorDescriptors = prior.projection.commands;
            for (let index = 0; index < priorDescriptors.length; index += 1) {
                const key = readMountCommandMatchKey(prior.semanticCommands[index]!.command, priorDescriptors[index]!.title);
                const candidates = priorByMatchKey.get(key);
                if (candidates) candidates.push(index);
                else priorByMatchKey.set(key, [index]);
            }
        }
        const nextSemantic: Array<CurrentUiContextMountRecord['semanticCommands'][number]> = new Array(rawCommands.length);
        const nextDescriptors: Array<NonNullable<CurrentUiContextMountProjection['commands']>[number]> = new Array(rawCommands.length);
        for (let index = 0; index < rawCommands.length; index += 1) {
            const entry = rawCommands[index]!;
            let unchanged: CurrentUiContextMountRecord['semanticCommands'][number] | undefined;
            if (priorByMatchKey !== null && retained !== null && prior !== null) {
                const candidates = priorByMatchKey.get(readMountCommandMatchKey(entry.command, entry.title));
                if (candidates) {
                    for (let c = 0; c < candidates.length; c += 1) {
                        const priorIndex = candidates[c]!;
                        const candidate = prior.semanticCommands[priorIndex]!;
                        const descriptor = prior.projection.commands[priorIndex]!;
                        if (
                            !retained.has(candidate) && !candidate.retirement.aborted
                            && descriptor.title === entry.title && descriptor.description === entry.description
                            && sameStrictJsonValue(candidate.foreground, entry.foreground)
                            && candidate.workspaceHosted === entry.workspaceHosted
                            && sameStrictJsonValue(candidate.actionInputKeys, entry.actionInputKeys)
                            // A host control or focused Dictation field owns its command lifetime.
                            // The same declaration keeps its address while the foreground record changes,
                            // including when a review covers the field. The projection still withholds it.
                            && ((candidate.command === entry.command && (sameEntity || entry.command.kind === 'hostLocal'
                                || entry.command.kind === 'voiceDictation'))
                                || (sameEntity && (entry.command.kind === 'openSurface' || entry.command.kind === 'executeAction')
                                    && sameStrictJsonValue(candidate.command, entry.command)))
                        ) {
                            unchanged = candidate;
                            retained.add(candidate);
                            break;
                        }
                    }
                }
            }
            const semantic = unchanged ?? Object.freeze({
                id: input.nextCommandId(),
                command: entry.command,
                retirement: createLazyRetirement(),
                ...(entry.actionInputKeys === undefined ? {} : { actionInputKeys: entry.actionInputKeys }),
                ...(entry.foreground === undefined ? {} : { foreground: entry.foreground }),
                ...(entry.workspaceHosted === undefined ? {} : { workspaceHosted: entry.workspaceHosted }),
            });
            nextSemantic[index] = semantic;
            nextDescriptors[index] = Object.freeze({
                id: semantic.id,
                title: entry.title,
                ...(entry.description === undefined ? {} : { description: entry.description }),
            });
        }
        semanticCommands = Object.freeze(nextSemantic);
        projectedCommands = Object.freeze(nextDescriptors);
    }
    const projection: CurrentUiContextMountProjection = Object.freeze({
        recordRef: input.enrichment.recordRef,
        recordScope: input.enrichment.recordScope,
        sessionRouteHydration: input.enrichment.sessionRouteHydration,
        selectedActionTargets: input.enrichment.selectedActionTargets,
        ...(input.enrichment.agentEdit === undefined ? {} : { agentEdit: input.enrichment.agentEdit }),
        ...(input.enrichment.entity === undefined ? {} : { entity: input.enrichment.entity }),
        ...(input.enrichment.detail === undefined ? {} : { detail: input.enrichment.detail }),
        commands: projectedCommands,
    });
    let hasForegroundCommands = false;
    let needsDefaultSelection = false;
    for (let index = 0; index < semanticCommands.length; index += 1) {
        const entry = semanticCommands[index]!;
        if (entry.foreground !== undefined) {
            hasForegroundCommands = true;
            needsDefaultSelection = true;
        } else if (entry.command.kind === 'hostReveal' || readSharedEffectKey(entry) !== undefined) {
            needsDefaultSelection = true;
        }
    }
    const defaultProjection: CurrentUiContextMountProjection = needsDefaultSelection
        ? Object.freeze({
            ...projection,
            ...selectMountCommandsFrom(projectedCommands, semanticCommands, entry => entry.foreground === undefined),
        })
        : projection;
    return Object.freeze({
        owner: input.owner,
        enrichment: input.enrichment,
        projection,
        defaultProjection,
        hasForegroundCommands,
        retirement,
        semanticCommands,
    });
}

type MountedCommandEntry = CurrentUiContextMountRecord['semanticCommands'][number];

function readSharedEffectKey(entry: MountedCommandEntry): string | undefined {
    return entry.command.kind === 'hostLocal' ? entry.command.sharedEffectKey : undefined;
}

/** Eligible presenters for the same qualified effect produce one descriptor. */
function selectMountCommandsFrom(
    projectedCommands: NonNullable<CurrentUiContextMountProjection['commands']>,
    semanticCommands: CurrentUiContextMountRecord['semanticCommands'],
    eligible: (entry: MountedCommandEntry, index: number) => boolean,
): Pick<CurrentUiContextMountProjection, 'commands' | 'revealableTargets'> {
    let effects: Set<string> | undefined;
    let revealableTargets: Array<CurrentUiContextMountProjection['commands'][number]> | undefined;
    const commands = projectedCommands.filter((descriptor, index) => {
        const entry = semanticCommands[index]!;
        if (!eligible(entry, index)) return false;
        if (entry.command.kind === 'hostReveal') {
            (revealableTargets ??= []).push(descriptor);
            return false;
        }
        const key = readSharedEffectKey(entry);
        if (key === undefined) return true;
        effects ??= new Set();
        if (effects.has(key)) return false;
        effects.add(key);
        return true;
    });
    return {
        commands: Object.freeze(commands),
        ...(revealableTargets === undefined ? {} : { revealableTargets: Object.freeze(revealableTargets) }),
    };
}

function selectMountCommands(record: CurrentUiContextMountRecord, eligible: (entry: MountedCommandEntry, index: number) => boolean) {
    return selectMountCommandsFrom(record.projection.commands, record.semanticCommands, eligible);
}

/** The single composer admits only the actual foreground overlay's descriptors. Background pages stay withheld. */
function currentMountProjection(record: CurrentUiContextMountRecord | null, area: string, modalId: string | null,
    modalVisible: boolean): CurrentUiContextMountProjection | null {
    if (!record) return null;
    if (!record.hasForegroundCommands && area !== 'modal' && area !== 'workspace') {
        return record.defaultProjection;
    }
    const foreground = record.hasForegroundCommands
        ? record.semanticCommands.filter(entry => entry.foreground !== undefined
            && (modalVisible ? modalId !== null && entry.foreground.modalId === modalId : entry.foreground.modalId === null))
        : EMPTY_SEMANTIC_COMMANDS;
    const authoredModal = area === 'modal' && modalId !== null && record.owner.modalId === modalId;
    if (authoredModal || foreground.length) {
        const recordScope = (authoredModal ? record.projection.recordScope : undefined)
            ?? foreground.find(entry => entry.foreground?.recordScope)?.foreground?.recordScope
            ?? record.projection.recordScope;
        const ids = new Set(foreground.filter(entry => !entry.foreground?.recordScope
            || matchesCurrentUiContextScope(recordScope, entry.foreground.recordScope)).map(entry => entry.id));
        const authorCount = authoredModal ? record.enrichment.commands?.length ?? 0 : 0;
        return {
            ...(authoredModal ? record.projection : undefined),
            recordScope,
            ...selectMountCommands(record, (entry, index) => index < authorCount || ids.has(entry.id)),
        };
    }
    if (area === 'modal') return null;
    if (area === 'workspace') {
        // The focused workspace's own content is current; the page behind it and that page's host controls are not.
        const authorCount = record.owner.workspaceHosted ? record.enrichment.commands?.length ?? 0 : 0;
        const inventory = selectMountCommands(record, (entry, index) => index < authorCount || entry.workspaceHosted === true);
        return record.owner.workspaceHosted === true
            ? { ...record.projection, ...inventory }
            : inventory.commands.length || inventory.revealableTargets?.length ? inventory : null;
    }
    return record.defaultProjection;
}

/**
 * Composes and publishes client-local presentational context from incumbent
 * providers. The provider is the one current snapshot composer; exact mounted
 * surfaces contribute only after their controller commits through the private
 * one-record publication capability below.
 */
export function CurrentUiContextProvider(props: Readonly<{ children: React.ReactNode }>): React.ReactElement {
    // Profile IDs can stay unchanged while startup/restore retires and reapplies the Home runtime.
    const authority = useActiveServerAccountScopeLifetime();
    return <CurrentUiContextCommandsProvider authority={authority}>
        <CurrentUiContextProviderContent authority={authority}>{props.children}</CurrentUiContextProviderContent>
    </CurrentUiContextCommandsProvider>;
}

/** `[id]` identifies the routed record for Sessions, machines, and saved Workflows. */
const selectRouteEntityId = (params: Readonly<Record<string, string | string[] | undefined>>) =>
    typeof params.id === 'string' ? params.id : undefined;

const selectSessionRunId = (params: Readonly<Record<string, string | string[] | undefined>>) => {
    const runId = Array.isArray(params.runId) ? params.runId[0] : params.runId;
    return runId?.trim() || null;
};
const ignoreRouteParams = () => null;

const VOICE_PRIVACY_SETTING_KEYS = ['voice'] as const;

function selectCurrentUiContextVoicePrivacy(settings: Settings) {
    const privacy = readVoicePrivacySettings({ voice: settings.voice });
    return {
        shareSessionSummary: privacy.shareSessionSummary,
        shareFilePaths: privacy.shareFilePaths,
        shareDeviceInventory: privacy.shareDeviceInventory,
    };
}

const selectFocusedDetailsWorkspace = (value: AppPaneContextValue) => hasActiveDetailsWorkspace(value.state);

type CurrentUiContextNavigationObserverProps = Readonly<{
    currentMountRecordRef: React.MutableRefObject<CurrentUiContextMountRecord | null>;
    publishedLocalCommands: React.MutableRefObject<ReturnType<ReturnType<typeof useCurrentUiContextCommandInventory>['read']> | null>;
    publishSnapshot: (location: CurrentUiContextLocation) => void;
    replaceMountRecord: (record: CurrentUiContextMountRecord | null) => void;
    schedulePublication: () => void;
    syncLocalCommands: () => void;
}>;

function selectCurrentUiContextMachineIdentity(record: Machine | null): string | null {
    if (!record) return null;
    return `${record.id}\u0000${readMachineName(record) ?? ''}`;
}

function CurrentUiContextRouteObserver(props: CurrentUiContextNavigationObserverProps): React.ReactElement {
    const routeSegments = useCurrentRouteSegments();
    const route = React.useMemo(() => projectParameterFreeRoute(routeSegments), [routeSegments]);
    switch (route.segments[0]) {
        case 'plugins': return <CurrentUiContextPluginPageObserver {...props} route={route} />;
        case 'settings': return <CurrentUiContextSettingsPageObserver {...props} route={route} />;
        default: return <CurrentUiContextNavigationObserver {...props} route={route} />;
    }
}

type CurrentUiContextProjectedRouteObserverProps = CurrentUiContextNavigationObserverProps & Readonly<{
    route: ReturnType<typeof projectParameterFreeRoute>;
}>;

function CurrentUiContextSettingsPageObserver(props: CurrentUiContextProjectedRouteObserverProps): React.ReactElement {
    const { tree, activePageId } = useResolvedSettingsPageNavigation();
    const page = React.useMemo(() => readCurrentUiContextSettingsPage({ tree, activePageId }), [tree, activePageId]);
    return <CurrentUiContextNavigationObserver {...props} settingsTitle={page?.title?.trim() || null}
        pluginSettingsPage={page?.pluginSettingsPage !== undefined} />;
}

function CurrentUiContextPluginPageObserver(
    props: CurrentUiContextProjectedRouteObserverProps,
): React.ReactElement {
    const pluginUiProjection = useAppShellPluginUiProjectionModel();
    const localizePluginText = useProjectedPluginLocalizedTextResolver();
    const pluginRouteIdentity = useCurrentRouteParamsSelector(readPluginPageRouteIdentity);
    const pluginPagePlacements = React.useMemo(() => selectPluginPagePlacements(pluginUiProjection,
        { container: 'appPage', targetKind: 'app' }), [pluginUiProjection]);
    const pluginPages = usePluginPages({ target: { kind: 'app' }, placements: pluginPagePlacements });
    const pluginPageLabel = React.useMemo(() => {
        const page = resolvePluginPageForRoute({
            pages: pluginPages,
            pluginId: pluginRouteIdentity.pluginId,
            localId: pluginRouteIdentity.localId,
        });
        return page ? resolvePluginSurfaceDestinationLabel(page.placement, localizePluginText) : null;
    }, [localizePluginText, pluginPages, pluginRouteIdentity.localId, pluginRouteIdentity.pluginId]);

    return <CurrentUiContextNavigationObserver {...props} pluginPageLabel={pluginPageLabel} pluginRouteIdentity={pluginRouteIdentity} />;
}

/**
 * Isolated sibling observer leaf: subscribes to route, modal, pane, tab, Session, Machine,
 * and voice settings without re-rendering `CurrentUiContextProviderContent` or
 * reconciling its `{children}` subtree. Rendered after `{children}` so its layout publication runs
 * after descendant publishers commit.
 */
function CurrentUiContextNavigationObserver(
    props: CurrentUiContextProjectedRouteObserverProps & Readonly<{
        pluginPageLabel?: string | null;
        pluginRouteIdentity?: ReturnType<typeof readPluginPageRouteIdentity>;
        settingsTitle?: string | null;
        pluginSettingsPage?: boolean;
    }>,
): null {
    const {
        route,
        currentMountRecordRef,
        publishedLocalCommands,
        publishSnapshot,
        replaceMountRecord,
        schedulePublication,
        syncLocalCommands,
    } = props;
    const mountLifecycleActive = useCurrentUiContextMountLifecycleActive();
    const visibleModalKind = useVisibleModalKind();
    const visibleModalId = useVisibleModalId();
    // One pane fact: a side tab or a resize in any scope is not a change of the current UI context.
    const focusedDetailsWorkspace = useAppPaneContext(selectFocusedDetailsWorkspace);
    const { activeTab } = useMainAppTabState();
    // The tab bar is the phone's; a tablet or desktop window opens Home at the root, whatever tab was last stored.
    const phoneTab = useIsTablet() ? null : activeTab;
    const focusedSessionAddress = useFocusedSessionAddress();
    const focusedSessionId = getFocusedSessionId();
    const isSessionRoute = route.segments[0] === 'session' && route.segments[1] === ':id';
    const isMachineRoute = route.segments[0] === 'machine' && route.segments[1] === ':id';
    // The exact route identity stays private to this provider and its keyed sources.
    const routeEntityId = useCurrentRouteParamsSelector(selectRouteEntityId);
    const sessionRouteId = isSessionRoute ? normalizeSessionId(routeEntityId) : '';
    const sessionRunId = useCurrentRouteParamsSelector(route.route === 'session/:id/runs/:id' ? selectSessionRunId : ignoreRouteParams);
    // Both sources are keyed to the one foreground route entity. Do not
    // subscribe to the Session or machine collections merely to enrich its
    // already-current framework snapshot.
    const session = useSessionDisplayNameSource(sessionRouteId);
    const machineIdentity = useServerScopedMachine(
        undefined,
        isMachineRoute ? routeEntityId : '',
        selectCurrentUiContextMachineIdentity,
    );
    const machine = React.useMemo(() => {
        if (machineIdentity === null) return null;
        const separator = machineIdentity.indexOf('\u0000');
        const id = machineIdentity.slice(0, separator);
        const name = machineIdentity.slice(separator + 1);
        return name ? { id, metadata: { displayName: name } } : { id };
    }, [machineIdentity]);
    const sessionActive = hasCurrentSessionRoute(focusedSessionId, sessionRouteId);
    const machineActive = isMachineRoute && machine !== null;
    const voicePrivacy = useSettingsSelector(selectCurrentUiContextVoicePrivacy, VOICE_PRIVACY_SETTING_KEYS);
    const { pluginPageLabel, pluginRouteIdentity, settingsTitle, pluginSettingsPage } = props;
    const routeScreen = route.segments.join('/');
    React.useInsertionEffect(() => () => {
        // A retained screen may publish its next record in a layout effect.
        // Retire the previous record before that effect can acquire the mount.
        if (!currentMountRecordRef.current?.enrichment.recordRef) return;
        replaceMountRecord(null);
        publishedLocalCommands.current = null;
        schedulePublication();
    }, [currentMountRecordRef, pluginRouteIdentity?.localId, pluginRouteIdentity?.pluginId, publishedLocalCommands, replaceMountRecord, routeEntityId, routeScreen, schedulePublication]);

    const navigation = React.useMemo(() => composeCurrentUiContextSnapshot({
        route,
        visibleModalKind,
        focusedDetailsWorkspace,
        ...(settingsTitle ? {
            settings: {
                title: settingsTitle,
                ...(pluginSettingsPage ? { pluginSettingsPage: true } : {}),
            },
        } : {}),
        ...(pluginPageLabel ? { pluginPage: { label: pluginPageLabel } } : {}),
        sessionActive,
        session,
        machineActive,
        machine,
        privacy: voicePrivacy,
        mobileTab: phoneTab,
    }).navigation, [
        phoneTab,
        focusedDetailsWorkspace,
        machineActive,
        machine,
        pluginSettingsPage,
        pluginPageLabel,
        route,
        session,
        sessionActive,
        settingsTitle,
        visibleModalKind,
        voicePrivacy,
    ]);

    React.useLayoutEffect(() => {
        if (mountLifecycleActive) syncLocalCommands();
        else {
            publishedLocalCommands.current = null;
            replaceMountRecord(null);
        }
        publishSnapshot({
            navigation,
            sessionId: sessionActive ? sessionRouteId : null,
            sessionAddress: sessionActive ? focusedSessionAddress : null,
            sessionRouteId: sessionRouteId || null,
            sessionRunId: navigation.screen === route.route ? sessionRunId : null,
            visibleModalId,
            modalVisible: visibleModalKind !== null,
        });
    }, [focusedSessionAddress, mountLifecycleActive, navigation, publishedLocalCommands, publishSnapshot, replaceMountRecord, route.route, sessionActive, sessionRouteId, sessionRunId,
        syncLocalCommands, visibleModalId, visibleModalKind]);

    return null;
}

function matchesCurrentUiContextScope(
    mountedScope: ServerAccountScope | null | undefined,
    requestedScope: ServerAccountScope,
): boolean {
    if (!mountedScope) return false;
    return areServerProfileIdentifiersEquivalent(mountedScope.serverId, requestedScope.serverId)
        && mountedScope.accountId === requestedScope.accountId;
}

function CurrentUiContextProviderContent(props: Readonly<{
    authority: ServerAccountScopeLifetime | null;
    children: React.ReactNode;
}>): React.ReactElement {
    const authorityRef = React.useRef(props.authority);
    authorityRef.current = props.authority;
    const localCommands = useCurrentUiContextCommandInventory();
    const publishedLocalCommands = React.useRef<ReturnType<typeof localCommands.read> | null>(null);
    const localOwner = React.useRef(Object.freeze({})).current;

    const currentMountRecordRef = React.useRef<CurrentUiContextMountRecord | null>(null);
    const committedSnapshotRef = React.useRef<(CurrentUiContextLocation & Readonly<{
        snapshot: CurrentUiContextReadResultV1;
        mountRecord: CurrentUiContextMountRecord | null;
    }>) | null>(null);
    const readerListenersRef = React.useRef(new Set<() => void>());
    const providerCurrentRef = React.useRef(true);
    const notifyReaderListeners = React.useCallback(() => {
        for (const listener of readerListenersRef.current) {
            listener();
        }
    }, []);
    const composeRecord = React.useCallback((owner: object, enrichment: CurrentUiContextMountedEnrichment) => {
        const commands = enrichment.commands;
        const local = localCommands.read();
        publishedLocalCommands.current = local;
        const mergedCommands = !commands || commands.length === 0
            ? local
            : local.length === 0
                ? commands
                : [...commands, ...local.filter(command => !commands.some(entry => entry.command === command.command))];
        const record = createMountRecord({
            owner,
            enrichment: mergedCommands === enrichment.commands ? enrichment : { ...enrichment, commands: mergedCommands },
            previous: currentMountRecordRef.current,
            nextCommandId: () => `current-ui-command:${randomUUID()}`,
        });
        return Object.freeze({ ...record, enrichment });
    }, [localCommands]);
    const replaceMountRecord = React.useCallback((record: CurrentUiContextMountRecord | null) => {
        const previous = currentMountRecordRef.current;
        currentMountRecordRef.current = record;
        retireCurrentUiContextMountRecord(previous, record);
    }, []);
    const syncLocalCommands = React.useCallback(() => {
        if (!readCurrentUiContextMountLifecycleActive()) return;
        const commands = localCommands.read();
        if (publishedLocalCommands.current === commands) return;
        publishedLocalCommands.current = commands;
        // Host commands share the current page's one record, including any author commands.
        const previous = currentMountRecordRef.current;
        const author = previous?.owner !== localOwner ? previous : null;
        if (!author && !previous && commands.length === 0) return;
        const record = author || commands.length ? composeRecord(author?.owner ?? localOwner, author?.enrichment ?? {}) : null;
        replaceMountRecord(record);
    }, [composeRecord, localCommands, localOwner, replaceMountRecord]);
    const publishSnapshot = React.useCallback((location: CurrentUiContextLocation) => {
        const mountRecord = currentMountRecordRef.current;
        const { navigation, visibleModalId, modalVisible } = location;
        const snapshot = composeCurrentUiContextSnapshotFromNavigation(navigation,
            currentMountProjection(mountRecord, navigation.area, visibleModalId, modalVisible));
        const previous = committedSnapshotRef.current;
        if (
            previous !== null
            && previous.mountRecord === mountRecord
            && previous.sessionId === location.sessionId
            && previous.sessionRouteId === location.sessionRouteId
            && previous.sessionRunId === location.sessionRunId
            && previous.visibleModalId === location.visibleModalId
            && previous.modalVisible === location.modalVisible
            && previous.sessionAddress?.serverId === location.sessionAddress?.serverId
            && previous.sessionAddress?.sessionId === location.sessionAddress?.sessionId
            && sameStrictJsonValue(previous.snapshot, snapshot)
        ) {
            return;
        }
        committedSnapshotRef.current = { ...location, mountRecord, snapshot };
        notifyReaderListeners();
    }, [notifyReaderListeners]);
    const publicationPending = React.useRef(false);
    const schedulePublication = React.useCallback(() => {
        if (publicationPending.current) return;
        publicationPending.current = true;
        // Several descendant layout effects can change the same inventory. Publish against the
        // committed navigation after the commit, without forcing another React root render.
        queueMicrotask(() => {
            publicationPending.current = false;
            const committed = committedSnapshotRef.current;
            if (!providerCurrentRef.current || !committed) return;
            syncLocalCommands();
            if (committed.mountRecord !== currentMountRecordRef.current) publishSnapshot(committed);
        });
    }, [publishSnapshot, syncLocalCommands]);
    React.useLayoutEffect(() => localCommands.subscribe(schedulePublication), [localCommands, schedulePublication]);
    React.useInsertionEffect(() => {
        // StrictMode replays descendant layout publishers without recreating
        // this provider. Keep the provider gate in the insertion lifetime so
        // only a real replacement/unmount fences its prior mount closures.
        providerCurrentRef.current = true;
        return () => {
            providerCurrentRef.current = false;
            retireCurrentUiContextMountRecord(currentMountRecordRef.current);
            currentMountRecordRef.current = null;
            publishedLocalCommands.current = null;
            committedSnapshotRef.current = null;
        };
    }, []);
    React.useLayoutEffect(() => () => {
        // Only a real insertion-lifetime retirement withdraws the reader.
        // StrictMode/retained layout cleanup leaves authority and subscriptions intact.
        if (providerCurrentRef.current) return;
        // External-store listeners may schedule React work, so notify after insertion cleanup.
        notifyReaderListeners();
        readerListenersRef.current.clear();
    }, [notifyReaderListeners]);

    // Reads withdraw while nobody views the host; readers learn of it from the host itself, not a provider render.
    React.useLayoutEffect(() => subscribeToHostActivelyViewed(notifyReaderListeners), [notifyReaderListeners]);

    const readCurrentRecordRef = React.useCallback((requestedScope?: ServerAccountScope): CurrentUiContextRecordRef | null => {
        const committed = committedSnapshotRef.current;
        if (!providerCurrentRef.current || !readHostActivelyViewed() || !committed
            || committed.snapshot.detail === CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1) return null;
        const projection = currentMountProjection(currentMountRecordRef.current, committed.navigation.area,
            committed.visibleModalId, committed.modalVisible);
        if (!projection?.recordRef) return null;
        if (requestedScope) {
            const mountedScope = projection.recordScope ?? authorityRef.current?.scope ?? null;
            if (!matchesCurrentUiContextScope(mountedScope, requestedScope)) return null;
        }
        return projection.recordRef;
    }, []);

    const readCurrentUiContext = React.useCallback((
        pin?: CurrentUiContextRecordRef,
        requestedScope?: ServerAccountScope,
        includeRevealTargets = false,
        projection?: 'voice',
    ): CurrentUiContextReadResultV1 | null => {
        if (!providerCurrentRef.current || !readHostActivelyViewed()) return null;
        syncLocalCommands();
        const committed = committedSnapshotRef.current;
        if (committed === null) return null;
        const committedSnapshot = committed.snapshot;
        const record = currentMountRecordRef.current;
        if (requestedScope) {
            const projection = committedSnapshot.detail === CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1
                ? null
                : currentMountProjection(record, committed.navigation.area,
                    committed.visibleModalId, committed.modalVisible);
            const mountedScope = projection?.recordScope ?? authorityRef.current?.scope ?? null;
            if (!matchesCurrentUiContextScope(mountedScope, requestedScope)) return null;
        }
        if (pin) {
            const record = readCurrentRecordRef(requestedScope);
            if (record?.kind !== pin.kind || record.id !== pin.id) return null;
        }
        // An invalid-context fallback intentionally omits every optional surface
        // projection. Reconstructing it from the navigation shell below would
        // let a still-private mount record resurrect withheld descriptors.
        // The composer already qualified this exact publication. Command
        // lookup must not clone and re-parse its entire inventory per id.
        // Imperative publish/clear changes the record before React commits;
        // those reads still project the current record below.
        let snapshot = committedSnapshot.detail === CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1 || committed.mountRecord === record
            ? committedSnapshot
            : composeCurrentUiContextSnapshotFromNavigation(committedSnapshot.navigation, currentMountProjection(
                record, committedSnapshot.navigation.area, committed.visibleModalId, committed.modalVisible,
            ));
        if (!includeRevealTargets && snapshot.revealableTargets !== undefined) {
            // Current-screen attachments and ordinary reads share the original closed snapshot.
            const { revealableTargets: _revealableTargets, ...ordinarySnapshot } = snapshot;
            snapshot = Object.freeze(ordinarySnapshot);
        }
        if (projection !== 'voice') return snapshot;

        const sessionId = resolveSessionAddress(committed, record, snapshot.navigation.area)?.sessionId ?? committed.sessionId;
        const title = snapshot.navigation.area === 'session' ? snapshot.navigation.title : undefined;
        const executionRun = snapshot.navigation.screen === 'session/:id/runs/:id' && committed.sessionRouteId && committed.sessionRunId
            ? { sessionId: committed.sessionRouteId, runId: committed.sessionRunId }
            : null;
        return {
            ...snapshot,
            ...(sessionId ? { session: { sessionId, ...(title === undefined ? {} : { title }) } } : {}),
            ...(executionRun ? { executionRun } : {}),
        };
    }, [readCurrentRecordRef, syncLocalCommands]);

    const readCurrentSessionRouteHydration = React.useCallback(() => {
        const snapshot = readCurrentUiContext();
        const committed = committedSnapshotRef.current;
        const record = currentMountRecordRef.current;
        return snapshot && committed ? readSessionRouteHydration(committed, record, snapshot.navigation.area) : null;
    }, [readCurrentUiContext]);
    const readCurrentSessionAddress = React.useCallback((): SessionAddress | null => {
        if (!readHostActivelyViewed()) return null;
        const committed = committedSnapshotRef.current;
        if (committed?.sessionAddress || committed?.navigation.screen !== 'session/:id/info') {
            return committed?.sessionAddress ?? null;
        }
        const snapshot = readCurrentUiContext();
        const current = committedSnapshotRef.current;
        return snapshot && current ? resolveSessionAddress(current, currentMountRecordRef.current, snapshot.navigation.area) : null;
    }, [readCurrentUiContext]);
    const reader = React.useMemo<CurrentUiContextReader>(() => Object.freeze({
        readCurrentUiContext,
        readCurrentRecordRef,
        readSelectedActionTargets: () => {
            const snapshot = readCurrentUiContext();
            const committed = committedSnapshotRef.current;
            const record = currentMountRecordRef.current;
            if (!snapshot || !committed || !record || snapshot.detail === CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1) return [];
            return currentMountProjection(record, snapshot.navigation.area, committed.visibleModalId, committed.modalVisible)?.selectedActionTargets ?? [];
        },
        readAgentEdit: (recordPin?: CurrentUiContextRecordRef, recordScope?: ServerAccountScope) => {
            const snapshot = readCurrentUiContext(recordPin, recordScope);
            const committed = committedSnapshotRef.current;
            const record = currentMountRecordRef.current;
            if (!snapshot || !committed || !record || snapshot.detail === CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1) return null;
            return currentMountProjection(record, snapshot.navigation.area, committed.visibleModalId, committed.modalVisible)?.agentEdit ?? null;
        },
        readCurrentSessionId: () => readHostActivelyViewed()
            ? readCurrentSessionAddress()?.sessionId ?? committedSnapshotRef.current?.sessionId ?? null
            : null,
        readCurrentSessionAddress,
        readCurrentSessionRouteHydration,
        resolveCurrentUiCommand: (rawCommandId: string, recordPin?: CurrentUiContextRecordRef, recordScope?: ServerAccountScope, purpose?: 'reveal') => {
            if (!readHostActivelyViewed()) return null;
            const commandId = rawCommandId.trim();
            if (!commandId) return null;
            const currentSnapshot = readCurrentUiContext(recordPin, recordScope, purpose === 'reveal');
            const descriptors = purpose === 'reveal' ? currentSnapshot?.revealableTargets : currentSnapshot?.commands;
            const descriptor = descriptors?.find((entry) => entry.id === commandId);
            // A private record is never enough for effect authority: modal /
            // workspace precedence and the bounded fallback may withhold its
            // descriptors from the one current provider-facing snapshot.
            if (descriptor === undefined) return null;
            const record = currentMountRecordRef.current;
            if (record === null) return null;
            // The public descriptor and private semantic payload must still
            // be paired in this one current record. This is what fences IDs
            // presented by an earlier publication, clear, or disposal.
            const semantic = record.semanticCommands.find((entry) => entry.id === commandId);
            if (!semantic || descriptor.id !== semantic.id) return null;
            return Object.freeze({
                id: semantic.id,
                title: descriptor.title,
                command: semantic.command,
                ...(semantic.actionInputKeys === undefined ? {} : {
                    actionInputKeys: semantic.actionInputKeys,
                    onActionResult: record.enrichment.onActionResult,
                }),
                retirementSignal: readLazyRetirementSignal(semantic.retirement),
            });
        },
        subscribe: (listener: () => void) => {
            readerListenersRef.current.add(listener);
            return () => {
                readerListenersRef.current.delete(listener);
            };
        },
    }), [readCurrentRecordRef, readCurrentSessionAddress, readCurrentSessionRouteHydration, readCurrentUiContext]);

    const createMount = React.useCallback<CurrentUiContextMountPublisher['createMount']>((options) => {
        const owner: CurrentUiContextMountOwner = Object.freeze({ ...options });
        let disposed = false;
        const canUseProvider = (): boolean => !disposed && providerCurrentRef.current;
        const acquire = (): boolean => {
            const record = currentMountRecordRef.current;
            return record === null || record.owner === owner || record.owner === localOwner;
        };
        const clearCurrent = (): void => {
            const record = currentMountRecordRef.current;
            if (record?.owner !== owner) return;
            const local = readCurrentUiContextMountLifecycleActive() && localCommands.read().length
                ? composeRecord(localOwner, {}) : null;
            replaceMountRecord(local);
            if (providerCurrentRef.current) schedulePublication();
        };
        const replaceCurrent = (enrichment: CurrentUiContextMountedEnrichment) => {
            const record = composeRecord(owner, enrichment);
            replaceMountRecord(record);
            schedulePublication();
            return record;
        };

        return Object.freeze({
            publish(enrichment, covered = false): boolean {
                if (!canUseProvider()) return false;
                if (enrichment === null) {
                    clearCurrent();
                    return true;
                }
                if (!readCurrentUiContextMountLifecycleActive()) return false;
                if (covered) {
                    // A cover can preserve a declaration only in the slot it already owns.
                    if (currentMountRecordRef.current?.owner !== owner) return false;
                } else if (!acquire()) {
                    // A foreground modal author can take the slot from a covered owner.
                    if (owner.modalId === undefined || currentMountRecordRef.current?.owner.modalId === owner.modalId) return false;
                }
                replaceCurrent(enrichment);
                return true;
            },
            activateCurrent(enrichment, signal): Promise<boolean> {
                const snapshot = readCurrentUiContext();
                if (!canUseProvider() || !readCurrentUiContextMountLifecycleActive() || signal?.aborted
                    || !canActivateCurrentUiContextMount(snapshot)) return Promise.resolve(false);
                const current = currentMountRecordRef.current;
                const record = current?.owner === owner && current.enrichment === enrichment
                    ? current : replaceCurrent(enrichment);
                // Effect callers wait for the same composer's commit, rather than
                // treating a newly written private record as a public descriptor.
                return new Promise(resolve => {
                    const retirementSignal = readLazyRetirementSignal(record.retirement);
                    const finish = (accepted: boolean) => {
                        readerListenersRef.current.delete(check);
                        retirementSignal.removeEventListener('abort', cancelled);
                        signal?.removeEventListener('abort', cancelled);
                        resolve(accepted);
                    };
                    const cancelled = () => finish(false);
                    const check = () => {
                        if (!canUseProvider() || signal?.aborted || record.retirement.aborted
                            || currentMountRecordRef.current !== record) { finish(false); return; }
                        if (committedSnapshotRef.current?.mountRecord !== record) return;
                        const committed = readCurrentUiContext();
                        // Reveal targets and other host commands on the page share this record; only the caller's own must be current.
                        finish(Boolean(canActivateCurrentUiContextMount(committed)
                            && record.semanticCommands.every(({ id, command }) =>
                                !enrichment.commands?.some(entry => entry.command === command)
                                || committed?.commands.some(entry => entry.id === id))));
                    };
                    readerListenersRef.current.add(check);
                    retirementSignal.addEventListener('abort', cancelled, { once: true });
                    signal?.addEventListener('abort', cancelled, { once: true });
                    check();
                });
            },
            clear(): void {
                if (!canUseProvider()) return;
                clearCurrent();
            },
            dispose(): void {
                if (disposed) return;
                disposed = true;
                clearCurrent();
            },
        });
    }, [composeRecord, localCommands, localOwner, readCurrentUiContext, replaceMountRecord, schedulePublication]);
    const mountPublisher = React.useMemo<CurrentUiContextMountPublisher>(() => Object.freeze({
        createMount,
    }), [createMount]);

    return (
        <CurrentUiContextBridge publisher={mountPublisher} reader={reader}>
            {props.children}
            <CurrentUiContextRouteObserver
                currentMountRecordRef={currentMountRecordRef}
                publishedLocalCommands={publishedLocalCommands}
                publishSnapshot={publishSnapshot}
                replaceMountRecord={replaceMountRecord}
                schedulePublication={schedulePublication}
                syncLocalCommands={syncLocalCommands}
            />
        </CurrentUiContextBridge>
    );
}

/**
 * Everything mounted inside the Details workspace publishes as that workspace's content: whichever surface or
 * screen a tab hosts, on any form factor, without knowing where it was opened.
 */
export function CurrentUiContextWorkspaceBoundary(props: Readonly<{ children: React.ReactNode }>): React.ReactElement {
    const publisher = React.useContext(CurrentUiContextMountPublisherContext);
    const workspacePublisher = React.useMemo<CurrentUiContextMountPublisher | null>(() => publisher && Object.freeze({
        createMount: (options?: CurrentUiContextMountOwner) => publisher.createMount({ ...options, workspaceHosted: true }),
    }), [publisher]);
    return <CurrentUiContextMountPublisherContext.Provider value={workspacePublisher}>
        <CurrentUiContextWorkspaceCommandsBoundary>{props.children}</CurrentUiContextWorkspaceCommandsBoundary>
    </CurrentUiContextMountPublisherContext.Provider>;
}

/** Optional outside AppShell so legacy previews omit the unavailable host method. */
export function useCurrentUiContextMountPublisher(): CurrentUiContextMountPublisher | null {
    const publisher = React.useContext(CurrentUiContextMountPublisherContext);
    const modalId = useModalContentId();
    return React.useMemo(() => publisher && modalId !== null ? Object.freeze({
        createMount: (options?: CurrentUiContextMountOwner) => publisher.createMount({ modalId, ...options }),
    }) : publisher, [modalId, publisher]);
}

/** Layout withdrawal retires a mount. A modal may only cover the same editor. */
export function useCurrentUiContextMountPresentation(): boolean | 'covered' {
    const layoutEligible = usePluginSurfaceCurrentUiContextEligibility();
    const visibleModalId = useVisibleModalId();
    const modalId = useModalContentId();
    return layoutEligible && (modalId === visibleModalId || 'covered');
}

export function useCurrentUiContextMountEligibility(): boolean {
    return useCurrentUiContextMountPresentation() === true;
}

/**
 * Lifecycle-safe app-private adapter for a product screen's current-context
 * enrichment. It shares the provider's one composer; it neither stores a
 * screen-local snapshot nor elects a successor among simultaneous panes.
 */
export function usePublishCurrentUiContext(
    enrichment: CurrentUiContextMountedEnrichment | null,
): Readonly<{ activateCurrent(signal?: AbortSignal): Promise<boolean> }> {
    const mountPublisher = useCurrentUiContextMountPublisher();
    const currentUiContextEligible = useCurrentUiContextMountEligibility();
    const mountLifecycleActive = useCurrentUiContextMountLifecycleActive();
    const publicationRef = React.useRef<CurrentUiContextMountPublication | null>(null);
    const currentRef = React.useRef({ enrichment, currentUiContextEligible, mountLifecycleActive });
    React.useLayoutEffect(() => {
        currentRef.current = { enrichment, currentUiContextEligible, mountLifecycleActive };
    }, [enrichment, currentUiContextEligible, mountLifecycleActive]);

    React.useLayoutEffect(() => {
        if (mountPublisher === null) return;
        const publication = mountPublisher.createMount();
        publicationRef.current = publication;
        return () => {
            if (publicationRef.current === publication) {
                publicationRef.current = null;
            }
            publication.dispose();
        };
    }, [mountPublisher]);

    React.useLayoutEffect(() => {
        const publication = publicationRef.current;
        if (!currentUiContextEligible || publication === null) return;
        // React withdraws layout effects before publishing the next layout.
        // Release this slot then, so a retained destination earlier in the
        // tree can publish without losing its one focus-change notification.
        return () => {
            if (readCurrentUiContextMountLifecycleActive()) publication.clear();
        };
    }, [currentUiContextEligible, mountPublisher]);

    React.useLayoutEffect(() => {
        const publication = publicationRef.current;
        if (publication === null) return;
        // The provider owns native background retirement. A simultaneous
        // focus withdrawal must not let this consumer clear the same record.
        if (!mountLifecycleActive) return;
        if (!currentUiContextEligible) {
            publication.clear();
            return;
        }
        // Native background retirement belongs to the provider's one current
        // record. Retain this screen's latest enrichment here so foreground
        // can republish through the incumbent publication capability.
        publication.publish(enrichment);
    }, [currentUiContextEligible, enrichment, mountLifecycleActive, mountPublisher]);
    const activateCurrent = React.useCallback(async (signal?: AbortSignal): Promise<boolean> => {
        const current = currentRef.current;
        const publication = publicationRef.current;
        if (!publication || !current.enrichment || !current.currentUiContextEligible || !current.mountLifecycleActive) return false;
        return publication.activateCurrent(current.enrichment, signal);
    }, []);
    return React.useMemo(() => Object.freeze({ activateCurrent }), [activateCurrent]);
}

/** Optional outside AppShell so unavailable consumers omit the capability. */
export function useOptionalCurrentUiContextReader(): CurrentUiContextReader | null {
    return React.useContext(CurrentUiContextReaderContext);
}
