import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPublicLinkCard } from '@happier-dev/plugin-ui/presentation';
import { isStoredContentPublicShareActiveV1, type PublicShareCommentSettingsV1, type PublicShareLimitsUpdateV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { homeAdministrationReachPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { resolveHomeGovernanceViewState } from '@/components/settings/home/governance/homeGovernanceViewState';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import type { ShareSheetCommit, ShareSheetFooterStatus } from '@happier-dev/plugin-ui/components';
import { ShareSheetButton } from '@/components/sharing/sharePresentationHost';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { describePublicLinkExpiry, publicLinkExpiryDate } from '@/components/sharing/publicLinkExpiry';
import { DEFAULT_PUBLIC_SHARE_EXPIRY_DAYS_V1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';
import { describePublicLinkNetworkChoice, PublicLinkNetworkSwitch } from '@/components/sharing/PublicLinkNetworkChoice';
import { PublicLinkCommentControls } from '@/components/sharing/PublicLinkCommentControls';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { Icon } from '@/components/ui/icons/Icon';
import { ITEM_SUBTITLE_TEXT_METRICS, ITEM_TITLE_TEXT_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Typography } from '@/constants/Typography';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useHomeGovernanceSnapshot } from '@/hooks/home/useHomeGovernanceSnapshot';
import { Modal } from '@/modal';
import { expireServerFeaturesSnapshotForReconnect } from '@/sync/api/capabilities/serverFeaturesClient';
import { SessionAccessApiError } from '@/sync/api/session/sessionAccessApi';
import { useServerFeaturesSnapshotForServerId } from '@/sync/domains/features/featureDecisionRuntime';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionPublicLinkPublication } from '@/sync/domains/social/sessionPublicLinkPublication';
import type { SharingAuthoritySession } from '@/sync/domains/social/sessionSharingMutationAuthority';
import { t } from '@/text';
import { presentSessionAccessFailure } from '@/components/sessions/access/presentSessionAccessFailure';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { describePublicLinkAddress } from '@/components/sharing/publicLinkAddress';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

import type { ExternalSessionSharingAvailability } from '@/components/sessions/external/sharing/useExternalSessionSharingAvailability';
import { buildPublicShareApplicationUrl, resolvePublicShareApplicationBaseUrl } from '@/components/sessions/sharing/publicShareApplicationUrl';
import { useSessionPublicLinkController, type SessionPublicLinkCreateOptions } from './useSessionPublicLinkController';

const QR_SIZE_PX = 168;
/**
 * The QR renderer (Skia on native) loads only when someone asks for the code, as it did behind the
 * former publication dialog, so opening Collaboration never pays for it.
 */
const LazyQRCode = retryableLazy<React.ComponentProps<typeof import('@/components/qr/QRCode')['QRCode']>>(
    () => import('@/components/qr/QRCode').then((module) => ({ default: module.QRCode })),
);

const styles = StyleSheet.create(theme => ({
    line: { marginHorizontal: 4 },
    settings: { marginTop: theme.space.s8, gap: theme.space.s16 },
}));

const defaultExpiry = `${DEFAULT_PUBLIC_SHARE_EXPIRY_DAYS_V1}` as const;
type Expiry = typeof defaultExpiry | '30' | 'never';
type Uses = 'unlimited' | '10' | '50';

/** The choices a link starts with, and the same ones that change it later. */
const expiryChoices = () => [
    { id: defaultExpiry, label: t('session.sharing.days7') },
    { id: '30' as const, label: t('session.sharing.days30') },
    { id: 'never' as const, label: t('session.sharing.never') },
];
const usesChoices = () => [
    { id: 'unlimited' as const, label: t('session.sharing.unlimited') },
    { id: '10' as const, label: t('session.sharing.uses10') },
    { id: '50' as const, label: t('session.sharing.uses50') },
];
const readExpiry = (expiry: Expiry): number | null => expiry === 'never' ? null : publicLinkExpiryDate(Number(expiry));
const readUses = (uses: Uses): number | null => uses === 'unlimited' ? null : Number(uses);

function readOptions(expiry: Expiry, uses: Uses, isConsentRequired: boolean, networkOff: boolean,
    comments: PublicShareCommentSettingsV1 | null): SessionPublicLinkCreateOptions {
    return {
        ...(expiry === defaultExpiry ? {} : { expiresInDays: expiry === 'never' ? null : Number(expiry) }),
        ...(uses === 'unlimited' ? {} : { maxUses: Number(uses) }),
        isConsentRequired,
        ...(networkOff ? { networkOff: true } : {}),
        ...comments,
    };
}

export type PublicLinkCardPublication = Pick<SessionPublicLinkPublication, 'id' | 'expiresAt' | 'maxUses' | 'useCount' | 'isConsentRequired'>
    & Readonly<{ token?: string | null; publicUrl?: string | null; networkOff?: boolean }>;

/** Whether the link still lets a new guest in: it has neither ended nor used up its openings. */
function publicLinkOpens(publicShare: PublicLinkCardPublication | null): boolean {
    return publicShare !== null && isStoredContentPublicShareActiveV1(publicShare, Date.now())
        && (publicShare.maxUses === null || publicShare.useCount < publicShare.maxUses);
}

/** The one word for an issued link's state, in the card and on a share sheet's Link tab. */
export function describePublicLinkState(publicShare: PublicLinkCardPublication): string {
    return t(publicLinkOpens(publicShare) ? 'common.on' : 'approvals.status.expired');
}

function describePublicLinkStatus(expiresAt: number | null): string {
    return expiresAt !== null && expiresAt <= Date.now() ? t('approvals.status.expired') : describePublicLinkExpiry(expiresAt);
}

function describePublicLinkUses(publicShare: PublicLinkCardPublication): string {
    return publicShare.maxUses === null ? t('session.sharing.usageCountUnlimited', { used: publicShare.useCount })
        : t('shareSheet.publicLink.usesOfMax', { used: publicShare.useCount, max: publicShare.maxUses });
}

/** What the link grants, in plain words, then its limits unless their own controls already say them. */
function describeSessionPublicLink(publicShare: PublicLinkCardPublication, grantsLabel: string, withLimits: boolean): string {
    const limits = [
        ...(withLimits ? [describePublicLinkStatus(publicShare.expiresAt), describePublicLinkUses(publicShare)] : []),
        publicShare.isConsentRequired ? t('session.collaboration.pane.linkAsksConsent') : t('session.collaboration.pane.linkNoConsent'),
    ];
    const facts = limits.join(' · ');
    return [grantsLabel, `${facts.charAt(0).toUpperCase()}${facts.slice(1)}`].filter(Boolean).join(' ');
}

export type SessionCollaborationPublicLink = ReturnType<typeof useSessionPublicLinkController> & Readonly<{
    /** The exact Home's `sharing.public` decision. */
    enabled: boolean;
    configurationScope: ServerAccountScope;
}>;

/**
 * The one publication controller for a Collaboration pane: the access card reads whether a link
 * is on and the Share panel renders the link, from the same instance.
 *
 * It fetches nothing without the explicit `managePublicLink` capability, so an ordinary
 * collaborator neither sees publication state nor produces avoidable owner-only rejections.
 */
export function useSessionCollaborationPublicLink(input: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    session: SharingAuthoritySession | null;
    availability: ExternalSessionSharingAvailability;
    authorityCurrent?: boolean;
}>): SessionCollaborationPublicLink {
    // The canonical exact-server decision owner, like every sibling section:
    // a raw snapshot bit would be a second, fail-open reading of the same fact.
    const enabled = useFeatureEnabled('sharing.public', {
        scopeKind: 'spawn',
        serverId: input.scope.serverId,
    });
    const controller = useSessionPublicLinkController({
        scope: input.scope,
        sessionId: input.sessionId,
        session: input.session,
        availability: input.availability,
        authorityCurrent: input.authorityCurrent ?? true,
        publicLinkEnabled: enabled,
    });
    return { ...controller, enabled, configurationScope: input.scope };
}

