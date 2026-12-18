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
import { StyleSheet } from 'react-native-unistyles';
import { SessionPublicLinkCard } from '@/components/sessions/collaboration/SessionPublicLinkSection';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { ITEM_SUBTITLE_TEXT_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { Modal } from '@/modal';
import type { PluginSurfaceActionDispatchOutcome } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import type { useDocumentPublicLinkController } from './useDocumentPublicLinkController';
import type { DocumentShareKind } from './documentShareAdapter';
import { describePublicLinkNetworkConsequence, PublicLinkNetworkConfirmation } from '@/components/sharing/PublicLinkNetworkConfirmation';
import { type DesignPreviewPhotoDeliveryV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { UNSPLASH_PHOTO_IMAGE_ORIGIN_V1 } from '@happier-dev/protocol/plugins/contributions/mediaSource';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { alertActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { DEFAULT_PUBLIC_SHARE_COMMENT_VISIBILITY_V1, type PublicShareCommentSettingsV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { Item } from '@/components/ui/lists/Item';
import { Icon } from '@/components/ui/icons/Icon';
import { defaultArtifactPublicShareCommentModeV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { PublicLinkCommentControls } from '@/components/sharing/PublicLinkCommentControls';
import { describePublicLinkEnvironment } from '@/components/sharing/publicLinkEnvironment';
import { useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';

type LinkDestination = 'home' | 'cloud';
const unsplashHost = new URL(UNSPLASH_PHOTO_IMAGE_ORIGIN_V1).host;

const styles = StyleSheet.create(theme => ({
    audit: { marginTop: theme.space.s8, gap: theme.space.s8 },
    comments: { marginTop: theme.space.s16, gap: theme.space.s16 },
    visit: { ...Typography.mono(), ...ITEM_SUBTITLE_TEXT_METRICS.compact, color: theme.colors.text.secondary },
    fact: { ...ITEM_SUBTITLE_TEXT_METRICS.compact, color: theme.colors.text.secondary },
}));

/** Presentation only: bearer custody survives this row collapsing in the sheet's controller. */
export function DocumentPublicLinkSection(props: Readonly<{
    link: ReturnType<typeof useDocumentPublicLinkController>; idPrefix: string; kind?: DocumentShareKind;
    updatePreview?: (isCurrent: () => boolean, photoDelivery: DesignPreviewPhotoDeliveryV1) => Promise<PluginSurfaceActionDispatchOutcome>;
    destination?: Readonly<{ selection: LinkDestination; select: (value: LinkDestination) => void }>;
    /** Set when Happier Cloud could also host this link once the person connects it. */
    onConnectCloud?: () => void;
    /** The Work's current version, to say how far it has moved on since the link's preview froze. */
    workVersion?: number;
}>): React.ReactElement {
    const { link, idPrefix } = props;
    const homeLabel = useHomeDisplayLabel(React.useMemo(() => getServerProfileById(link.configurationScope.serverId),
        [link.configurationScope.serverId]));
    const servedBy = link.cloudHosted ? t('setupOnboarding.relayCloudTitle') : homeLabel;
    const frozen = link.publication ? link.frozen : undefined;
    const frozenWhen = frozen ? formatWithCachedDateTimeFormatter(frozen.at, undefined, FROZEN_TIME_OPTIONS) : '';
    const newerVersions = frozen?.version !== undefined && props.workVersion !== undefined ? props.workVersion - frozen.version : 0;
    const visual = props.kind === 'html' || props.kind === 'widget-definition.v1';
    const draftDesignPhotos = link.canChoosePhotoDelivery && !link.publication;
    const photoNetworkLabel = t('shareSheet.publicLink.unsplashNetwork', { host: unsplashHost });
    const networkConsequenceStatus = draftDesignPhotos ? 'ready' : !visual ? undefined : link.loading ? 'loading'
        : link.error || !link.networkPolicy ? 'unavailable' : 'ready';
    const networkPolicyLabel = draftDesignPhotos ? photoNetworkLabel : !visual ? undefined : networkConsequenceStatus === 'ready'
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
    const updatePreview = async (photoDelivery: DesignPreviewPhotoDeliveryV1) => {
        if (!props.updatePreview || !link.publication || link.readOnly || previewPending) return;
        const { id } = link.publication;
        setPreviewPending(true);
        try {
            const outcome = await props.updatePreview(() => mounted.current, photoDelivery);
            if (mounted.current && outcome.ok) {
                link.recordPreviewUpdate(id, photoDelivery);
            }
            if (mounted.current && !outcome.ok && outcome.code !== 'approval_canceled') {
                alertActionExecutionFailure({ ...outcome, errorCode: outcome.code, error: outcome.message ?? outcome.reason }, {
                    fallbackMessage: t('session.collaboration.pane.linkLoadFailed'),
                });
            }
        } catch (error) {
            if (!mounted.current) return;
            const failure = parseActionExecuteFailure(error);
            if (failure) alertActionExecutionFailure(failure, { fallbackMessage: t('session.collaboration.pane.linkLoadFailed') });
            else Modal.alert(t('common.error'), link.presentFailure(error).message);
        } finally {
            if (mounted.current) setPreviewPending(false);
        }
    };
    const configurePreview = () => {
        Modal.show({ component: PublicLinkNetworkConfirmation,
            props: { label: photoNetworkLabel, available: true, initiallyOff: false, defaultOff: true,
                onConfirm: (off: boolean) => { void updatePreview(off ? 'embedded' : 'linked_unsplash'); } },
            chrome: { kind: 'card', header: 'none', title: t('session.sharing.publicLink'), phonePresentation: 'sheet' },
        });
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
    const environment = describePublicLinkEnvironment(link.environmentNames);
    const commentsIssue = comments?.kind === 'failed' ? link.presentFailure(comments.failure, 'recipient') : null;
    // An encrypted link made before guest comments has no review key; only a new link can carry one.
    const needsNewLink = comments?.kind === 'failed'
        && parseActionExecuteFailure(comments.failure)?.errorCode === 'public_share_review_key_required';
    const auditIssue = audit.failed ? link.presentFailure(audit.failure, 'recipient') : null;
    return <View testID={`${idPrefix}document-share-public-link-controls`}>
        {props.destination ? <SegmentedChoiceItem<LinkDestination>
            testID={`${idPrefix}document-share-link-destination`} testIDPrefix={`${idPrefix}document-share-link-destination`}
            presentation="flow" title={t('shareSheet.publicLink.linkLabel')}
            options={[
                { id: 'home', label: t('settingsAccount.thisHomeTitle') },
                { id: 'cloud', label: t('setupOnboarding.relayCloudTitle') },
            ]}
            value={props.destination.selection} onChange={props.destination.select} /> : null}
        {props.onConnectCloud ? <Item testID={`${idPrefix}document-share-link-connect-cloud`} icon={<Icon name="cloud" />}
            title={t('shareSheet.publicLink.connectCloud')} onPress={props.onConnectCloud} /> : null}
        <SessionPublicLinkCard key={link.scopeKey} testID={`${idPrefix}document-share-public-link-card`}
            presentation="inline"
            configurationScope={link.configurationScope}
            publicShare={link.publication} shareUrl={link.shareUrl} serverUrl={null} urlLabel={t('shareSheet.publicLink.linkLabel')}
            description={t(props.kind === 'workflow-definition.v1' ? 'shareSheet.publicLink.workflowDescription' : 'shareSheet.publicLink.description')}
            grantsLabel={t(props.kind === 'workflow-definition.v1' ? 'shareSheet.publicLink.workflowGrants' : 'shareSheet.publicLink.grants')}
            loading={link.loading} loaded={link.loaded} failed={link.error} readFailure={link.issue}
            presentFailure={link.presentFailure} readOnly={link.readOnly}
            pendingApproval={link.pendingApproval} onRetry={link.reload} onOpenPendingApproval={link.openPendingApproval}
            networkPolicyLabel={networkPolicyLabel} networkConsequenceStatus={networkConsequenceStatus}
            defaultNetworkOff={draftDesignPhotos ? true : undefined}
            onCreate={link.create} onDelete={link.remove} canReplace={!link.cloudHosted} canConfigureIsolation={!link.cloudHosted}
            comments={newLinkComments} unpublishedNote={t('shareSheet.publicLink.nothingSharedYet')}
            notice={<>
                {link.publicationGone ? <SurfaceStateCard testID={`${idPrefix}document-share-public-link-gone`} size="line"
                    kind="unavailable" title={t('shareSheet.publicLink.gone')} /> : null}
                {environment ? <SurfaceStateCard testID={`${idPrefix}document-share-public-link-environment`} size="line"
                    kind="warning" title={environment} /> : null}
                {frozen ? <View testID={`${idPrefix}document-share-public-link-frozen`}>
                    <Text style={styles.fact}>{frozen.version === undefined ? t('shareSheet.publicLink.frozenWhen', { when: frozenWhen })
                        : t('shareSheet.publicLink.frozenAt', { version: frozen.version, when: frozenWhen })}</Text>
                    {newerVersions > 0 ? <Text style={styles.fact}>{t('shareSheet.publicLink.newerVersions', { count: newerVersions })}</Text> : null}
                </View> : null}
                {link.publication ? <Text testID={`${idPrefix}document-share-public-link-served`} style={styles.fact}>
                    {t('shareSheet.publicLink.servedBy', { name: servedBy })}
                </Text> : null}
                {link.publication && link.unsplashPhotoDelivery === 'linked_unsplash'
                    ? <Text testID={`${idPrefix}document-share-public-link-unsplash`}>
                        {t('shareSheet.publicLink.unsplashGuestSummary')}
                    </Text> : null}
            </>}
            publishedSettings={link.publication ? <View style={styles.comments}>
                <PublicLinkCommentControls idPrefix={`${idPrefix}document-share-public-link`} settings={link.publication}
                    disabled={link.readOnly || comments?.kind === 'busy'} onChange={change => { void changeComments(change); }} />
                {needsNewLink ? <SurfaceStateCard testID={`${idPrefix}document-share-public-link-comments-new-link`} size="line" kind="unavailable"
                    title={t('shareSheet.publicLink.comments.newLinkNeeded')} />
                    : commentsIssue ? <SurfaceStateCard testID={`${idPrefix}document-share-public-link-comments-failed`} size="line" kind="error"
                        title={t('shareSheet.publicLink.comments.changeFailed')} reason={commentsIssue.message}
                        diagnosticCode={commentsIssue.code} diagnosticDetail={commentsIssue.diagnosticDetail} /> : null}
            </View> : undefined}
            linkControl={<>
                {props.updatePreview && link.publication && !link.readOnly ? <ToolbarButton
                    testID={`${idPrefix}document-share-public-link-update-preview`} label={t('common.update')}
                    disabled={previewPending} busy={previewPending} onPress={configurePreview} /> : null}
                {!link.cloudHosted ? <ToolbarButton testID={`${idPrefix}document-share-public-link-audit`}
                    label={t('shareSheet.publicLink.audit')} disabled={link.readOnly || audit.loading} busy={audit.loading}
                    onPress={() => { void readAudit(); }} /> : null}
            </>} />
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
