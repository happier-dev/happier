import React from 'react';
import { Platform } from 'react-native';
import { AtmosphereSurfaceFrame } from '@/components/atmosphere/AtmosphereSurfaceFrame';
import { useNewSessionFloatingComposer } from '@/components/sessions/new/navigation/useNewSessionFloatingComposer';
import { useComposerKeepsFocusAfterSend } from '@/components/sessions/agentInput/hooks/useComposerKeepsFocusAfterSend';
import { focusNewSessionComposerWhenPresented } from '@/components/sessions/new/navigation/newSessionComposerFocus';
import { StoredPluginUiNewSessionSeedOriginV1Schema } from '@happier-dev/protocol/plugins/ui';
import { ProjectSetupDraftFootnote, ProjectSetupDraftHeader } from '@/components/projects/projectSetup/ProjectSetupReturn';
import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';

import { NewSessionSimplePanel } from '@/components/sessions/new/components/NewSessionSimplePanel';
import { NewSessionComposerLookButton } from '@/components/sessions/new/components/NewSessionComposerLookButton';
import { LookChip, type LookTarget } from '@/components/atmosphere/look/LookChip';
import { NewSessionComposerCard } from '@/components/sessions/new/components/NewSessionComposerCard';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { NewSessionWebDismissal } from '@/components/sessions/new/components/NewSessionWebDismissal';
import { NewBotDraftHeader } from '@/components/sessions/bots/NewBotDraftHeader';
import { AllBotsAction } from '@/components/sessions/bots/draft/AllBotsAction';
import { BotDraftFootLine } from '@/components/sessions/bots/draft/BotDraftFootLine';
import { useNewSessionMissing } from '@/components/sessions/new/missing/useNewSessionMissing';
import { botDraftCardNotice } from '@/components/sessions/bots/draft/BotDraftNeedsStrip';
import type { NewSessionBotCreationModel } from '@/components/sessions/new/hooks/newSessionScreenModelTypes';
import { NewSessionLaunchSurface } from '@/components/sessions/new/components/NewSessionLaunchSurface';
import { useNewSessionScreenModel, type NewSessionStatusTrailingActions, type NewSessionPageOwnedDelete } from '@/components/sessions/new/hooks/useNewSessionScreenModel';
import { useNewSessionDraftPresentation } from '@/components/sessions/new/hooks/useNewSessionDraftPresentation';
import { createNewSessionComposerDocumentOwner } from '@/components/sessions/composer/newSessionComposerDocumentOwner';
import { NewSessionDraftIntro } from '@/components/sessions/new/components/NewSessionDraftIntro';
import { withDraftIntroPresentation } from '@/components/sessions/new/newSessionDraftIntroPresentation';
import type { ExactTurnAutomationPrefill } from '@/components/automations/sessionLifecycle/exactTurnAutomationPrefill';
import { NewSessionScreenPortalScope } from '@/components/sessions/new/navigation/newSessionContainedModalScreen';
import {
    resolveNewSessionDraftRouteIdentity,
    resolveNewSessionDraftRouteScope,
} from '@/components/sessions/new/navigation/newSessionDraftRouteIdentity';
import {
    useNewSessionEmbeddedHost,
    useNewSessionHostCreationProfile,
    useNewSessionHostNavigation,
    useNewSessionHostParams,
    type NewSessionCreationProfile,
} from '@/components/sessions/new/navigation/newSessionHost';
import { useNewSessionPanelPropsForCreationProfile } from '@/components/sessions/new/modules/newSessionCreationProfile';
import { useResolveNewSessionOrdinaryEntryRoute } from '@/components/sessions/new/navigation/newSessionOrdinaryEntryRoute';
import { isNewSessionDraftLaunchOperationInCustody } from '@/components/sessions/new/modules/newSessionDraftLaunchCustody';
import { NewSessionDraftComposerActions } from '@/components/sessions/drafts/NewSessionDraftComposerActions';
import { buildSessionDraftSyncStatusBadge } from '@/components/sessions/drafts/sessionDraftStatusPresentation';
import {
    SessionDraftConflictResolution,
    useSessionDraftConflictComposerBanner,
} from '@/components/sessions/drafts/SessionDraftConflictResolution';
import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import type { AgentInputStatusBadge } from '@/components/sessions/agentInput/agentInputContracts';
import { useActionOperationByRequestId } from '@/sync/domains/actionOperations/useActionOperations';
import {
    clearOrdinaryNewSessionDraftIdExact,
    rememberOrdinaryNewSessionDraftId,
    useOrdinaryNewSessionDraftId,
} from '@/sync/domains/state/newSessionTargetUiState';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { RetainedActivity } from '@/components/ui/presentation/RetainedActivity';
import { useAccountInventoryDemand, useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useSetting } from '@/sync/store/hooks';
import {
    ServerCredentialAccountScopeBindingProvider,
    useServerCredentialAccountScopeBinding,
    useServerCredentialAccountScopeBindings,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { DestinationBodyLoading } from '@/components/appShell/workspace/DestinationBodyLoading';
import { SessionDraftHydrationBoundary } from '@/components/sessions/drafts/SessionDraftHydrationBoundary';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useNewSessionAfterFirstPaint } from '@/components/sessions/new/hooks/screenModel/newSessionPostPaint';

