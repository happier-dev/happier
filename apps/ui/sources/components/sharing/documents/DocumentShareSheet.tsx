import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import * as React from 'react';
import { getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { t } from '@/text';
import { ShareSheet } from '@happier-dev/plugin-ui/components';
import type { ShareSheetActions, ShareSheetModel, ShareSheetPresentation } from '../shareSheetTypes';
import { createDocumentShareAdapter, type DocumentShareKind } from './documentShareAdapter';
import { useDocumentShareController } from './useDocumentShareController';
import { useDocumentPublicLinkController } from './useDocumentPublicLinkController';
import { designRepoPreviewShareSubject, designWorkPreviewShareSubject, updateDesignPreviewLink, type DesignRepoShareIntent } from './designPreviewShareSubject';
import { DocumentPublicLinkSection } from './DocumentPublicLinkSection';
import { DocumentSharedFolderSection } from './DocumentSharedFolderSection';
import { DocumentSignedInLinkSection } from './DocumentSignedInLinkSection';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ReviewedDocumentShareSheet, type ReviewedDocumentShareSelection } from './ReviewedDocumentShareSheet';
import { useLinkedWorkflowShareOffer } from './useLinkedWorkflowShareOffer';
import { Modal } from '@/modal';
import { Text } from '@/components/ui/text/Text';
import { useStorePublishDestinations } from '@/components/store/publish/useStorePublishDestinations';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

export type DocumentShareSheetProps = Readonly<{
    artifactId: string;
    kind: DocumentShareKind;
    revision?: ArtifactRevisionV1;
    description?: string;
    /** A saved-copy handoff stays bound to the Account that acknowledged it. */
    scope?: ServerAccountScope;
    /** The document's in-app route for Copy link. */
    linkPath?: string;
    /** The host's existing copy hand-off (for example a workflow's JSON export). */
    onSendCopy?: () => void;
    name?: string;
    presentation?: ShareSheetPresentation;
    onRequestClose?: () => void;
    testID?: string;
    reviewedSelection?: ReviewedDocumentShareSelection;
}>;

