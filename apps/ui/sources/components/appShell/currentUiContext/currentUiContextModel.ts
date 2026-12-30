import type { IconName } from '@/components/ui/icons/Icon';
import type { ModalType } from '@/modal';
import type { TabType } from '@/components/ui/navigation/tabTypes';
import { resolveMainAppTabFacts } from '@/components/navigation/mobile/chrome/bars/useMainAppTabDefinitions';
import { t } from '@/text';
import type { ResolvedSettingsPageNode, SettingsPageId } from '@/components/settings/catalog/types';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionDisplayTitleField } from '@/sync/state/selectors';
import type { ParameterFreeRouteProjection } from '@/track/parameterFreeRouteProjection';
import type { CurrentUiContextVoiceInvocationOutcome } from './currentUiContextVoiceToolPort';
import type { AccountHomeContinuationInputV1 } from '@happier-dev/protocol/actions';
import type { SideChatCurrentUiRouteV1 } from '@happier-dev/protocol/actions/clientDispatchV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type { PluginExecutionOriginContextualSelection, PluginExecutionOriginUnavailableResult } from '@happier-dev/protocol/actions/pluginExecutionOriginActionFamily';
import type { VoiceDictationActionResult, VoiceDictationOperation } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import { readMachineName } from '@/utils/sessions/machineDisplayNames';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { redactVoicePathLikeString } from '@/voice/shared/redactVoicePathLikeData';
import {
    CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1,
    CurrentUiContextReadResultV1Schema,
} from '@happier-dev/protocol/plugins/ui/currentUiContext';
import type {
    CurrentUiCommandDescriptorV1,
    CurrentUiContextReadResultV1,
    CurrentUiContextSnapshotV1,
    PluginUiResolvedSemanticCommandV1,
    PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';

export type CurrentUiNavigation = CurrentUiContextSnapshotV1['navigation'];

/** Only an available page may lend a mounted control to current-context Actions. */
export function canActivateCurrentUiContextMount(snapshot: CurrentUiContextSnapshotV1 | null): boolean {
    return snapshot !== null && snapshot.navigation.area !== 'modal' && snapshot.navigation.area !== 'workspace'
        && snapshot.detail !== CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1;
}

/** Trusted host-local state only; outward effects retain their ordinary Action owner. */
export type CurrentUiContextHostCommand = Readonly<{
    kind: 'hostLocal';
    /** Stable first-party command identity; never serialized with the opaque descriptor. */
    key?: string;
    /** Same device-local effect from another presenter, qualified by its state owner. */
    sharedEffectKey?: string;
    /** The existing presenter's lifetime scope; private and never serialized. */
    contextKey?: string;
    /** Presentation demand stays with the mounted menu that owns these commands. */
    setCommandPalettePresented?: (presented: boolean, modalId?: string | null) => void;
    /** Reports definition retirement even while an overlay withholds its descriptor. */
    isMounted?: () => boolean;
    /** Host-private Settings alias of this exact mounted command, never serialized. */
    setting?: Readonly<{ anchor: string; scope: ServerAccountScope }>;
    /** Host-private Settings cancellation target; the public snapshot keeps only the opaque command id. */
    voiceModelCancellation?: Readonly<{
        packId: string;
        execution: 'device' | 'daemon';
        machineId: string | null;
        account: ServerAccountScopeLifetime;
        isCurrent(): boolean;
    }>;
    invoke(input: Readonly<{
        signal: AbortSignal;
        callerSignal?: AbortSignal;
        input?: PluginUiJsonValueV1;
        context: ActionExecutorContext;
    }>): CurrentUiContextVoiceInvocationOutcome | Promise<CurrentUiContextVoiceInvocationOutcome>;
}>;

/** A mounted outward effect is executed only by its typed human-decided Action. */
type MountedAccountHomeContinuationStep<T = AccountHomeContinuationInputV1> =
    T extends AccountHomeContinuationInputV1 ? Omit<T, 'commandId'> : never;
export type CurrentUiContextAccountHomeContinuationCommand = Readonly<{
    kind: 'accountHomeContinuation';
    account: ServerAccountScopeLifetime;
    invoke(input: Readonly<{ signal: AbortSignal; context: ActionExecutorContext }>): Promise<Readonly<{ status: 'completed' }>>;
}> & MountedAccountHomeContinuationStep;

/** A focused field lends its existing Dictation controller; approval remains with the Voice Action. */
export type CurrentUiContextVoiceDictationCommand = Readonly<{
    kind: 'voiceDictation';
    operation: VoiceDictationOperation;
    account: ServerAccountScopeLifetime;
    readFieldLabel?(): string | undefined;
    invoke(input: Readonly<{ signal: AbortSignal; context: ActionExecutorContext }>): Promise<VoiceDictationActionResult>;
}>;

/** Parameterized contextual choices retain the mounted Administration owner. */
export type CurrentUiContextPluginExecutionOriginCommand = Readonly<{
    kind: 'pluginExecutionOrigin';
    pluginId: string;
    account: ServerAccountScopeLifetime;
    target: Readonly<{ serverIdentityId: string; machineId: string }>;
    read(): PluginExecutionOriginContextualSelection | PluginExecutionOriginUnavailableResult;
    apply(origin: PluginMachineExecutionOriginV1 | null): Readonly<{ status: 'applied' | 'unavailable' }>;
}>;

/** A mounted presentation effect has no command or underlying control activation. */
export type CurrentUiContextRevealTarget = Readonly<{
    kind: 'hostReveal';
    reveal(): void;
}>;

export type CurrentUiContextMountedCommand = CurrentUiContextRevealTarget | PluginUiResolvedSemanticCommandV1 | CurrentUiContextHostCommand
    | CurrentUiContextAccountHomeContinuationCommand | CurrentUiContextVoiceDictationCommand | CurrentUiContextPluginExecutionOriginCommand;

type CurrentUiContextSessionTitleSource = Parameters<typeof getSessionName>[0];
type CurrentUiContextMachineLabelSource = Parameters<typeof readMachineName>[0];

type CurrentUiContextFrameworkPrivacy = Readonly<{
    shareSessionSummary: boolean;
    shareFilePaths: boolean;
    shareDeviceInventory: boolean;
}>;

/**
 * Host-normalized semantic data held only by the exact mounted surface. The
 * composer receives the projection below, never these executable command
 * payloads.
 */
export type CurrentUiContextRecordRef = NonNullable<SideChatCurrentUiRouteV1['recordPin']>;

/**
 * The mounted editor's last agent edit, held by that editor with its acknowledged inverse.
 * Host-private: it names the Session whose turn made the edit so only that Side Chat offers
 * Undo, and it is never serialized into the agent-facing snapshot.
 */
export type CurrentUiContextAgentEdit = Readonly<{
    sessionId: string;
    /** `undone` keeps the edit so the person can put it back. */
    state: 'applied' | 'undone';
    /** The editor's own words for the change ("4 lines changed") and where it lives. */
    title: string;
    detail?: string;
    /** The editor's own mark; a document's without one. */
    icon?: IconName;
    undo(): Promise<CurrentUiContextAgentEditOutcome>;
    redo(): Promise<CurrentUiContextAgentEditOutcome>;
}>;
/**
 * `stale`: the person changed the record since, so the inverse would overwrite their edit.
 * `approvalRequested`: nothing changed yet; the person's approval decides. `refused` carries the failure owner's words.
 */
export type CurrentUiContextAgentEditOutcome = 'done' | 'stale' | 'unavailable' | 'approvalRequested' | Readonly<{ refused: string }>;

export type CurrentUiContextMountedEnrichment = Readonly<{
    /** `sessionId` names the Session whose turn invoked the command; host-private, never sent to the surface. */
    onActionResult?: (event: import('@happier-dev/protocol/plugins/ui').PluginUiCurrentUiActionResultV1, sessionId: string | null) => void;
    /** Exact durable record identity, host-private and scoped to the current Home. */
    recordRef?: CurrentUiContextRecordRef;
    /** Exact Home and Account that own this mounted record/surface, host-private. */
    recordScope?: ServerAccountScope;
    sessionRouteHydration?: import('@/sync/domains/session/sessionRouteHydrationState').SessionRouteHydrationState;
    selectedActionTargets?: readonly import('./currentUiContextSelection').CurrentUiSelectedActionTarget[];
    agentEdit?: CurrentUiContextAgentEdit;
    entity?: CurrentUiContextSnapshotV1['entity'];
    detail?: CurrentUiContextSnapshotV1['detail'];
    commands?: readonly Readonly<{
        title: string;
        description?: string;
        command: CurrentUiContextMountedCommand;
        actionInputKeys?: readonly string[];
        /** Foreground overlay membership is supplied by the Modal presentation owner, never serialized. */
        foreground?: Readonly<{ modalId: string | null; recordScope?: ServerAccountScope }>;
        /** Supplied by the Details workspace boundary, never serialized. */
        workspaceHosted?: true;
    }>[];
}>;

/** Host projection; the snapshot composer explicitly omits private selected identities. */
export type CurrentUiContextMountProjection = Readonly<{
    recordRef?: CurrentUiContextRecordRef;
    recordScope?: ServerAccountScope;
    sessionRouteHydration?: import('@/sync/domains/session/sessionRouteHydrationState').SessionRouteHydrationState;
    selectedActionTargets?: readonly import('./currentUiContextSelection').CurrentUiSelectedActionTarget[];
    agentEdit?: CurrentUiContextAgentEdit;
    entity?: CurrentUiContextSnapshotV1['entity'];
    detail?: CurrentUiContextSnapshotV1['detail'];
    commands: readonly CurrentUiCommandDescriptorV1[];
    revealableTargets?: NonNullable<CurrentUiContextReadResultV1['revealableTargets']>;
}>;

export type CurrentUiContextCompositionInput = Readonly<{
    route: ParameterFreeRouteProjection;
    visibleModalKind?: ModalType | null;
    /** Only the incumbent active details workspace may set this fact. */
    focusedDetailsWorkspace?: boolean;
    /** Resolved by the Settings catalog; no page identity reaches this model. */
    settings?: Readonly<{
        title: string;
        /** Marks only the host-recognized generic external plugin Settings leaf. */
        pluginSettingsPage?: boolean;
    }> | null;
    /** Resolved by the admitted plugin-page catalog; no route identity reaches this model. */
    pluginPage?: Readonly<{ label: string }> | null;
    /** The Session visibility owner confirms this route is the active client surface. */
    sessionActive?: boolean;
    /** The Session header title source for this exact focused Session route. */
    session?: CurrentUiContextSessionTitleSource | null;
    /** The machine selector confirms this route still resolves to an active machine. */
    machineActive?: boolean;
    /** The incumbent machine display projection source for this exact route. */
    machine?: CurrentUiContextMachineLabelSource | null;
    /** Provider-bound Voice disclosure facts; malformed/missing values arrive fail-closed. */
    privacy?: CurrentUiContextFrameworkPrivacy;
    /** The phone tab bar's current tab; absent where the bar is not shown (desktop and tablet open Home at the root). */
    mobileTab?: TabType | null;
    /**
     * The one exact mounted controller may contribute a descriptor-only
     * projection. Modal and workspace owners still take precedence.
     */
    mountEnrichment?: CurrentUiContextMountProjection | null;
}>;

type ActiveDetailsWorkspaceSource = Readonly<{
    activeScopeId: string | null;
    scopes: Readonly<Record<string, Readonly<{
        details: Readonly<{
            isOpen: boolean;
            focusedGroupId: string | null;
        }>;
    }>>>;
}>;

/**
 * `activeScopeId` is the incumbent AppPane owner for current pane context.
 * Do not infer a global focus from another open scope or a pane tab.
 */
export function hasActiveDetailsWorkspace(source: ActiveDetailsWorkspaceSource): boolean {
    const activeScopeId = source.activeScopeId;
    const details = activeScopeId === null ? null : source.scopes[activeScopeId]?.details ?? null;
    return details?.isOpen === true && details.focusedGroupId !== null;
}

/**
 * The focused Session selector is an opaque identity source. Keep that
 * identity inside the composer and require it to describe this route before
 * surfacing the Session framework area.
 */
export function hasCurrentSessionRoute(
    focusedSessionId: string | null,
    routeSessionId: string,
): boolean {
    return focusedSessionId !== null && routeSessionId.length > 0 && focusedSessionId === routeSessionId;
}

/** The Settings catalog resolves route matching; this reads its one active resolved node. */
export function readCurrentUiContextSettingsPage(input: Readonly<{
    tree: readonly ResolvedSettingsPageNode[];
    activePageId: SettingsPageId | null;
}>): ResolvedSettingsPageNode | null {
    if (input.activePageId === null) return null;
    for (const node of input.tree) {
        if (node.id === input.activePageId) return node;
        if (node.children) {
            const child = readCurrentUiContextSettingsPage({
                tree: node.children,
                activePageId: input.activePageId,
            });
            if (child !== null) return child;
        }
    }
    return null;
}

/**
 * Validate the final descriptor-only projection at the composition owner.
 * Malformed optional surface data is withheld; valid inventories remain
 * complete independently of their command count or serialized size.
 */
function qualifyCurrentUiContextSnapshot(
    snapshot: CurrentUiContextReadResultV1,
): CurrentUiContextReadResultV1 {
    if (CurrentUiContextReadResultV1Schema.safeParse(snapshot).success) {
        return snapshot;
    }

    const boundedSnapshot: CurrentUiContextSnapshotV1 = Object.freeze({
        navigation: Object.freeze({
            area: snapshot.navigation.area,
            screen: snapshot.navigation.screen,
            ...(snapshot.navigation.presentation === undefined
                ? {}
                : { presentation: snapshot.navigation.presentation }),
        }),
        detail: CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1,
        commands: [],
    });
    if (CurrentUiContextReadResultV1Schema.safeParse(boundedSnapshot).success) {
        return boundedSnapshot;
    }

    return Object.freeze(CurrentUiContextReadResultV1Schema.parse({
        navigation: {
            area: 'app',
            screen: 'context.incomplete',
            presentation: 'screen',
        },
        detail: CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1,
        commands: [],
    }));
}

export function composeCurrentUiContextSnapshotFromNavigation(
    navigation: CurrentUiNavigation,
    mountEnrichment?: CurrentUiContextMountProjection | null,
): CurrentUiContextReadResultV1 {
    // Rebuild descriptors at the consumer boundary so a malformed or future
    // host-private record cannot smuggle semantic command payloads into the
    // provider-facing snapshot.
    const commands: CurrentUiCommandDescriptorV1[] = mountEnrichment
        ? mountEnrichment.commands.map((command) => ({
            id: command.id,
            title: command.title,
            ...(command.description === undefined ? {} : { description: command.description }),
        }))
        : [];
    return qualifyCurrentUiContextSnapshot(Object.freeze({
        navigation: Object.freeze(navigation),
        ...(mountEnrichment?.entity === undefined ? {} : { entity: mountEnrichment.entity }),
        ...(mountEnrichment?.detail === undefined ? {} : { detail: mountEnrichment.detail }),
        commands,
        ...(mountEnrichment?.revealableTargets?.length ? {
            revealableTargets: mountEnrichment.revealableTargets.map(({ id, title, description }) => ({
                id, title, ...(description === undefined ? {} : { description }),
            })),
        } : {}),
    }));
}

function createRouteBaseline(route: ParameterFreeRouteProjection): CurrentUiContextReadResultV1 {
    return composeCurrentUiContextSnapshotFromNavigation({
        // Route structure is a privacy-safe navigation pattern, not proof of a
        // current Session or machine domain owner. Those areas are enriched
        // below only by their incumbent current selectors.
        area: 'app',
        screen: route.route || 'home',
        presentation: 'screen',
    });
}

/**
 * Session header titles can fall back to a workspace path tail. The context
 * composer may use the incumbent header projection, but it must not turn that
 * fallback into provider metadata unless file-path sharing is enabled too.
 */
function hasNonPathSessionHeaderTitle(session: CurrentUiContextSessionTitleSource): boolean {
    if (readSessionDisplayTitleField(session).value !== null) return true;
    const ownerName = readSessionOwnerMetadataView(session)?.name;
    return typeof ownerName === 'string' && ownerName.trim().length > 0;
}

function readPrivacyQualifiedSessionTitle(input: CurrentUiContextCompositionInput): string | null {
    const session = input.session;
    const privacy = input.privacy;
    if (!session || privacy?.shareSessionSummary !== true) return null;
    if (privacy.shareFilePaths !== true && !hasNonPathSessionHeaderTitle(session)) return null;

    const title = getSessionName(session);
    return privacy.shareFilePaths === true ? title : redactVoicePathLikeString(title);
}

function readPrivacyQualifiedMachineLabel(input: CurrentUiContextCompositionInput): string | null {
    if (input.privacy?.shareDeviceInventory !== true) return null;
    // Agent-facing context keeps the machine's id when it has no name, so the agent can address it.
    const machine = input.machine;
    if (!machine) return null;
    return readMachineName(machine) ?? (machine.id?.trim() || null);
}

/**
 * Composes the one current UI snapshot in priority order. The provider admits
 * mount data only after its exact controller committed; this model sees only
 * the resulting opaque descriptor projection.
 */
export function composeCurrentUiContextSnapshot(
    input: CurrentUiContextCompositionInput,
): CurrentUiContextReadResultV1 {
    if (input.visibleModalKind) {
        return composeCurrentUiContextSnapshotFromNavigation({
            area: 'modal',
            screen: input.visibleModalKind,
            presentation: 'modal',
        });
    }

    if (input.focusedDetailsWorkspace === true) {
        return composeCurrentUiContextSnapshotFromNavigation({
            area: 'workspace',
            screen: 'details',
            presentation: 'pane',
        });
    }

    const baseline = createRouteBaseline(input.route);
    if (input.route.segments[0] === 'settings' && input.settings?.title) {
        return composeCurrentUiContextSnapshotFromNavigation({
            ...baseline.navigation,
            area: 'settings',
            ...(input.settings.pluginSettingsPage === true ? { screen: 'settings.plugin_page' } : {}),
            title: input.settings.title,
        }, input.mountEnrichment);
    }

    if (input.route.segments[0] === 'plugins') {
        return composeCurrentUiContextSnapshotFromNavigation({
            area: 'plugin',
            screen: 'page',
            presentation: 'screen',
            ...(input.pluginPage?.label ? { title: input.pluginPage.label } : {}),
        }, input.mountEnrichment);
    }

    if (input.sessionActive === true && input.route.segments[0] === 'session') {
        const title = readPrivacyQualifiedSessionTitle(input);
        return composeCurrentUiContextSnapshotFromNavigation({
            ...baseline.navigation,
            area: 'session',
            ...(title === null ? {} : { title }),
        }, input.mountEnrichment);
    }

    if (input.machineActive === true && input.route.segments[0] === 'machine') {
        const title = readPrivacyQualifiedMachineLabel(input);
        return composeCurrentUiContextSnapshotFromNavigation({
            ...baseline.navigation,
            area: 'machine',
            ...(title === null ? {} : { title }),
        }, input.mountEnrichment);
    }

    if (input.route.segments.length === 0 && input.mobileTab) {
        return composeCurrentUiContextSnapshotFromNavigation({
            area: 'app',
            screen: `tab.${input.mobileTab}`,
            presentation: 'screen',
            // The name the tab bar shows for it; every consumer (the composer chip, Voice, the agent) reads a name.
            title: resolveMainAppTabFacts(input.mobileTab).label,
        }, input.mountEnrichment);
    }

    // The root page without a phone tab is Home (`SESSIONS_DESTINATION_ID`, routePath '/').
    if (input.route.segments.length === 0) {
        return composeCurrentUiContextSnapshotFromNavigation({ ...baseline.navigation, title: t('common.home') }, input.mountEnrichment);
    }

    return composeCurrentUiContextSnapshotFromNavigation(baseline.navigation, input.mountEnrichment);
}