const NewSessionWizard = retryableLazy(async () => ({
    default: (await import('./components/NewSessionWizard')).NewSessionWizard,
}));

/**
 * How the New Session surface is presented. `screen` is the `/new` route (the panel or the
 * wizard, with its own chrome). `embedded` is the same surface inside another page (Home): only
 * the composer, at the page's column width, with the host owning params and draft identity
 * (`NewSessionEmbeddedHostProvider`).
 */
export type NewSessionScreenPresentation = 'screen' | 'embedded';

const EMPTY_BINDING_SERVER_IDS: readonly string[] = Object.freeze([]);
const EMPTY_STATUS_BADGES: ReadonlyArray<AgentInputStatusBadge> = Object.freeze([]);
const NEW_SESSION_INVENTORY_DEMAND = Object.freeze(['sessions', 'machines', 'projectRows'] as const);

const NewSessionScreenInner = React.memo(function NewSessionScreenInner(props: Readonly<{
    presentation: NewSessionScreenPresentation;
    composerTopContent?: React.ReactNode;
    draftConflict?: boolean;
    composerBottomContent?: React.ReactNode;
    /** The draft's own first screen (a seeded intro), drawn above the composer. */
    intro?: React.ReactNode;
    draftId: string;
    draftOrigin?: 'ordinary' | null;
    statusBadges?: ReadonlyArray<AgentInputStatusBadge>;
    renderStatusTrailingActions?: NewSessionStatusTrailingActions;
    pageOwnedDelete?: NewSessionPageOwnedDelete;
    onStartAnother?: () => void;
    launchHandOffRef?: React.MutableRefObject<(() => void) | null>;
    automationExactTurnRetarget?: ExactTurnAutomationPrefill | null;
    fixedDirectoryIntent?: SessionDirectoryIntentV1;
    inputPlaceholder?: string;
    composerControlPreset?: 'full' | 'compact';
}>) {
    const model = useNewSessionScreenModel(props);
    const missing = useNewSessionMissing(model);
    // A host that fixes part of the creation (the embed's new chat) narrows this same composer.
    const creationProfile = useNewSessionHostCreationProfile();
    const simpleProps = model.variant === 'simple' ? model.simpleProps : null;
    const inputPlaceholder = model.taskInputPlaceholder ?? props.inputPlaceholder;
    // An embedding page's placeholder rides the composer's own input; the props keep their identity. A Bot draft
    // keeps its own identity (name, face, picker) wherever it opens, embedded or on its route.
    const botCreation = model.botCreation;
    const isEmbeddedPresentation = props.presentation === 'embedded';
    const intro = props.intro;
    const composerAdditions = React.useMemo(() => inputPlaceholder || missing ? {
        ...(inputPlaceholder ? { inputPlaceholder } : {}),
        ...(missing ? { composerCardNotice: missing } : {}),
    } : null, [inputPlaceholder, missing]);
    const resolvedSimplePanelProps = React.useMemo(
        () => {
            if (!simpleProps) return null;
            const panelProps = composerAdditions ? { ...simpleProps, ...composerAdditions } : simpleProps;
            const presentedProps = withBotDraftPresentation(panelProps, botCreation);
            return isEmbeddedPresentation ? withDraftIntroPresentation(presentedProps, intro) : presentedProps;
        },
        [botCreation, composerAdditions, intro, isEmbeddedPresentation, simpleProps],
    );

    if (model.variant === 'simple') {
        return (
            <NewSessionLaunchSurface
                temporaryComputerLaunch={model.temporaryComputerLaunch}
                presentation={props.presentation}
            >
                {isEmbeddedPresentation
                    // On web, /new is the dock: a seeded draft's first screen stands inside the card's frosted top content.
                    ? <NewSessionEmbeddedComposerCard
                        panelProps={resolvedSimplePanelProps ?? model.simpleProps}
                        creationProfile={creationProfile}
                        controlPreset={props.composerControlPreset} />
                    : <NewSessionSimplePanel {...(resolvedSimplePanelProps ?? model.simpleProps)} intro={intro} />}
            </NewSessionLaunchSurface>
        );
    }

    // The wizard's layout settings (Settings → Sessions → Wizard layout) ride with its sections.
    const { layout, sectionPresentation, useColumnLayout, profiles, agent, machine, footer } = model.wizardProps;
    // The web route card has no header, so the wizard brings its own way out (a Home embed never shows the wizard).
    const wizardWithDismissal = (wizard: React.ReactElement) => (
        Platform.OS === 'web' && props.presentation === 'screen'
            ? <NewSessionWebDismissal>{wizard}</NewSessionWebDismissal>
            : wizard
    );

    return (
        <NewSessionLaunchSurface
            temporaryComputerLaunch={model.temporaryComputerLaunch}
            presentation={props.presentation}
        >
            <React.Suspense fallback={wizardWithDismissal(<DestinationBodyLoading />)}>
                {wizardWithDismissal(
                    <NewSessionWizard
                        popoverBoundaryRef={model.popoverBoundaryRef}
                        layout={layout}
                        sectionPresentation={sectionPresentation}
                        useColumnLayout={useColumnLayout}
                        profiles={profiles}
                        agent={agent}
                        machine={machine}
                        footer={withDraftIntroPresentation(
                            composerAdditions ? { ...footer, ...composerAdditions } : footer,
                            intro,
                        )}
                    />,
                )}
            </React.Suspense>
        </NewSessionLaunchSurface>
    );
});