const DEFAULT_TEST_ID = 'document-share-editor';
function ScopedDocumentShareSheet(props: DocumentShareSheetProps & Readonly<{ scope: ServerAccountScope }>): React.ReactElement {
    const controller = useDocumentShareController({ artifactId: props.artifactId, kind: props.kind, scope: props.scope,
        reviewLinkedWorkflows: props.kind === 'approval-profile.v1' });
    const linkedWorkflows = useLinkedWorkflowShareOffer({ scope: props.scope, linked: controller.linkedWorkflows,
        grants: controller.model.grants });
    const publicLinkEnabled = useFeatureEnabled('sharing.public', { scopeKind: 'spawn', serverId: props.scope.serverId });
    const sharingPolicy = getArtifactKindPolicyV1(props.kind);
    const { destinations: publishDestinations } = useStorePublishDestinations(props.scope, sharingPolicy.storePublishAllowed);
    const freezeRequest = React.useRef<AbortController | null>(null);
    const canPublishToStore = publishDestinations.length > 0 && controller.model.owner !== null
        && !controller.loading && !controller.issue && !controller.model.stale;
    React.useEffect(() => () => freezeRequest.current?.abort(),
        [canPublishToStore, props.artifactId, props.kind, props.scope.accountId, props.scope.serverId]);
    const publishToStore = canPublishToStore ? {
            label: t('capabilities.store.community.publish.entry'),
            description: t('shareSheet.documents.publishDescription'),
            onOpen: async () => {
                if (freezeRequest.current) return;
                const request = new AbortController();
                freezeRequest.current = request;
                const { signal } = request;
                const fallback = t('capabilities.store.community.publish.errors.invalid_payload');
                try {
                    const [{ freezeArtifactForStore, recordArtifactPublishedAs }, { showStorePublishSheet }] = await Promise.all([
                        import('@/components/store/publish/freezeArtifactForStore'),
                        import('@/components/store/publish/showStorePublishSheet'),
                    ]);
                    const frozen = await freezeArtifactForStore(props.scope, props.artifactId, signal);
                    if (signal.aborted) return;
                    if (!frozen) {
                        Modal.alert(t('common.error'), fallback);
                        return;
                    }
                    showStorePublishSheet({
                        scope: props.scope,
                        name: props.name ?? frozen.name,
                        publication: frozen.publication,
                        destinations: publishDestinations,
                        ...(frozen.publishedAs ? { publishedAs: frozen.publishedAs } : {}),
                        onPublished: frozen.publishedAs
                            ? undefined
                            : (receipt) => recordArtifactPublishedAs(props.scope, props.artifactId, {
                                indexUrl: receipt.indexUrl,
                                listingId: receipt.slug,
                            }),
                    });
                } catch (error) {
                    if (!signal.aborted) Modal.alert(t('common.error'),
                        resolveActionExecutionErrorMessage(parseActionExecuteFailure(error), fallback));
                } finally {
                    freezeRequest.current = null;
                }
            },
        } : undefined;
    const workPreview = props.kind === DESIGN_WORK_ARTIFACT_KIND_V1;
    const linkKind = workPreview ? DESIGN_PREVIEW_ARTIFACT_KIND_V1 : props.kind;
    const audience = !workPreview && sharingPolicy.signedInLinkAllowed ? 'signed_in' : 'anonymous';
    const publicLinkAllowed = audience === 'signed_in' || publicLinkEnabled && getArtifactKindPolicyV1(linkKind).publicLinkAllowed;
    const canManageLinks = controller.model.owner !== null && controller.model.editable
        && !controller.loading && !controller.issue && !controller.model.stale;
    const canManagePublicLink = publicLinkAllowed && canManageLinks;
    const signedInWorkAllowed = workPreview && sharingPolicy.signedInLinkAllowed;
    const { artifactId, scope, revision } = props;
    const workSubject = React.useMemo(() => workPreview ? designWorkPreviewShareSubject(scope, artifactId, revision) : undefined,
        [workPreview, scope.serverId, scope.accountId, artifactId, revision]);
    const publicLink = useDocumentPublicLinkController({ artifactId, scope, subject: workSubject,
        enabled: publicLinkAllowed && controller.canLoadPublicLink, canManage: canManagePublicLink, kind: linkKind, audience });
    const signedInWork = useDocumentPublicLinkController({ artifactId, scope, kind: props.kind, audience: 'signed_in',
        enabled: signedInWorkAllowed && controller.canLoadPublicLink, canManage: signedInWorkAllowed && canManageLinks });
    const previewId = publicLink.publication?.subject.id;
    const updatePreview = linkKind === DESIGN_PREVIEW_ARTIFACT_KIND_V1 && canManagePublicLink && previewId
        ? (isCurrent: () => boolean) => updateDesignPreviewLink(scope, previewId, isCurrent) : undefined;
    const renderSignedInLink = (link: typeof publicLink, idPrefix: string) => link.error
        ? <SurfaceStateCard kind="error" title={t('session.collaboration.pane.linkLoadFailed')}
            reason={link.issue?.message} diagnosticCode={link.issue?.code} diagnosticDetail={link.issue?.diagnosticDetail}
            action={{ label: t('common.retry'), onPress: link.reload }} />
        : link.pendingApproval ? <SurfaceStateCard kind="empty" title={t('approvals.title')}
            action={{ label: t('common.open'), onPress: link.openPendingApproval }} />
        : <DocumentSignedInLinkSection value={link.publication !== null} shareUrl={link.shareUrl}
            scope={props.scope} idPrefix={idPrefix} presentFailure={link.presentFailure} disabled={!link.loaded || link.loading || link.readOnly}
            onChange={async enabled => { if (enabled) await link.create(); else await link.remove(); }}
            onReplace={async () => { await link.create(); }} />;
    const publicLinkState = publicLink.error ? t('common.error')
        : !publicLink.loaded ? t('common.loading') : t(publicLink.publication ? 'common.on' : 'common.off');
    const baseAdapter = createDocumentShareAdapter({
        artifactId: props.artifactId,
        kind: props.kind,
        description: props.description,
        grants: controller.grants,
        grantRows: controller.model.grants,
        privateChoices: controller.privateChoices,
        ...(linkedWorkflows.offer ? { linkedWorkflows: linkedWorkflows.offer } : {}),
        ...(props.linkPath ? { linkPath: props.linkPath } : {}),
        ...(props.onSendCopy ? { sendCopy: props.onSendCopy } : {}),
        loading: controller.loading,
        ...(controller.issue ? { issue: controller.issue } : {}),
        ...(controller.notice ? { notice: controller.notice } : {}),
        readOnly: !controller.loading && !controller.issue && !controller.model.editable,
        retryContent: controller.retryContent,
    });
    // Who can open it: the owner and every direct grant, people and Teams (a Team group counts with the Teams).
    const teamGrants = controller.model.grants.filter(row => row.principal.ref.kind !== 'account').length;
    const audienceFact = t('shareSheet.documents.audience', {
        people: (controller.model.owner ? 1 : 0) + controller.model.grants.length - teamGrants, teams: teamGrants });
    const adapter = {
        ...baseAdapter,
        ...(publishToStore ? { publishToStore } : {}),
        // A sheet with a link to manage opens on People and Link tabs; grants apply as they are made.
        ...(canManagePublicLink ? {
            footnote: t('shareSheet.documents.footnote'),
            summary: [
                ...(props.description ? [{ icon: 'info' as const, text: props.description }] : []),
                ...(controller.loading || controller.issue ? [] : [{ icon: 'users' as const, text: audienceFact }]),
            ],
        } : {}),
        ...(canManagePublicLink ? { publicLink: {
            placement: 'tab' as const,
            ...(publicLink.loaded && !publicLink.error && publicLink.publication ? { tabDetail: t('common.on') } : {}),
            ...(audience === 'signed_in' ? { label: t('botTemplates.signedInLink') } : {}),
            stateLabel: publicLinkState,
            renderContent: (context: Parameters<NonNullable<typeof baseAdapter.sections>>[0]) => audience === 'signed_in'
                ? renderSignedInLink(publicLink, context.idPrefix)
                : <DocumentPublicLinkSection
                    key={`${publicLink.publication?.id ?? 'off'}:${publicLink.publication?.updatedAt ?? ''}`}
                    link={publicLink} idPrefix={context.idPrefix} kind={linkKind} updatePreview={updatePreview} />,
        } } : {}),
    };
    return <>
        {linkedWorkflows.run}
        <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions} adapter={adapter}
            presentation={props.presentation ?? 'full'} onRequestClose={props.onRequestClose} testID={props.testID ?? DEFAULT_TEST_ID}
            // The folder it lives in is part of who can open it: it sits with the people, above the footer.
            peopleSection={!controller.loading && !controller.issue ? (<>
                {signedInWorkAllowed && canManageLinks ? renderSignedInLink(signedInWork, '') : null}
                <DocumentSharedFolderSection
                    scope={props.scope}
                    artifactId={props.artifactId}
                    editable={controller.model.editable}
                />
            </>) : null} />
    </>;
}