/**
 * The public link, shown as the thing itself inside the Share panel (lab `collab` SH): the link with
 * Copy, what it grants in plain words, its expiry and uses (both change in place), then QR code,
 * New link… and Turn off (which asks first).
 *
 * A public link is an anonymous, view-only bearer capability: it is not a principal and never
 * appears as an access row. Its expiry and uses change at the same address; consent and network access
 * belong to the address, so changing those makes a new link. The bearer is known only to the client that created it;
 * a link made elsewhere says so instead of showing a URL it cannot build.
 *
 * A viewer without `managePublicLink` is told who can create a link rather than shown a blank section.
 */
export function SessionPublicLinkSection(props: Readonly<{
    link: SessionCollaborationPublicLink;
    /** The exact Session is known, so a missing capability is a fact rather than a first read. */
    hasSession: boolean;
    /** The Session's storage can be published at all (hosted, or materialized). */
    shareable: boolean;
    testID?: string;
    presentation?: 'card' | 'inline';
    publishCommit?: (footer: ShareSheetCommit | ShareSheetFooterStatus | null) => void;
}>): React.ReactElement | null {
    const { link } = props;
    if (!link.enabled) return null;
    if (!link.canManage) {
        if (!props.hasSession) return null;
        return (
            <View style={styles.line}>
                <SurfaceStateCard
                    testID="session-public-link-denied"
                    size="line"
                    kind="denied"
                    iconName="link"
                    title={t('session.collaboration.pane.linkDenied')}
                />
            </View>
        );
    }
    if (!props.shareable) return null;
    return (
        <SessionPublicLinkCard
            key={link.scopeKey}
            presentation={props.presentation}
            publishCommit={props.publishCommit}
            testID={props.testID ?? 'session-public-link-card'}
            configurationScope={link.configurationScope}
            publicShare={link.publicShare}
            serverUrl={link.shareableServerUrl}
            loading={link.loading}
            loaded={link.hasLoaded}
            failed={link.error}
            readOnly={!link.canMutate}
            pendingApproval={link.pendingApproval !== null}
            onRetry={link.reload}
            onOpenPendingApproval={link.openPendingApproval}
            preparationFailure={link.preparationFailure}
            networkPolicyLabel={link.networkPolicyLabel}
            networkConsequenceStatus={link.networkConsequenceStatus}
            onPrepareNetworkConsequence={link.prepareNetworkConsequence}
            onCreate={link.create}
            onUpdateSettings={link.updateSettings}
            onDelete={link.remove}
        />
    );
}