/**
 * A Bot draft (lab `b-new`) is the ordinary composer under its own identity: the name-as-title header
 * above the card, carrying the draft's actions on its name line, and a placeholder that asks what it should
 * look after. Everything else is unchanged.
 */
function withBotDraftPresentation(
    panelProps: React.ComponentProps<typeof NewSessionSimplePanel>,
    botCreation: NewSessionBotCreationModel | undefined,
): React.ComponentProps<typeof NewSessionSimplePanel> {
    if (!botCreation) return panelProps;
    const cardNotice = botDraftCardNotice(botCreation);
    return {
        ...panelProps,
        inputPlaceholder: t('bots.create.placeholder'),
        renderComposerHeader: (actions) => <NewBotDraftHeader botCreation={botCreation} actions={<><AllBotsAction />{actions}</>} />,
        ...(botCreation.template && !botCreation.start?.canAttemptOfflinePreparation ? { firstMessageRequiresSession: true } : {}),
        ...(cardNotice ? { composerCardNotice: cardNotice } : {}),
        ...(botCreation.template || botCreation.instructions ? {
            composerBottomContent: <>
                <BotDraftFootLine instructions={botCreation.instructions} template={botCreation.template} upkeep={botCreation.upkeep} />
                {panelProps.composerBottomContent}
            </>,
        } : {}),
    };
}

function NewSessionEmbeddedComposerCard(props: Readonly<{
    panelProps: React.ComponentProps<typeof NewSessionSimplePanel>;
    creationProfile: NewSessionCreationProfile | undefined;
    controlPreset: 'full' | 'compact' | undefined;
}>) {
    const panelProps = useNewSessionPanelPropsForCreationProfile(props.panelProps, props.creationProfile);
    return (
        <NewSessionComposerCard
            panelProps={panelProps}
            layout="embedded"
            {...(props.controlPreset ? { controlPreset: props.controlPreset } : {})}
            {...(props.creationProfile ? {
                attachments: props.creationProfile.attachments !== false,
                engineControls: props.creationProfile.engineControls,
                voiceAffordance: 'none' as const,
            } : {})}
        />
    );
}

const NEW_SESSION_LOOK_TARGET: LookTarget = { surface: 'new-session' };

