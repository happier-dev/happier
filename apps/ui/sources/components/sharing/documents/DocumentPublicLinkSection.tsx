import { artifactAnonymousPublicCopyKindV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
const LOCALE_DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
});
const FROZEN_TIME_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({ month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierShareSummary } from '@happier-dev/plugin-ui/presentation';
import { SessionPublicLinkCard } from '@/components/sessions/collaboration/SessionPublicLinkSection';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ShareSheetButton, useSharePresentationHost } from '@/components/sharing/sharePresentationHost';
import { ITEM_SUBTITLE_TEXT_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { Modal } from '@/modal';
import type { PluginSurfaceActionDispatchOutcome } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import type { useDocumentPublicLinkController } from './useDocumentPublicLinkController';
import { DesignAlbumQuestionField, describeDesignAlbum, type DesignAlbumShare } from './DesignAlbumShare';
import type { DocumentShareKind } from './documentShareAdapter';
import { describePublicLinkNetworkConsequence } from '@/components/sharing/PublicLinkNetworkChoice';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, type DesignPreviewPhotoDeliveryV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { UNSPLASH_PHOTO_IMAGE_ORIGIN_V1 } from '@happier-dev/protocol/plugins/contributions/mediaSource';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { DEFAULT_PUBLIC_SHARE_COMMENT_VISIBILITY_V1, type PublicShareCommentSettingsV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { Item } from '@/components/ui/lists/Item';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { defaultArtifactPublicShareCommentModeV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { SegmentedValueSelect } from '@/components/ui/navigation/SegmentedTabBar';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { describePublicLinkComments, PublicLinkCommentControls } from '@/components/sharing/PublicLinkCommentControls';
import { useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { ArtifactReadOnlyPreview } from '@/components/artifacts/ArtifactReadOnlyPreview';
import { ArtifactRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { DesignPreviewFrozenV1Schema, DesignPreviewPublishedVersionV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';

type LinkDestination = 'home' | 'cloud';
const unsplashHost = new URL(UNSPLASH_PHOTO_IMAGE_ORIGIN_V1).host;

const styles = StyleSheet.create(theme => ({
    audit: { marginTop: theme.space.s8, gap: theme.space.s8 },
    comments: { gap: theme.space.s16 },
    visit: { ...Typography.mono(), ...ITEM_SUBTITLE_TEXT_METRICS.compact, color: theme.colors.text.secondary },
    previewAction: { flexDirection: 'row' },
    question: { marginBottom: theme.space.s16 },
}));

/** Presentation only: bearer custody survives this row collapsing in the sheet's controller. */
type DocumentPublicLinkSectionProps = Readonly<{
    album?: DesignAlbumShare;
    link: ReturnType<typeof useDocumentPublicLinkController>; idPrefix: string; kind?: DocumentShareKind;
    updatePreview?: (isCurrent: () => boolean, photoDelivery: DesignPreviewPhotoDeliveryV1 | undefined) => Promise<PluginSurfaceActionDispatchOutcome>;
    destination?: Readonly<{ selection: LinkDestination; select: (value: LinkDestination) => void }>;
    /** Set when Happier Cloud could also host this link once the person connects it. */
    onConnectCloud?: () => void;
    /** The Work's current version, to say how far it has moved on since the link's preview froze. */
    workVersion?: number;
    /** The sheet's footer takes the first link's Create. */
    publishCommit?: React.ComponentProps<typeof SessionPublicLinkCard>['publishCommit'];
}>;

export function DocumentPublicLinkSection(props: DocumentPublicLinkSectionProps): React.ReactElement {
    const { link, idPrefix } = props;
    const label = t('homeGovernance.reach.publicLinks');
    const choices = link.activeDesignLinks?.map(row => ({ id: row.subject.id,
        label: formatWithCachedDateTimeFormatter(row.createdAt, undefined, LOCALE_DATE_TIME_OPTIONS),
    })) ?? [];
    const tabs = choices.map(choice => choices.some(other => other !== choice && other.label === choice.label)
        ? { ...choice, label: `${choice.label} · ${choice.id}` } : choice);
    return <View testID={`${idPrefix}document-share-public-link-controls`}>
        {tabs.length > 1 ? <Item title={label} rightElement={<SegmentedValueSelect tabs={tabs}
            activeTabId={link.publication?.subject.id ?? null} accessibilityLabel={label}
            disabled={link.loading || link.readOnly || link.pendingApproval} testID={`${idPrefix}document-share-public-link-select`}
            onSelectTab={id => { void link.selectDesignLink(id); }} />} /> : null}
        <DocumentPublicLinkControls key={JSON.stringify([link.scopeKey, link.canChoosePhotoDelivery ? link.publication?.subject.id : undefined])} {...props} />
    </View>;
}

function DocumentPublicLinkControls(props: DocumentPublicLinkSectionProps): React.ReactElement {
    const { link, idPrefix, album } = props;
    const homeLabel = useHomeDisplayLabel(React.useMemo(() => getServerProfileById(link.configurationScope.serverId),
        [link.configurationScope.serverId]));
    const servedBy = link.cloudHosted ? t('setupOnboarding.relayCloudTitle') : homeLabel;
    const frozen = link.publication ? link.frozen : undefined;
    const frozenWhen = frozen ? formatWithCachedDateTimeFormatter(frozen.at, undefined, FROZEN_TIME_OPTIONS) : '';
    const newerVersions = frozen?.version !== undefined && props.workVersion !== undefined ? props.workVersion - frozen.version : 0;
    const publishesCopy = artifactAnonymousPublicCopyKindV1(props.kind) !== undefined || props.kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1;
    // The link is named for what it opens.
    const words = props.kind === 'workflow-definition.v1'
        ? { label: t('shareSheet.publicLink.linkLabel'), description: t('shareSheet.publicLink.workflowDescription'), grants: t('shareSheet.publicLink.workflowGrants') }
        : props.kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1
            ? { label: t('shareSheet.publicLink.designLinkLabel'), description: t('shareSheet.publicLink.designDescription'), grants: t('shareSheet.publicLink.designGrants') }
            : { label: t('shareSheet.publicLink.linkLabel'), description: t('shareSheet.publicLink.description'), grants: t('shareSheet.publicLink.grants') };
    const question = album?.question;
    // The link opens a copy, and only the copy says which question it holds.
    const linkQuestion = link.publication ? link.reviewQuestion ?? '' : undefined;
    const linkAsks = linkQuestion === undefined ? undefined : linkQuestion !== '';
    const questionBehind = question !== undefined && linkQuestion !== undefined && question.saved !== linkQuestion;
    const visual = props.kind === 'html' || props.kind === 'widget-definition.v1';
    const draftDesignPhotos = link.canChoosePhotoDelivery && !link.publication;
    // Guests load linked photos only when the preview links them and the link itself leaves network access on.
    const canTurnPreviewNetworkOff = link.unsplashPhotoDelivery === 'linked_unsplash' && !link.publication?.networkOff;
    const photoNetworkLabel = t('shareSheet.publicLink.unsplashNetwork', { host: unsplashHost });
    const networkConsequenceStatus = draftDesignPhotos || (canTurnPreviewNetworkOff && !link.publication) ? 'ready' : !visual ? undefined : link.loading ? 'loading'
        : link.error || !link.networkPolicy ? 'unavailable' : 'ready';
    const networkPolicyLabel = draftDesignPhotos || canTurnPreviewNetworkOff ? photoNetworkLabel : !visual ? undefined : networkConsequenceStatus === 'ready'
        ? describePublicLinkNetworkConsequence({ visualCount: 1,
            networkVisualCount: link.networkPolicy?.network !== 'none' ? 1 : 0,
            policies: link.networkPolicy && link.networkPolicy.network !== 'none' ? [link.networkPolicy] : [] })
        : t('session.collaboration.pane.linkNetworkUnknown');
    type AccessLog = Awaited<ReturnType<typeof link.listAccessLog>>['accessLog'];
    const [audit, setAudit] = React.useState<Readonly<{ rows: AccessLog | null; loading: boolean; failure?: unknown; failed: boolean }>>({
        rows: null, loading: false, failed: false,
    });
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const [previewPending, setPreviewPending] = React.useState(false);
    const updatePreview = async (photoDelivery: DesignPreviewPhotoDeliveryV1 | undefined): Promise<boolean> => {
        if (!props.updatePreview || !link.publication || link.readOnly || previewPending) return false;
        const { id } = link.publication;
        setPreviewPending(true);
        try {
            const outcome = await props.updatePreview(() => mounted.current, photoDelivery);
            if (mounted.current && outcome.ok) {
                const result = isJsonObject(outcome.result) ? outcome.result : null;
                const home = ArtifactRevisionV1Schema.safeParse(result?.revision);
                const cloud = DesignPreviewPublishedVersionV1Schema.safeParse(result?.publishedVersion);
                const publishedVersion = link.cloudHosted
                    ? cloud.data?.kind === 'cloud' ? cloud.data : undefined
                    : home.success ? { kind: 'home' as const, revision: home.data } : undefined;
                await link.recordPreviewRefresh(id, photoDelivery, publishedVersion ? {
                    publishedVersion, frozen: DesignPreviewFrozenV1Schema.safeParse(result?.frozen).data,
                    reviewQuestion: typeof result?.reviewQuestion === 'string' ? result.reviewQuestion : undefined,
                } : undefined);
            }
            if (mounted.current && !outcome.ok && outcome.code !== 'approval_canceled') {
                const failure = { ...outcome, errorCode: outcome.code, error: outcome.message ?? outcome.reason };
                alertActionExecutionFailure(failure, { fallbackMessage: t('session.collaboration.pane.linkLoadFailed') });
                await link.recordPreviewFailure(id, failure);
            }
            return outcome.ok;
        } catch (error) {
            if (!mounted.current) return false;
            const failure = parseActionExecuteFailure(error);
            if (failure) alertActionExecutionFailure(failure, { fallbackMessage: t('session.collaboration.pane.linkLoadFailed') });
            else Modal.alert(t('common.error'), link.presentFailure(error).message);
            return false;
        } finally {
            if (mounted.current) setPreviewPending(false);
        }
    };
    const refreshWorkflow = async (): Promise<boolean> => {
        if (!link.refreshWorkflow || previewPending) return false;
        setPreviewPending(true);
        try {
            return await link.refreshWorkflow();
        } catch (error) {
            if (mounted.current) Modal.alert(t('common.error'), link.presentFailure(error).message);
            return false;
        } finally {
            if (mounted.current) setPreviewPending(false);
        }
    };
    const readAudit = async () => {
        if (audit.loading || link.readOnly) return;
        setAudit(previous => ({ ...previous, loading: true, failed: false, failure: undefined }));
        try {
            const result = await link.listAccessLog();
            if (mounted.current) setAudit({ rows: result.accessLog, loading: false, failed: false });
        } catch (failure) {
            if (mounted.current) setAudit(previous => ({ ...previous, loading: false, failed: true, failure }));
        }
    };
    const [comments, setComments] = React.useState<{ kind: 'busy' } | { kind: 'failed'; failure: unknown } | null>(null);
    const changeComments = async (settings: PublicShareCommentSettingsV1) => {
        if (link.readOnly || comments?.kind === 'busy') return;
        setComments({ kind: 'busy' });
        try {
            await link.updateComments(settings);
            if (mounted.current) setComments(null);
        } catch (failure) {
            if (mounted.current) setComments({ kind: 'failed', failure });
        }
    };
    // What a new link starts with: the current link's choices, else the kind's default, the same one the server applies.
    const newLinkComments: PublicShareCommentSettingsV1 = {
        commentMode: link.publication?.commentMode ?? defaultArtifactPublicShareCommentModeV1(props.kind),
        commentVisibility: link.publication?.commentVisibility ?? DEFAULT_PUBLIC_SHARE_COMMENT_VISIBILITY_V1,
    };
    const disclosure = link.workflowDisclosure;
    const workflowContentReady = props.kind !== 'workflow-definition.v1' || (!link.loading && !link.error);
    const commentsIssue = comments?.kind === 'failed' ? link.presentFailure(comments.failure, 'recipient') : null;
    // An encrypted link made before guest comments has no review key; only a new link can carry one.
    const needsNewLink = comments?.kind === 'failed'
        && parseActionExecuteFailure(comments.failure)?.errorCode === 'public_share_review_key_required';
    const auditIssue = audit.failed ? link.presentFailure(audit.failure, 'recipient') : null;
    const publishedVersion = link.publishedVersion;
    const shownVersion = frozen?.version ?? (publishedVersion?.kind === 'home'
        ? publishedVersion.revision.bodyVersion
        : publishedVersion?.bodyVersion);
    return <View>
        {props.destination ? <SegmentedChoiceItem<LinkDestination>
            testID={`${idPrefix}document-share-link-destination`} testIDPrefix={`${idPrefix}document-share-link-destination`}
            presentation="flow" title={words.label}
            options={[
                { id: 'home', label: t('settingsAccount.thisHomeTitle') },
                { id: 'cloud', label: t('setupOnboarding.relayCloudTitle') },
            ]}
            value={props.destination.selection} onChange={props.destination.select} /> : null}
        {props.onConnectCloud ? <Item testID={`${idPrefix}document-share-link-connect-cloud`} icon={<Icon name="cloud" />}
            title={t('shareSheet.publicLink.connectCloud')} onPress={props.onConnectCloud} /> : null}
        {question ? <View style={styles.question}><DesignAlbumQuestionField question={question} disabled={link.readOnly}
            testID={`${idPrefix}document-share-link-question`} /></View> : null}
        <SessionPublicLinkCard key={link.scopeKey} testID={`${idPrefix}document-share-public-link-card`}
            presentation="inline"
            configurationScope={link.configurationScope}
            publicShare={link.publication} shareUrl={link.shareUrl} serverUrl={null}
            description={album ? comments => describeDesignAlbum(album, { link: true, asks: linkAsks, comments: comments?.commentMode === 'open' })
                : `${words.description} ${t(publishesCopy ? 'shareSheet.publicLink.frozenUntilUpdate' : 'shareSheet.publicLink.latestOnOpen')}`} publishCommit={props.publishCommit}
            grantsLabel={words.grants}
            loading={link.loading} loaded={link.loaded && workflowContentReady} failed={link.error} readFailure={link.issue}
            presentFailure={link.presentFailure} readOnly={link.readOnly}
            pendingApproval={link.pendingApproval} onRetry={link.reload} onOpenPendingApproval={link.openPendingApproval}
            networkPolicyLabel={networkPolicyLabel} networkConsequenceStatus={networkConsequenceStatus}
            defaultNetworkOff={draftDesignPhotos ? true : undefined}
            onCreate={link.create} onDelete={link.remove} onUpdateSettings={link.readOnly || !workflowContentReady ? undefined : link.updateSettings}
            canReplace={!link.cloudHosted && workflowContentReady} canConfigureIsolation={!link.cloudHosted}
            comments={newLinkComments} unpublishedNote={t('shareSheet.publicLink.nothingSharedYet')}
            notice={<>
                {link.publicationGone ? <SurfaceStateCard testID={`${idPrefix}document-share-public-link-gone`} size="line"
                    kind="unavailable" title={t('shareSheet.publicLink.gone')} /> : null}
                {disclosure?.environment ? <SurfaceStateCard testID={`${idPrefix}document-share-public-link-environment`} size="line"
                    kind="warning" title={disclosure.environment} /> : null}
                {disclosure?.fixedValues ? <SurfaceStateCard testID={`${idPrefix}document-share-public-link-fixed-values`} size="line"
                    kind="warning" title={disclosure.fixedValues} /> : null}
            </>}
            freshness={!link.publication || !workflowContentReady ? undefined : shownVersion !== undefined || frozen ? {
                testID: `${idPrefix}document-share-public-link-frozen`,
                title: shownVersion === undefined ? t('shareSheet.publicLink.frozenWhen', { when: frozenWhen })
                    : t('shareSheet.publicLink.frozenAt', { version: shownVersion, when: frozenWhen }),
                ...(newerVersions > 0 ? { behind: true, detail: t('shareSheet.publicLink.newerVersions', { count: newerVersions }) }
                    : questionBehind ? { behind: true, detail: t('shareSheet.album.questionBehind') } : {}),
            } : publishesCopy && link.refreshWorkflow ? {
                // The copy carries no version, so the card says what its Update does.
                testID: `${idPrefix}document-share-public-link-frozen`, title: t('shareSheet.publicLink.frozenUntilUpdate'),
            } : undefined}
            guestView={link.publication ? <PublishedLinkGuestView
                key={JSON.stringify([link.scopeKey, link.publication.id, publishedVersion])} link={link} idPrefix={idPrefix}
                facts={[
                    ...(album ? [{ text: describeDesignAlbum(album, { link: true, asks: linkAsks, comments: link.publication.commentMode === 'open' }), icon: <GuestFactIcon name="eye" /> }] : []),
                    ...(publishesCopy ? [] : [{ text: t('shareSheet.publicLink.latestOnOpen'), icon: <GuestFactIcon name="file" /> }]),
                    ...(shownVersion === undefined ? [] : [{ text: t('shareSheet.publicLink.frozenAt', { version: shownVersion, when: '' }),
                        icon: <GuestFactIcon name="file" /> }]),
                    { text: describePublicLinkComments(link.publication), testID: `${idPrefix}document-share-public-link-guest-comments`,
                        icon: <GuestFactIcon name="chat-circle" /> },
                    { text: t('shareSheet.publicLink.servedBy', { name: servedBy }), testID: `${idPrefix}document-share-public-link-served`,
                        icon: <GuestFactIcon name={link.cloudHosted ? 'cloud' : 'house'} /> },
                    ...(canTurnPreviewNetworkOff ? [{ text: t('shareSheet.publicLink.unsplashGuestSummary'),
                        testID: `${idPrefix}document-share-public-link-unsplash`, icon: <GuestFactIcon name="image" /> }] : []),
                ]} /> : undefined}
            publishedSettings={link.publication && workflowContentReady ? <View style={styles.comments}>
                <PublicLinkCommentControls idPrefix={`${idPrefix}document-share-public-link`} settings={link.publication}
                    disabled={link.readOnly || comments?.kind === 'busy'} onChange={change => { void changeComments(change); }} />
                {needsNewLink ? <SurfaceStateCard testID={`${idPrefix}document-share-public-link-comments-new-link`} size="line" kind="unavailable"
                    title={t('shareSheet.publicLink.comments.newLinkNeeded')} />
                    : commentsIssue ? <SurfaceStateCard testID={`${idPrefix}document-share-public-link-comments-failed`} size="line" kind="error"
                        title={t('shareSheet.publicLink.comments.changeFailed')} reason={commentsIssue.message}
                        diagnosticCode={commentsIssue.code} diagnosticDetail={commentsIssue.diagnosticDetail} /> : null}
            </View> : undefined}
            updatePreview={link.refreshWorkflow && workflowContentReady ? {
                testID: `${idPrefix}document-share-public-link-refresh-workflow`,
                pending: previewPending, canTurnNetworkOff: false, run: refreshWorkflow,
            } : props.updatePreview ? {
                testID: `${idPrefix}document-share-public-link-update-preview`,
                pending: previewPending,
                canTurnNetworkOff: canTurnPreviewNetworkOff,
                run: networkOff => updatePreview(networkOff ? 'embedded' : link.unsplashPhotoDelivery),
            } : undefined}
            linkControl={!link.cloudHosted ? <TextLinkButton testID={`${idPrefix}document-share-public-link-audit`}
                label={t('shareSheet.publicLink.audit')} disabled={link.readOnly || audit.loading}
                onPress={() => { void readAudit(); }} /> : null} />
        {link.publication && (audit.failed || audit.rows) ? <View style={styles.audit}>
            {audit.failed ? <SurfaceStateCard size="line" kind="error" title={auditIssue?.message ?? t('session.collaboration.pane.linkLoadFailed')}
                diagnosticCode={auditIssue?.code} diagnosticDetail={auditIssue?.diagnosticDetail}
                action={auditIssue?.retryable === false ? undefined : { label: t('common.retry'), onPress: readAudit }} /> : null}
            {audit.rows?.length === 0 ? <SurfaceStateCard size="line" kind="empty" title={t('shareSheet.publicLink.auditEmpty')} /> : null}
            {audit.rows?.map(row => <Text key={row.id} testID={`${idPrefix}document-share-public-link-visit:${row.id}`} style={styles.visit}>
                {[formatWithCachedDateTimeFormatter(row.accessedAt, undefined, LOCALE_DATE_TIME_OPTIONS), row.ipAddress, row.userAgent].filter(Boolean).join(' · ')}
            </Text>)}
        </View> : null}
    </View>;
}

function GuestFactIcon({ name }: Readonly<{ name: 'chat-circle' | 'cloud' | 'eye' | 'file' | 'house' | 'image' }>) {
    const { theme } = useUnistyles();
    return <Icon name={name} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />;
}

/** What the people who open the link get. The frozen copy itself is read only when its owner asks to see it. */
function PublishedLinkGuestView({ link, idPrefix, facts }: Readonly<{
    link: ReturnType<typeof useDocumentPublicLinkController>;
    idPrefix: string;
    facts: React.ComponentProps<typeof HappierShareSummary>['facts'];
}>) {
    const host = useSharePresentationHost();
    return <HappierShareSummary host={host} inset title={t('shareSheet.publicLink.whatGuestsSee')} facts={facts}
        action={link.readPreview ? <PublishedDesignLinkPreview link={link} read={link.readPreview} idPrefix={idPrefix} /> : undefined} />;
}

function PublishedDesignLinkPreview({ link, read, idPrefix }: Readonly<{
    link: ReturnType<typeof useDocumentPublicLinkController>;
    read: NonNullable<ReturnType<typeof useDocumentPublicLinkController>['readPreview']>;
    idPrefix: string;
}>) {
    type Opened = Awaited<ReturnType<typeof read>>;
    const request = React.useRef<AbortController | null>(null);
    const [state, setState] = React.useState<{ kind: 'loading' } | { kind: 'failed'; error: unknown }
        | { kind: 'ready'; value: Opened } | null>(null);
    React.useEffect(() => () => request.current?.abort(), []);

    async function open() {
        if (request.current) return;
        const controller = new AbortController();
        request.current = controller;
        setState({ kind: 'loading' });
        try {
            const value = await read(controller.signal);
            if (!controller.signal.aborted) setState({ kind: 'ready', value });
        } catch (error) {
            if (!controller.signal.aborted) setState({ kind: 'failed', error });
        } finally {
            if (request.current === controller) request.current = null;
        }
    }

    const issue = state?.kind === 'failed' ? link.presentFailure(state.error) : null;
    return <View style={styles.audit}>
        <View style={styles.previewAction}><ShareSheetButton testID={`${idPrefix}document-share-public-link-open-preview`} emphasis="secondary"
            label={t(state?.kind === 'ready' ? 'common.close' : 'common.preview')}
            loading={state?.kind === 'loading'} disabled={state?.kind === 'loading'}
            onPress={() => { if (state?.kind === 'ready') setState(null); else void open(); }} /></View>
        {issue ? <SurfaceStateCard testID={`${idPrefix}document-share-public-link-preview-failed`} size="line"
            kind="error" title={issue.message} diagnosticCode={issue.code} diagnosticDetail={issue.diagnosticDetail} /> : null}
        {state?.kind === 'ready' ? <ArtifactReadOnlyPreview {...state.value}>
            <SurfaceStateCard size="line" kind="unavailable" title={t('session.collaboration.pane.linkLoadFailed')} />
        </ArtifactReadOnlyPreview> : null}
    </View>;
}
