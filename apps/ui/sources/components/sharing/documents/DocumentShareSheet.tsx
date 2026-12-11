import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import * as React from 'react';
import { getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { t } from '@/text';
import { ShareSheet } from '@happier-dev/plugin-ui/components';
import type { ShareSheetActions, ShareSheetModel, ShareSheetPresentation } from '../shareSheetTypes';
import { createDocumentShareAdapter, type DocumentShareKind } from './documentShareAdapter';
import { useDocumentShareController } from './useDocumentShareController';
import { useDocumentPublicLinkController } from './useDocumentPublicLinkController';
import { DocumentPublicLinkSection } from './DocumentPublicLinkSection';
import { DocumentSharedFolderSection } from './DocumentSharedFolderSection';
import { DocumentSignedInLinkSection } from './DocumentSignedInLinkSection';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ReviewedDocumentShareSheet, type ReviewedDocumentShareSelection } from './ReviewedDocumentShareSheet';
import { useLinkedWorkflowShareOffer } from './useLinkedWorkflowShareOffer';
import { Modal } from '@/modal';
import { useStorePublishDestinations } from '@/components/store/publish/useStorePublishDestinations';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

export type DocumentShareSheetProps = Readonly<{
    artifactId: string;
    kind: DocumentShareKind;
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
    const audience = sharingPolicy.signedInLinkAllowed ? 'signed_in' : 'anonymous';
    const publicLinkAllowed = sharingPolicy.signedInLinkAllowed || publicLinkEnabled && sharingPolicy.publicLinkAllowed;
    const canManagePublicLink = publicLinkAllowed && controller.model.owner !== null
        && controller.model.editable && !controller.loading && !controller.issue && !controller.model.stale;
    const publicLink = useDocumentPublicLinkController({ artifactId: props.artifactId, scope: props.scope,
        enabled: publicLinkAllowed && controller.canLoadPublicLink, canManage: canManagePublicLink, kind: props.kind, audience });
    const updatePreview = props.kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1 && canManagePublicLink ? async (isCurrent: () => boolean) => {
        const [design, dispatcher, credential, frontDoor] = await Promise.all([
            import('@happier-dev/plugins-design'), import('@/components/plugins/surfaces/launchPluginSurfaceAction'),
            import('@/sync/domains/scope/serverCredentialAccountScope'), import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'),
        ]);
        const resolution = await credential.resolveServerCredentialAccountScope(props.scope.serverId);
        if (resolution.kind !== 'bound' || resolution.scope.accountId !== props.scope.accountId) {
            return { ok: false as const, code: 'action_account_scope_changed', reason: 'action_account_scope_changed' };
        }
        const actionAccountLifetime = credential.captureServerCredentialAccountScopeLifetime(resolution);
        const { outcome } = await dispatcher.launchPluginSurfaceAction({
            action: { pluginId: design.DESIGN_PLUGIN_ID, localId: design.DESIGN_ACTION_IDS.previewPublish },
            input: { existingPreviewRef: { serverId: props.scope.serverId, artifactId: props.artifactId } },
            actionAccountLifetime,
            hostAction: { execute: frontDoor.createFrontDoorActionExecute(), context: { surface: 'ui', authority: 'present_user',
                serverId: props.scope.serverId, expectedAccountId: props.scope.accountId } },
            clientAction: {},
            isCurrent: () => isCurrent() && actionAccountLifetime.isCurrent(),
        });
        return outcome;
    } : undefined;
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
                ? publicLink.error ? <SurfaceStateCard kind="error" title={t('session.collaboration.pane.linkLoadFailed')}
                    reason={publicLink.issue?.message} diagnosticCode={publicLink.issue?.code} diagnosticDetail={publicLink.issue?.diagnosticDetail}
                    action={{ label: t('common.retry'), onPress: publicLink.reload }} />
                : publicLink.pendingApproval ? <SurfaceStateCard kind="empty" title={t('approvals.title')}
                    action={{ label: t('common.open'), onPress: publicLink.openPendingApproval }} />
                : <DocumentSignedInLinkSection value={publicLink.publication !== null} shareUrl={publicLink.shareUrl}
                    scope={props.scope} idPrefix={context.idPrefix} presentFailure={publicLink.presentFailure} disabled={!publicLink.loaded || publicLink.loading || publicLink.readOnly}
                    onChange={async enabled => { if (enabled) await publicLink.create(); else await publicLink.remove(); }}
                    onReplace={async () => { await publicLink.create(); }} />
                : <DocumentPublicLinkSection
                    key={`${publicLink.publication?.id ?? 'off'}:${publicLink.publication?.updatedAt ?? ''}`}
                    link={publicLink} idPrefix={context.idPrefix} kind={props.kind} updatePreview={updatePreview} />,
        } } : {}),
    };
    return <>
        {linkedWorkflows.run}
        <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions} adapter={adapter}
            presentation={props.presentation ?? 'full'} onRequestClose={props.onRequestClose} testID={props.testID ?? DEFAULT_TEST_ID}
            // The folder it lives in is part of who can open it: it sits with the people, above the footer.
            peopleSection={!controller.loading && !controller.issue ? (
                <DocumentSharedFolderSection
                    scope={props.scope}
                    artifactId={props.artifactId}
                    editable={controller.model.editable}
                />
            ) : null} />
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

/**
 * Share any ordinary Account Artifact (a document, prompt, board, workflow, role or launch profile): the one share sheet with the documents adapter over
 * the Artifact grant Actions. Hosts mount it from their own share slot (see `showDocumentShareSheet`).
 */
export function DocumentShareSheet(props: DocumentShareSheetProps): React.ReactElement {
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