function NewSessionContent(props: Readonly<{
    presentation: NewSessionScreenPresentation;
    composerTopContent?: React.ReactNode;
    draftConflict?: boolean;
    composerBottomContent?: React.ReactNode;
    /** The draft's own first screen (a seeded intro), drawn above the composer. */
    intro?: React.ReactNode;
    draftId: string;
    draftOrigin?: 'ordinary' | null;
    statusBadges?: ReadonlyArray<AgentInputStatusBadge>;
    renderStatusTrailingActions?: NewSessionStatusTrailingActions;
    pageOwnedDelete?: NewSessionPageOwnedDelete;
    onStartAnother?: () => void;
    launchHandOffRef?: React.MutableRefObject<(() => void) | null>;
    automationExactTurnRetarget?: ExactTurnAutomationPrefill | null;
    fixedDirectoryIntent?: SessionDirectoryIntentV1;
    inputPlaceholder?: string;
    composerControlPreset?: 'full' | 'compact';
}>) {
    // With no route card around it, the floating composer seats Look in its own status row, beside Start
    // another and Delete draft, instead of in the window's corner. A bottom-anchored row sits on the band's
    // solid ground, so Look is one of its quiet icons there; the centred desktop row floats over the live
    // picture and keeps the glass chip.
    const floatingComposer = useNewSessionFloatingComposer(props.presentation);
    const presented = useLayoutPresentationActive();
    const embeddedHost = useNewSessionEmbeddedHost();
    const renderDraftActions = props.renderStatusTrailingActions;
    const hostActions = embeddedHost?.statusTrailingActions;
    // Keep the composer mounted and its local draft state intact while hidden,
    // suspending live store subscriptions and effects via React.Activity when
    // a web surface without dock-owned document retirement (e.g., Home tab behind
    // /reviews, /discussions, /machines, or a background /new tab) is not presented.
    // Docked hosts own their own suspension/retirement lifecycle via `documentActive`,
    // and native stack routes stay visible for swipe-back gestures.
    const supportsActivityHiding = embeddedHost?.documentActive === undefined && Platform.OS === 'web';
    const shouldHideActivity = supportsActivityHiding && !presented;
    const [activityHidden, setActivityHidden] = React.useState(shouldHideActivity);
    if (!shouldHideActivity && activityHidden) {
        setActivityHidden(false);
    }
    React.useEffect(() => {
        if (shouldHideActivity) {
            setActivityHidden(true);
        }
    }, [shouldHideActivity]);
    const renderStatusTrailingActions = React.useMemo(() => (
        embeddedHost?.pageOwned ? undefined : floatingComposer || hostActions
            ? (state: Parameters<NewSessionStatusTrailingActions>[0]) => (
                <>
                    {renderDraftActions?.(state)}
                    {!floatingComposer ? null : state.shouldBottomAnchor
                        ? <NewSessionComposerLookButton target={NEW_SESSION_LOOK_TARGET} testID="new-session-look" />
                        : <LookChip target={NEW_SESSION_LOOK_TARGET} testID="new-session-look" />}
                    {hostActions}
                </>
            )
            : renderDraftActions
    ), [embeddedHost?.pageOwned, floatingComposer, hostActions, renderDraftActions]);

    const body = props.presentation === 'screen' ? (
        <AtmosphereSurfaceFrame surface="new-session" showLook={!floatingComposer}>
            <NewSessionScreenInner {...props} renderStatusTrailingActions={renderStatusTrailingActions} />
        </AtmosphereSurfaceFrame>
    ) : (
        <NewSessionScreenInner {...props} renderStatusTrailingActions={renderStatusTrailingActions} />
    );

    return (
        <NewSessionScreenPortalScope presentation={props.presentation}>
            {supportsActivityHiding ? (
                <RetainedActivity visible={!activityHidden}>
                    {body}
                </RetainedActivity>
            ) : body}
        </NewSessionScreenPortalScope>
    );
}

/**
 * The one New Session surface: its draft identity, the ordinary-entry pointer, draft status and
 * actions, and the authoring model behind them. The `/new` route and Home both render it; the
 * host seam (`newSessionHost`) decides where its params live and how a draft change navigates.
 */