/**
 * The card itself, driven only by its props so every publication state renders from the one
 * controller. `readOnly` withdraws every mutation while the authority behind it is not current,
 * without hiding a link that was already issued.
 */
type PublicLinkCardFailure = ReturnType<typeof presentSessionAccessFailure>;

export function SessionPublicLinkCard(props: Readonly<{
    testID: string;
    presentation?: 'card' | 'inline';
    configurationScope?: ServerAccountScope;
    publicShare: PublicLinkCardPublication | null;
    /** Local bearer URL supplied by the creating client, never a transport projection. */
    shareUrl?: string | null;
    /** What the link gives, or that said for the comments chosen just now. */
    description?: string | ((comments: PublicShareCommentSettingsV1 | null) => string);
    grantsLabel?: string;
    preparationFailure?: PublicLinkCardFailure | null;
    networkPolicyLabel?: string | null;
    networkConsequenceStatus?: 'loading' | 'ready' | 'unavailable';
    defaultNetworkOff?: boolean;
    onPrepareNetworkConsequence?: () => Promise<unknown>;
    serverUrl: string | null;
    loading: boolean;
    /** The publication has been read at least once, so "off" is a fact. */
    loaded: boolean;
    /** The latest read failed; anything read before stays shown. */
    failed: boolean;
    readFailure?: PublicLinkCardFailure | null;
    presentFailure?: (error: unknown) => PublicLinkCardFailure;
    readOnly: boolean;
    pendingApproval: boolean;
    onRetry: () => void | Promise<void>;
    onOpenPendingApproval: () => void;
    onCreate: (options: SessionPublicLinkCreateOptions) => Promise<PublicLinkCardPublication | null>;
    onDelete: () => Promise<void>;
    /** Changes the issued link's expiry and uses at the same address. Absent, both are plain text. */
    onUpdateSettings?: (settings: PublicShareLimitsUpdateV1) => Promise<void>;
    canReplace?: boolean;
    canConfigureIsolation?: boolean;
    /** The comment settings a new link starts with; present only when this link can carry comments. */
    comments?: PublicShareCommentSettingsV1;
    unpublishedNote?: string;
    /** Settings of the issued link that change in place. */
    publishedSettings?: React.ReactNode;
    updatePreview?: Readonly<{
        testID: string;
        pending: boolean;
        canTurnNetworkOff: boolean;
        /** Settles with whether the link now shows the latest. */
        run: (networkOff: boolean) => Promise<boolean>;
    }>;
    /** How current the published copy is; `updatePreview` brings it up to date. */
    freshness?: Readonly<{ title?: string; detail?: string; behind?: boolean; testID?: string }>;
    /** What the people who open the link get. */
    guestView?: React.ReactNode;
    /** A sheet with a footer takes the first link's Create there; absent, the setup draws its own button. */
    publishCommit?: (footer: ShareSheetCommit | ShareSheetFooterStatus | null) => void;
    /** Another operation on the issued link, drawn in the card's action row. */
    linkControl?: React.ReactNode;
    /** What the owner of this link learned about it, drawn first among the card's notices. */
    notice?: React.ReactNode;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const { publicShare } = props;
    const writeClipboard = useClipboardWrite(props.configurationScope);
    const [configuring, setConfiguring] = React.useState(false);
    const [showQr, setShowQr] = React.useState(false);
    const [expiry, setExpiry] = React.useState<Expiry>(defaultExpiry);
    const [uses, setUses] = React.useState<Uses>('unlimited');
    const [consent, setConsent] = React.useState(false);
    const [networkOff, setNetworkOff] = React.useState(false);
    const [comments, setComments] = React.useState<PublicShareCommentSettingsV1 | null>(null);
    const [creating, setCreating] = React.useState(false);
    const [revoking, setRevoking] = React.useState(false);
    const [mutationFailure, setMutationFailure] = React.useState<PublicLinkCardFailure | null>(null);
    const copyFeedback = useHappierCopyFeedback();
    // One publication submission or withdrawal at a time: a second create would mint a second link and orphan the
    // first, and a second DELETE would surface its 404 after the first succeeded. The refs refuse
    // a same-tick second activation before React has committed the busy state.
    const inFlight = React.useRef(false);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const shareUrl = React.useMemo(() => props.shareUrl ?? publicShare?.publicUrl ?? (publicShare?.token
        ? buildPublicShareApplicationUrl({
            applicationBaseUrl: resolvePublicShareApplicationBaseUrl(),
            token: publicShare.token,
            serverUrl: props.serverUrl,
        })
        : null), [props.shareUrl, props.serverUrl, publicShare?.publicUrl, publicShare?.token]);
    const busy = creating || revoking;
    // The Home said publication needs setup, before the options or in answer to them, so offering them
    // could only fail. The refusal lives with this open card: a fresh open (or a Home change) asks the
    // Home once more, so a repaired Home needs no remembered flag to recover.
    const homeNotReady = useHomePublicLinksNotReady(props.canConfigureIsolation === false ? null : props.configurationScope?.serverId ?? null);
    const isolationBlocked = props.canConfigureIsolation !== false
        && (homeNotReady || mutationFailure?.code === 'public_share_isolation_unavailable');
    const setupBlocked = isolationBlocked || !!props.preparationFailure;
    const shownFailure = props.preparationFailure ?? mutationFailure ?? (homeNotReady
        ? (props.presentFailure ?? presentSessionAccessFailure)(new SessionAccessApiError('public_share_isolation_unavailable')) : null);
    const mutationsDisabled = props.readOnly || props.pendingApproval || busy;
    const creationDisabled = mutationsDisabled || setupBlocked || (!networkOff && props.networkConsequenceStatus !== undefined
        && props.networkConsequenceStatus !== 'ready');
    const configure = () => {
        // Network off chosen beside Update counts for the replacing link too.
        setNetworkOff(props.defaultNetworkOff ?? ((props.updatePreview?.canTurnNetworkOff && networkOff) || (publicShare?.networkOff ?? false)));
        setComments(props.comments ?? null);
        setConfiguring(true);
        void props.onPrepareNetworkConsequence?.().catch(() => {});
    };
    const published = publicShare !== null;
    const active = isStoredContentPublicShareActiveV1(publicShare, Date.now());
    const opens = publicLinkOpens(publicShare);
    // A sheet's Link tab is the link's setup step: an unpublished link opens on its options, with
    // nothing to cancel back to. The card keeps Create public link first.
    const inlineSetup = props.presentation === 'inline' && !published && props.loaded && !setupBlocked;
    // Seeded before paint, so the options appear with their network default and comment settings.
    React.useLayoutEffect(() => {
        if (inlineSetup) configure();
        // `configure` reads the props of the render that opened the setup; it runs once per opening.
    }, [inlineSetup]); // eslint-disable-line react-hooks/exhaustive-deps

    const submitPublication = async (operation: () => Promise<void>) => {
        if (mutationsDisabled || inFlight.current) return;
        inFlight.current = true;
        setMutationFailure(null);
        setCreating(true);
        try {
            await operation();
        } catch (error) {
            if (mounted.current) setMutationFailure((props.presentFailure ?? presentSessionAccessFailure)(error));
        } finally {
            inFlight.current = false;
            if (mounted.current) setCreating(false);
        }
    };
    const create = async () => {
        if (creationDisabled) return;
        await submitPublication(async () => {
            const options = readOptions(expiry, uses, consent, networkOff, comments);
            await props.onCreate(props.defaultNetworkOff === undefined ? options : { ...options, networkOff });
            if (mounted.current) {
                setConfiguring(false);
                setNetworkOff(false);
            }
        });
    };
    const turnOff = async () => {
        if (mutationsDisabled || inFlight.current) return;
        inFlight.current = true;
        try {
            if (!mounted.current) return;
            setMutationFailure(null);
            setRevoking(true);
            await props.onDelete();
            if (mounted.current) { setShowQr(false); setConfiguring(false); }
        } catch (error) {
            if (mounted.current) setMutationFailure((props.presentFailure ?? presentSessionAccessFailure)(error));
        } finally {
            inFlight.current = false;
            if (mounted.current) setRevoking(false);
        }
    };
    const copy = async () => {
        if (!shareUrl) return;
        const copied = await writeClipboard(shareUrl);
        if (!copied) {
            Modal.alert(t('common.error'), t('textSelection.failedToCopy'));
            return;
        }
        copyFeedback.markCopied('public-link');
    };

    const { publishCommit } = props;
    const commitsInFooter = inlineSetup && publishCommit !== undefined;
    const createLabel = t('session.sharing.createPublicLink');
    const setupNote = props.unpublishedNote ?? t('shareSheet.publicLink.nothingSharedYet');
    const latestCreate = React.useRef(create);
    latestCreate.current = create;
    React.useLayoutEffect(() => {
        if (!commitsInFooter || !publishCommit) return undefined;
        publishCommit({ label: createLabel, testID: 'session-public-link-options-create', note: setupNote,
            disabled: creationDisabled, loading: creating, onPress: () => { void latestCreate.current(); } });
        return () => publishCommit(null);
    }, [commitsInFooter, createLabel, creating, creationDisabled, publishCommit, setupNote]);
    const footerStatus = props.presentation !== 'inline' || !publicShare || !active ? null : describePublicLinkUses(publicShare);
    React.useLayoutEffect(() => {
        if (footerStatus === null || !publishCommit) return undefined;
        publishCommit({ status: footerStatus });
        return () => publishCommit(null);
    }, [footerStatus, publishCommit]);

    const inline = props.presentation === 'inline';
    const openLink = () => {
        if (shareUrl) void requestOpenExternalUrl(shareUrl, {
            serverId: props.configurationScope?.serverId,
            expectedAccountId: props.configurationScope?.accountId,
        });
    };
    const networkChoice = describePublicLinkNetworkChoice(props.networkPolicyLabel ?? undefined);
    const previewUpdate = publicShare && !props.readOnly ? props.updatePreview : undefined;
    const { onUpdateSettings } = props;
    const changeLimits = (settings: PublicShareLimitsUpdateV1) => {
        if (onUpdateSettings) void submitPublication(() => onUpdateSettings(settings));
    };
    // The title is the value the link has now. A length of time counts from the moment it is chosen, so only
    // Never can stand as the current choice; a limit that isn't one of the choices leaves none selected.
    const limitControls = publicShare && onUpdateSettings ? <>
        <SegmentedChoiceItem<Expiry> testID="session-public-link-expiry" testIDPrefix="session-public-link-expiry"
            presentation="flow" title={describePublicLinkStatus(publicShare.expiresAt)} disabled={mutationsDisabled} options={expiryChoices()}
            value={publicShare.expiresAt === null ? 'never' : null}
            onChange={next => { if (next !== 'never' || publicShare.expiresAt !== null) changeLimits({ expiresAt: readExpiry(next) }); }} />
        <SegmentedChoiceItem<Uses> testID="session-public-link-uses" testIDPrefix="session-public-link-uses"
            presentation="flow" title={describePublicLinkUses(publicShare)} disabled={mutationsDisabled} options={usesChoices()}
            value={usesChoices().find(choice => readUses(choice.id) === publicShare.maxUses)?.id ?? null}
            onChange={next => { if (readUses(next) !== publicShare.maxUses) changeLimits({ maxUses: readUses(next) }); }} />
    </> : null;
    const expiryLabelText = t('session.sharing.expiresIn');
    const expiryControl = <SegmentedTabBar<Expiry>
            role="radiogroup"
            tabs={expiryChoices()}
            activeTabId={expiry}
            onSelectTab={setExpiry}
            testIDPrefix="session-public-link-expiry"
            accessibilityLabel={expiryLabelText}
            disabled={busy}
        />;
    return (
        <HappierPublicLinkCard
            presentation={props.presentation}
            testID={props.testID}
            published={published}
            loaded={props.loaded}
            configuring={(configuring || inlineSetup) && !setupBlocked}
            shownAddress={shareUrl ? describePublicLinkAddress(shareUrl) : null}
            title={t('session.sharing.publicLink')}
            status={published && !opens ? t('approvals.status.expired') : t(opens ? 'session.collaboration.pane.linkOn' : 'session.collaboration.pane.linkOff')}
            hiddenLabel={t('session.collaboration.pane.linkHidden')}
            detail={publicShare ? describeSessionPublicLink(publicShare, opens ? props.grantsLabel ?? t('session.collaboration.pane.linkGrants') : '', !onUpdateSettings) : ''}
            description={(typeof props.description === 'function' ? props.description(comments ?? props.comments ?? null) : props.description)
                ?? t('session.sharing.publicLinkDescription')}
            expiresLabel={expiryLabelText}
            usesLabel={t('session.sharing.maxUsesLabel')}
            consentTitle={t('session.sharing.requireConsent')}
            consentDescription={t('session.sharing.requireConsentDescription')}
            replacementNote={t('session.collaboration.pane.newLinkReplaces')}
            // The footer says it beside Create.
            unpublishedNote={commitsInFooter ? undefined : props.unpublishedNote}
            unpublishedTitle={t('shareSheet.publicLink.noneYet')}
            colors={{ border: theme.colors.border.default, inset: theme.colors.surface.inset, surface: theme.colors.surface.base,
                text: theme.colors.text.primary, secondary: theme.colors.text.secondary,
                tint: theme.colors.surface.elevated, attention: theme.colors.state.warning.background, success: opens ? theme.colors.state.success.textForeground : theme.colors.text.secondary }}
            typography={{ title: { ...Typography.default('semiBold'), ...ITEM_TITLE_TEXT_METRICS.compact },
                subtitle: { ...Typography.default(), ...ITEM_SUBTITLE_TEXT_METRICS.compact },
                emphasizedSubtitle: { ...Typography.default('semiBold'), ...ITEM_SUBTITLE_TEXT_METRICS.compact },
                mono: { ...Typography.mono(), ...ITEM_SUBTITLE_TEXT_METRICS.compact },
                label: Typography.variant('label') }}
            Text={Text}
            linkMark={<Icon name={inline && published ? 'globe' : 'link'} size={15} color={theme.colors.text.secondary} />}
            statusMark={opens ? <StatusDot color={theme.colors.state.success.foreground} size={6} /> : null}
            notices={<>{props.notice}{shownFailure ? <PublicLinkFailureNotice
                scope={isolationBlocked && !props.preparationFailure ? props.configurationScope : undefined}
                failure={shownFailure}
                kind={mutationFailure ? 'error' : 'unavailable'}
            /> : null}{props.failed ? (
                <SurfaceStateCard
                    testID="session-public-link-retry"
                    size="line"
                    kind="error"
                    title={t('session.collaboration.pane.linkLoadFailed')}
                    reason={props.readFailure?.message}
                    diagnosticCode={props.readFailure?.code}
                    diagnosticDetail={props.readFailure?.diagnosticDetail}
                    action={{ label: t('common.retry'), onPress: () => { setMutationFailure(null); void props.onRetry(); } }}
                />
            ) : props.loading && !published && !props.loaded ? (
                <SurfaceStateCard testID="session-public-link-loading" size="line" kind="loading" title={t('common.loading')} />
            ) : null}
            {props.pendingApproval ? (
                <SurfaceStateCard
                    testID="session-public-link-approval"
                    size="line"
                    kind="warning"
                    title={`${t('approvals.title')} · ${t('approvals.status.open')}`}
                    action={{ label: t('approvals.title'), onPress: props.onOpenPendingApproval }}
                />
            ) : null}</>}
            copyFeedback={<CopiedPill visible={copyFeedback.isCopied('public-link')} testID="session-public-link-copy-feedback" />}
            copyControl={<>{inline ? null : <ToolbarButton
                testID="session-public-link-copy"
                label={t('common.copy')}
                icon={<Icon name="copy" size={14} color={theme.colors.text.secondary} />}
                onPress={() => { void copy(); }}
            />}{inline ? <IconButton testID="session-public-link-open" iconName="arrow-square-out" variant="plain"
                accessibilityLabel={t('common.open')} tooltip={t('common.open')} onPress={openLink} />
                : <ToolbarButton
                    testID="session-public-link-open"
                    label={t('common.open')}
                    icon={<Icon name="arrow-square-out" size={14} color={theme.colors.text.secondary} />}
                    onPress={openLink}
                />}{inline ? <ShareSheetButton testID="session-public-link-copy" label={t('common.copy')} emphasis="primary"
                leading={<Icon name="copy" size={14} color={theme.colors.button.primary.tint} />} onPress={() => { void copy(); }} /> : null}</>}
            qr={showQr && shareUrl ? (
                <React.Suspense fallback={<ActivitySpinner size="small" />}>
                    <LazyQRCode data={shareUrl} size={QR_SIZE_PX} />
                </React.Suspense>
            ) : null}
            qrControl={!shareUrl ? null : inline ? (
                <IconButton testID="session-public-link-qr" iconName="qr-code" variant="plain" selected={showQr}
                    accessibilityLabel={showQr ? t('session.collaboration.pane.hideQrCode') : t('session.collaboration.pane.qrCode')}
                    tooltip={showQr ? t('session.collaboration.pane.hideQrCode') : t('session.collaboration.pane.qrCode')}
                    onPress={() => setShowQr((current) => !current)} />
            ) : (
                <ToolbarButton
                    testID="session-public-link-qr"
                    label={showQr ? t('session.collaboration.pane.hideQrCode') : t('session.collaboration.pane.qrCode')}
                    icon={<Icon name="qr-code" size={14} color={theme.colors.text.secondary} />}
                    active={showQr}
                    onPress={() => setShowQr((current) => !current)}
                />
            )}
            newControl={setupBlocked || props.canReplace === false ? null : inline ? <TextLinkButton testID="session-public-link-new"
                label={t('session.collaboration.pane.newLink')} disabled={mutationsDisabled} onPress={configure} /> : <ToolbarButton
                testID="session-public-link-new"
                label={t('session.collaboration.pane.newLink')}
                icon={<Icon name="arrow-clockwise" size={14} color={theme.colors.text.secondary} />}
                disabled={mutationsDisabled}
                onPress={configure}
            />}
            linkControl={props.linkControl}
            freshness={props.freshness || previewUpdate ? {
                ...props.freshness, attention: props.freshness?.behind,
                mark: props.freshness?.behind ? <StatusDot color={theme.colors.state.warning.foreground} size={6} /> : undefined,
                action: previewUpdate ? <ShareSheetButton testID={previewUpdate.testID} label={t(copyFeedback.isCopied('public-link-update') ? 'shareSheet.publicLink.updated' : 'shareSheet.publicLink.updateToLatest')}
                    emphasis="secondary" leading={<Icon name={copyFeedback.isCopied('public-link-update') ? 'check' : 'arrows-clockwise'} size={14} color={theme.colors.text.secondary} />}
                    disabled={mutationsDisabled || previewUpdate.pending} loading={previewUpdate.pending}
                    onPress={() => { void previewUpdate.run(previewUpdate.canTurnNetworkOff && networkOff)
                        .then(updated => { if (updated) copyFeedback.markCopied('public-link-update'); }); }} /> : undefined,
            } : undefined}
            guestView={props.guestView}
            publishedSettings={previewUpdate?.canTurnNetworkOff || limitControls || props.publishedSettings ? <View style={styles.settings}>
                {previewUpdate?.canTurnNetworkOff ? <Item
                    title={networkChoice.title} subtitle={networkChoice.description}
                    rightElement={<PublicLinkNetworkSwitch networkOff={networkOff} onNetworkOffChange={setNetworkOff}
                        disabled={mutationsDisabled || previewUpdate.pending} />}
                /> : null}
                {limitControls}
                {props.publishedSettings}
            </View> : undefined}
            commentsControl={comments ? <PublicLinkCommentControls idPrefix="session-public-link-options" settings={comments} disabled={busy}
                onChange={change => setComments(current => ({ ...current, ...change }))} /> : undefined}
            turnOffControl={inline ? <TextLinkButton testID="session-public-link-turn-off" tone="danger"
                label={t('shareSheet.publicLink.turnOffLink')} disabled={mutationsDisabled} onPress={() => { void turnOff(); }} /> : <ToolbarButton
                testID="session-public-link-turn-off"
                label={t('session.collaboration.pane.turnOff')}
                tone="danger"
                disabled={mutationsDisabled}
                busy={revoking}
                onPress={() => { void turnOff(); }}
            />}
            createControl={setupBlocked ? null : <ShareSheetButton
                testID="session-public-link-create"
                label={t('session.sharing.createPublicLink')}
                emphasis="primary"
                disabled={mutationsDisabled}
                onPress={configure}
            />}
            expiryControl={expiryControl}
            usesControl={<SegmentedTabBar<Uses>
                role="radiogroup"
                tabs={usesChoices()}
                activeTabId={uses}
                onSelectTab={setUses}
                testIDPrefix="session-public-link-uses"
                accessibilityLabel={t('session.sharing.maxUsesLabel')}
                disabled={busy}
            />}
            networkTitle={networkChoice.title}
            networkDescription={props.networkPolicyLabel === null ? undefined : networkChoice.description}
            // A link whose content has no network consequence offers no switch for it.
            networkControl={props.networkConsequenceStatus === undefined ? undefined
                : <PublicLinkNetworkSwitch networkOff={networkOff} onNetworkOffChange={setNetworkOff} disabled={busy} />}
            consentControl={<Switch
                testID="session-public-link-consent"
                accessibilityLabel={t('session.sharing.requireConsent')}
                value={consent}
                onValueChange={setConsent}
                disabled={busy}
            />}
            cancelControl={inlineSetup ? null : <ShareSheetButton
                emphasis="secondary"
                testID="session-public-link-options-cancel"
                label={t('common.cancel')}
                disabled={busy}
                onPress={() => {
                    setConfiguring(false);
                    setNetworkOff(false);
                }}
            />}
            submitControl={commitsInFooter ? null : <ShareSheetButton
                testID="session-public-link-options-create"
                label={published ? t('session.sharing.regeneratePublicLink') : createLabel}
                // The step's one action that commits the link is its primary, inline in a sheet or not.
                emphasis="primary"
                disabled={creationDisabled}
                loading={creating}
                onPress={() => { void create(); }}
            />}
        />
    );
}

/** Only an unavailable link observes Home administration; other failures keep the same notice. */
/**
 * The Home's own word that it can't make public links yet. A ready features answer holds for the whole connection,
 * so an opened card asks once more: the owner may have set links up since.
 */
function useHomePublicLinksNotReady(serverId: string | null): boolean {
    const snapshot = useServerFeaturesSnapshotForServerId(serverId, { enabled: serverId !== null });
    const notReady = serverId !== null && snapshot.status === 'ready' && snapshot.features.capabilities.sharing.publicLinksReady === false;
    React.useEffect(() => {
        if (notReady && serverId) expireServerFeaturesSnapshotForReconnect({ serverId });
    }, [notReady, serverId]);
    return notReady;
}

function PublicLinkFailureNotice(props: Readonly<{
    scope?: ServerAccountScope;
    failure: PublicLinkCardFailure;
    /** A refused attempt is an error; a Home that can't make links yet is only unavailable. */
    kind: 'error' | 'unavailable';
}>): React.ReactElement {
    const router = useRouter();
    const { scope } = props;
    const state = resolveHomeGovernanceViewState(useHomeGovernanceSnapshot(scope));
    const canConfigure = state.kind === 'ready' && state.mutationsAvailable && state.projection.capabilities.manageHomeSettings;
    return <SurfaceStateCard
        testID="session-public-link-mutation-error"
        size="line"
        kind={props.kind}
        title={props.failure.message}
        diagnosticCode={props.failure.code}
        diagnosticDetail={props.failure.diagnosticDetail}
        action={canConfigure && scope ? {
            testID: 'session-public-link-configure',
            label: t('session.collaboration.pane.configurePublicLinks'),
            onPress: () => router.push(homeAdministrationReachPath(scope.serverId)),
        } : undefined}
    />;
}