const noop = () => {};
const UNSCOPED_ACTIONS: ShareSheetActions = {
    setQuery: noop, retryDirectory: noop, loadMore: noop, addPrincipal: noop, retryMutation: noop,
    setAccessLevel: noop, requestRemove: noop, confirmRemove: noop, cancelRemove: noop, explain: noop,
};
const UNSCOPED_MODEL: ShareSheetModel = {
    revision: 0, editable: false, stale: false, owner: null, grants: [], directory: { query: '', sections: [] },
};

type RepoDocumentShareSheetProps = Readonly<{ scope: ServerAccountScope; repo: DesignRepoShareIntent }>;

function RepoDocumentLink({ scope, repo }: RepoDocumentShareSheetProps): React.ReactElement {
    const enabled = useFeatureEnabled('sharing.public', { scopeKind: 'spawn', serverId: scope.serverId });
    const subject = React.useMemo(() => designRepoPreviewShareSubject(scope, repo), [scope, repo]);
    const kind = DESIGN_PREVIEW_ARTIFACT_KIND_V1;
    const link = useDocumentPublicLinkController({ scope, kind, subject, enabled, canManage: enabled });
    const previewId = link.publication?.subject.id;
    const updatePreview = previewId ? (isCurrent: () => boolean) => updateDesignPreviewLink(scope, previewId, isCurrent) : undefined;
    if (!enabled) return <Text>{t('shareSheet.documents.errors.unavailable')}</Text>;
    return <DocumentPublicLinkSection key={`${link.publication?.id ?? 'off'}:${link.publication?.updatedAt ?? ''}`}
        link={link} kind={kind} idPrefix="" updatePreview={updatePreview} />;
}

function ArtifactDocumentShareSheet(props: DocumentShareSheetProps): React.ReactElement {
    const activeScope = useActiveServerAccountScope();
    const scope = props.scope ?? activeScope;
    if (scope && props.reviewedSelection) return <ReviewedDocumentShareSheet key={`${scope.serverId}:${scope.accountId}:${props.artifactId}`}
        {...props} scope={scope} reviewedSelection={props.reviewedSelection} />;
    if (scope) return <ScopedDocumentShareSheet key={`${scope.serverId}:${scope.accountId}:${props.artifactId}`} {...props} scope={scope} />;
    const adapter = createDocumentShareAdapter({
        artifactId: props.artifactId,
        kind: props.kind, description: props.description, grants: [], loading: false, readOnly: false, retryContent: noop,
        issue: { code: 'not_authenticated', message: t('shareSheet.documents.errors.unavailable'), retryable: false },
    });
    return <ShareSheet host={SHARE_SHEET_HOST} model={UNSCOPED_MODEL} actions={UNSCOPED_ACTIONS} adapter={adapter}
        presentation={props.presentation ?? 'full'} onRequestClose={props.onRequestClose} testID={props.testID ?? DEFAULT_TEST_ID} />;
}

/** Mount the exact Work or Artifact share surface. A checkout Work grants access through its repository. */
export function DocumentShareSheet(props: DocumentShareSheetProps | RepoDocumentShareSheetProps): React.ReactElement {
    return 'repo' in props ? <RepoDocumentLink {...props} /> : <ArtifactDocumentShareSheet {...props} />;
}