type NewSessionScreenProps = Readonly<{
    presentation: NewSessionScreenPresentation;
    automationExactTurnRetarget?: ExactTurnAutomationPrefill | null;
    /**
     * A host that decides where the session lives (the embed's new chat passes `{kind:'managed'}`).
     * The folder and checkout controls then render nothing; see `useNewSessionMachinePathState`.
     */
    fixedDirectoryIntent?: SessionDirectoryIntentV1;
    /** An embedding page's own question for the empty composer ("Ask about edge-1…"). */
    inputPlaceholder?: string;
    /** `compact`: an embedding page's ask box keeps only machine and model (see `AgentInput`). */
    composerControlPreset?: 'full' | 'compact';
    /** Lets an embedding field retain its seat until the hydrated editor is committed. */
    onDraftPresented?: (draftId: string) => void;
}>;

export function NewSessionScreen(props: NewSessionScreenProps) {
    const { draftId: routeDraftId, draftServerId, draftAccountId } = useNewSessionHostParams<{
        draftId?: string;
        draftServerId?: string;
        draftAccountId?: string;
    }>();
    const presented = useLayoutPresentationActive();
    const inventoryDemanded = useNewSessionAfterFirstPaint(presented);
    // New Session picks a Machine, a Project and a recent Session folder: a launch to it reads them after initial paint.
    useAccountInventoryDemand(NEW_SESSION_INVENTORY_DEMAND, inventoryDemanded);
    const activeDraftScope = useActiveServerAccountScope();
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const creationProfile = useNewSessionHostCreationProfile();
    const requestedDraftScopeState = useServerCredentialAccountScopeBinding(draftServerId);
    const requestedDraftScopeResolution = requestedDraftScopeState.resolution;
    const draftScope = resolveNewSessionDraftRouteScope({
        activeScope: activeDraftScope,
        hostScope: creationProfile?.draftScope,
        draftServerId,
        draftAccountId,
        requestedScopeResolution: requestedDraftScopeResolution,
    });
    const bindingServerId = draftScope && !areServerAccountScopesEqual(activeLifetime?.scope, draftScope)
        ? draftScope.serverId
        : null;
    const bindingServerIds = React.useMemo(() => bindingServerId ? [bindingServerId] : EMPTY_BINDING_SERVER_IDS, [bindingServerId]);
    const requestedDraftScopeBindings = useServerCredentialAccountScopeBindings(bindingServerIds);
    const requestedDraftScopeBinding = bindingServerId !== null && draftScope
        ? [...requestedDraftScopeBindings.values()].find((binding) => (
            areServerAccountScopesEqual(binding.scope, draftScope)
        )) ?? null
        : null;
    const lifetime = draftScope && areServerAccountScopesEqual(activeLifetime?.scope, draftScope)
        ? activeLifetime
        : requestedDraftScopeBinding;
    const entryMode = useSetting('newSessionDraftEntryMode');
    const ordinaryEntryDraftId = useOrdinaryNewSessionDraftId(draftScope);
    // Validation uses the existing route owner; allocation belongs to Ready,
    // after the remembered draft's exact read has established whether it exists.
    const routeIdentity = resolveNewSessionDraftRouteIdentity({ routeDraftId, createDraftId: () => '' });
    const explicitDraftId = routeIdentity.shouldWriteRouteParam ? null : routeIdentity.draftId;
    const requestRef = React.useRef<{
        lifetime: ServerAccountScopeLifetime | null;
        routeDraftId: string | null;
        assignedDraftId: string | null;
        addresses: readonly Readonly<{ kind: 'newSession'; draftId: string }>[];
    } | null>(null);
    let request = requestRef.current;
    if (!request || request.lifetime !== lifetime || (
        request.routeDraftId !== explicitDraftId && (explicitDraftId === null || request.assignedDraftId !== explicitDraftId)
    )) {
        const requestedDraftId = explicitDraftId ?? (entryMode === 'resumePrevious'
            ? ordinaryEntryDraftId
            : null);
        request = { lifetime, routeDraftId: explicitDraftId, assignedDraftId: null,
            addresses: requestedDraftId ? [{ kind: 'newSession', draftId: requestedDraftId }] : [] };
    }
    // Writing this surface's allocated id into its host does not turn a fresh
    // request into another hydration barrier and remount its consumed seed.
    const admissionRequest = request;
    React.useLayoutEffect(() => {
        admissionRequest.routeDraftId = explicitDraftId;
        requestRef.current = admissionRequest;
    }, [admissionRequest, explicitDraftId]);
    const onDraftIdentityResolved = React.useCallback((draftId: string) => {
        admissionRequest.assignedDraftId = draftId;
    }, [admissionRequest]);
    const fallback = props.presentation === 'embedded' ? (
        <GlassSurface testID="new-session-draft-loading" finishRole="composer">
            <ItemLoadStateRows state={{ kind: 'loading' }} rows={2} lines={1} accessibilityLabel={t('common.loading')} />
        </GlassSurface>
    ) : <DestinationBodyLoading routeServerId={draftScope?.serverId ?? draftServerId ?? null} />;
    // The route names its draft's Account. While that Account is still resolving, an editor
    // would stand in for the stored draft with empty text and take keys before the text arrives.
    if (draftScope === null && requestedDraftScopeResolution.kind === 'resolving') return fallback;
    // The screen model below reads the same route Account; it shares this one resolution
    // instead of starting its own, so its first editor already belongs to the stored draft.
    return <ServerCredentialAccountScopeBindingProvider serverId={draftServerId ?? null} state={requestedDraftScopeState}>
        <SessionDraftHydrationBoundary addresses={admissionRequest.addresses} lifetime={lifetime}
            localScope={creationProfile?.draftHydration === 'local' ? draftScope : undefined}
            fallback={fallback}>
            <NewSessionScreenReady {...props} draftScope={draftScope} onDraftIdentityResolved={onDraftIdentityResolved} />
        </SessionDraftHydrationBoundary>
    </ServerCredentialAccountScopeBindingProvider>;
}

function NewSessionScreenReady(props: NewSessionScreenProps & Readonly<{
    draftScope: ServerAccountScope | null;
    onDraftIdentityResolved: (draftId: string) => void;
}>) {
    const { router, openDraft } = useNewSessionHostNavigation();
    const { draftId: routeDraftId, draftOrigin } = useNewSessionHostParams<{
        draftId?: string;
        draftOrigin?: string;
    }>();
    const { draftScope, onDraftIdentityResolved } = props;
    const resolveOrdinaryEntry = useResolveNewSessionOrdinaryEntryRoute(draftScope);
    const draftIdentity = React.useMemo(() => {
        const explicitIdentity = resolveNewSessionDraftRouteIdentity({ routeDraftId });
        if (!explicitIdentity.shouldWriteRouteParam) {
            return {
                draftId: explicitIdentity.draftId,
                draftOrigin: draftOrigin === 'ordinary' ? 'ordinary' as const : null,
                shouldWriteRouteParam: false,
            };
        }
        const ordinaryEntry = resolveOrdinaryEntry();
        return {
            draftId: ordinaryEntry.draftId,
            draftOrigin: ordinaryEntry.draftOrigin,
            shouldWriteRouteParam: true,
        };
    }, [draftOrigin, resolveOrdinaryEntry, routeDraftId]);
    const { onDraftPresented } = props;
    // Child effects register the focus target before the embedding field retires.
    React.useEffect(() => {
        onDraftPresented?.(draftIdentity.draftId);
    }, [draftIdentity.draftId, onDraftPresented]);
    const committedDraftIdRef = React.useRef(draftIdentity.draftId);
    React.useLayoutEffect(() => {
        committedDraftIdRef.current = draftIdentity.draftId;
        onDraftIdentityResolved(draftIdentity.draftId);
    }, [draftIdentity.draftId, onDraftIdentityResolved]);
    React.useEffect(() => {
        if (!draftIdentity.shouldWriteRouteParam) return;
        router.setParams({ draftId: draftIdentity.draftId, draftOrigin: draftIdentity.draftOrigin ?? undefined });
    }, [draftIdentity.draftId, draftIdentity.draftOrigin, draftIdentity.shouldWriteRouteParam, router]);
    const draftAddress = React.useMemo(() => ({
        kind: 'newSession' as const,
        draftId: draftIdentity.draftId,
    }), [draftIdentity.draftId]);
    const exactDraft = useNewSessionDraftPresentation(draftScope, draftIdentity.draftId);
    React.useEffect(() => {
        if (!draftScope || draftIdentity.draftOrigin !== 'ordinary' || exactDraft?.materialized !== true) return;
        rememberOrdinaryNewSessionDraftId(draftScope, draftIdentity.draftId);
    }, [draftScope, draftIdentity.draftId, draftIdentity.draftOrigin, exactDraft?.materialized]);
    const launchUserAttemptId = exactDraft?.launchUserAttemptId ?? null;
    const launchOperation = useActionOperationByRequestId(
        launchUserAttemptId,
        draftScope?.serverId ?? null,
        draftScope?.accountId ?? null,
        { includeUnavailable: false },
    );
    const launchInCustody = Boolean(draftScope && isNewSessionDraftLaunchOperationInCustody({
        accountId: draftScope.accountId,
        launchUserAttemptId,
        operation: launchOperation,
    }));
    const launchHandOffRef = React.useRef<(() => void) | null>(null);
    const focusNextDraftRef = React.useRef(false);
    const keepFocusAfterSend = useComposerKeepsFocusAfterSend();
    const openAnother = useEventCallback((focus: boolean) => {
        // The launch in flight, if any, was asked for: it keeps running behind the new draft.
        launchHandOffRef.current?.();
        focusNextDraftRef.current = focus;
        openDraft(resolveOrdinaryEntry({ forceFresh: true }));
    });
    // Pressing Start another is asking to write the next one. After a Send, the next draft takes the keyboard only
    // when the composer's pin keeps it across sends, as a Session's composer does.
    const startAnother = useEventCallback(() => openAnother(true));
    const closePageOwned = useNewSessionEmbeddedHost()?.onClosePageOwned;
    const startAnotherAfterSend = useEventCallback(() => {
        if (!closePageOwned) return openAnother(keepFocusAfterSend);
        // A field that belongs to a page has done its work: the page itself shows the Session that started.
        launchHandOffRef.current?.();
        closePageOwned();
    });
    React.useEffect(() => {
        if (!focusNextDraftRef.current) return;
        focusNextDraftRef.current = false;
        return focusNewSessionComposerWhenPresented(draftIdentity.draftId);
    }, [draftIdentity.draftId]);
    const deleteDraft = useEventCallback(async (draftAction: Parameters<NewSessionStatusTrailingActions>[0]['draftAction']) => {
        const deleted = await draftAction.deleteDraft();
        if (!deleted || !draftScope || !draftAction.isCurrent()) return;
        clearOrdinaryNewSessionDraftIdExact(draftScope, draftIdentity.draftId);
        if (committedDraftIdRef.current === draftIdentity.draftId) {
            if (closePageOwned) closePageOwned();
            else openDraft(resolveOrdinaryEntry({ forceFresh: true }));
        }
    });

    const draftConflictBanner = useSessionDraftConflictComposerBanner(exactDraft?.conflict ?? null);
    const draftSyncStatusBadge = React.useMemo(
        () => buildSessionDraftSyncStatusBadge(exactDraft?.badgeStatus ?? null),
        [exactDraft?.badgeStatus],
    );
    const hostExplainsDraft = useNewSessionEmbeddedHost()?.explainsDraft === true;
    const authoringOriginValue = hostExplainsDraft ? undefined : exactDraft?.authoringOrigin;
    const authoringOriginCacheRef = React.useRef<{ value: unknown; key: string | null }>({ value: undefined, key: null });
    let authoringOriginKey: string | null;
    if (authoringOriginValue === undefined) {
        authoringOriginKey = null;
    } else if (authoringOriginCacheRef.current.value === authoringOriginValue) {
        authoringOriginKey = authoringOriginCacheRef.current.key;
    } else {
        authoringOriginKey = JSON.stringify(authoringOriginValue);
        authoringOriginCacheRef.current = { value: authoringOriginValue, key: authoringOriginKey };
    }
    // The draft's Project origin keeps its identity until its stored value changes.
    const authoringOrigin = React.useMemo(() => {
        if (authoringOriginValue === undefined) return null;
        const parsed = StoredPluginUiNewSessionSeedOriginV1Schema.safeParse(authoringOriginValue);
        return parsed.success ? parsed.data : null;
    }, [authoringOriginKey]); // eslint-disable-line react-hooks/exhaustive-deps
    const composerTopContent = React.useMemo(() => (
        draftScope && exactDraft?.materialized === true && exactDraft.conflict && !draftConflictBanner.collapsed ? (
            <ComposerAuxiliaryFrame>
                <SessionDraftConflictResolution
                    scope={draftScope}
                    address={draftAddress}
                    conflict={exactDraft.conflict}
                    onHide={draftConflictBanner.hide}
                />
            </ComposerAuxiliaryFrame>
        ) : authoringOrigin ? (
            <ProjectSetupDraftHeader origin={authoringOrigin} />
        ) : null
    ), [authoringOrigin, draftAddress, draftConflictBanner.collapsed, draftConflictBanner.hide, draftScope, exactDraft?.conflict, exactDraft?.materialized]);
    // A seeded Project draft says where it will author and that nothing starts before Send (lab `s-setup` ENTRY).
    const composerBottomContent = React.useMemo(
        () => (authoringOrigin ? <ProjectSetupDraftFootnote origin={authoringOrigin} launching={launchInCustody} /> : null),
        [authoringOrigin, launchInCustody],
    );
    const statusBadges = React.useMemo(() => {
        if (!draftSyncStatusBadge && !draftConflictBanner.statusBadge) return EMPTY_STATUS_BADGES;
        return [
            ...(draftSyncStatusBadge ? [draftSyncStatusBadge] : []),
            ...(draftConflictBanner.statusBadge ? [draftConflictBanner.statusBadge] : []),
        ];
    }, [draftConflictBanner.statusBadge, draftSyncStatusBadge]);
    // A seeded draft opens on its own first screen (Create a pet); a suggestion fills the composer and never sends.
    const introFact = exactDraft?.intro;
    const fillSuggestion = React.useCallback((text: string) => {
        if (!draftScope) return;
        const owner = createNewSessionComposerDocumentOwner({ scope: draftScope, ref: { kind: 'newSession', instanceId: draftIdentity.draftId } });
        owner.replaceDocument({ ...owner.read().document, text, structuredInputMentions: [] });
    }, [draftScope, draftIdentity.draftId]);
    const intro = React.useMemo(() => introFact ? <NewSessionDraftIntro intro={introFact} onSuggestion={fillSuggestion} /> : null,
        [introFact, fillSuggestion]);
    const hostCreationProfile = useNewSessionHostCreationProfile();
    // A host's new chat is its one draft: there is no other to open.
    const showDraftActions = Boolean(draftScope && exactDraft?.materialized === true && !hostCreationProfile);
    // An empty composer opened from an item asks about that item; an embedding page's own question wins.
    const subjectLabel = exactDraft?.subjectLabel ?? null;
    const inputPlaceholder = props.inputPlaceholder
        ?? (subjectLabel ? t('newSession.seededInputPlaceholder', { subject: subjectLabel }) : undefined);
    // Start another stays available mid-launch: the launch outlives this draft's screen.
    // Delete waits for the whole launch, including before the daemon publishes custody.
    const renderStatusTrailingActions = React.useMemo<NewSessionStatusTrailingActions | undefined>(() => (
        showDraftActions
            ? (state) => (
                <NewSessionDraftComposerActions
                    deleteDisabled={launchInCustody || state.isCreating}
                    onStartAnother={startAnother}
                    onDelete={() => deleteDraft(state.draftAction)}
                />
            )
            : undefined
    ), [deleteDraft, launchInCustody, showDraftActions, startAnother]);

    const pageOwnedDelete = React.useMemo(() => closePageOwned && showDraftActions
        ? { disabled: launchInCustody, run: deleteDraft } : undefined,
    [closePageOwned, deleteDraft, launchInCustody, showDraftActions]);

    return (
        <NewSessionContent
            // The model and its Composer custody are initialized for one exact draft.
            key={draftIdentity.draftId}
            presentation={props.presentation}
            composerTopContent={composerTopContent}
            draftConflict={Boolean(exactDraft?.conflict)}
            composerBottomContent={composerBottomContent}
            intro={intro}
            draftId={draftIdentity.draftId}
            draftOrigin={draftIdentity.draftOrigin}
            statusBadges={statusBadges}
            pageOwnedDelete={pageOwnedDelete}
            renderStatusTrailingActions={renderStatusTrailingActions}
            onStartAnother={startAnotherAfterSend}
            launchHandOffRef={launchHandOffRef}
            automationExactTurnRetarget={props.automationExactTurnRetarget ?? null}
            fixedDirectoryIntent={props.fixedDirectoryIntent}
            inputPlaceholder={inputPlaceholder}
            composerControlPreset={props.composerControlPreset}
        />
    );
}
