import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import * as React from 'react';
import { getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, type DesignPreviewPhotoDeliveryV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { isStoredContentPublicShareActiveV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { StorePublishedAsV1 } from '@happier-dev/protocol/registries';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { t } from '@/text';
import { homeShareLinkPath } from '@/components/artifacts/homeShareLinkPath';
import { resolvePublicShareApplicationUrl } from '@/components/sessions/sharing/publicShareApplicationUrl';
import { ShareRowAction, ShareSheet, type SelectionListSectionDescriptor } from '@happier-dev/plugin-ui/components';
import type { ShareSheetActions, ShareSheetModel, ShareSheetPresentation } from '../shareSheetTypes';
import { createDocumentShareAdapter, type DocumentShareKind } from './documentShareAdapter';
import { useDocumentShareController } from './useDocumentShareController';
import { Item } from '@/components/ui/lists/Item';
import { useDocumentPublicLinkController } from './useDocumentPublicLinkController';
import { designRepoPreviewShareSource, designWorkPreviewShareSource, prepareDesignStorePreview, updateDesignPreviewLink, type DesignRepoShareIntent } from './designPreviewShareSubject';
import { DocumentPublicLinkSection } from './DocumentPublicLinkSection';
import { useDocumentSharedFolderSections } from './DocumentSharedFolderSection';
import type { SharedFolderShareRequest } from '../folders/showSharedFolderShareSheet';
import { DocumentSignedInLinkDetails, useSignedInLinkOperation } from './DocumentSignedInLinkSection';
import { Switch } from '@/components/ui/forms/Switch';
import { useShareGrantRowPresentation } from '@/components/sharing/sharePresentationHost';
import { ReviewedDocumentShareSheet, type ReviewedDocumentShareSelection } from './ReviewedDocumentShareSheet';
import { useLinkedDocumentShareOffer } from './useLinkedDocumentShareOffer';
import { Modal } from '@/modal';
import { Text } from '@/components/ui/text/Text';
import { useStorePublishDestinations } from '@/components/store/publish/useStorePublishDestinations';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useDesignCloudLinkDestination } from './useDesignCloudLinkDestination';
import { useConnectHappierCloud, useHappierCloudSuggestion } from '@/components/account/auth/useHappierCloudSuggestion';

export type DocumentShareSheetProps = Readonly<{
    artifactId: string;
    kind: DocumentShareKind;
    /** Everyone who can view this document can comment on it: only the document itself tells prose from code. */
    readersComment?: boolean;
    description?: string;
    ownerNote?: string;
    /** A saved-copy handoff stays bound to the Account that acknowledged it. */
    scope?: ServerAccountScope;
    /** The document's in-app route for Copy link; the sheet adds the Home it lives on. */
    linkPath?: string;
    /** The host's existing copy hand-off (for example a workflow's JSON export). */
    onSendCopy?: () => void;
    name?: string;
    presentation?: ShareSheetPresentation;
    onRequestClose?: () => void;
    testID?: string;
    reviewedSelection?: ReviewedDocumentShareSelection;
    /** The revision being shared: a Design Work publishes its frozen guest preview at exactly this one. */
    revision?: ArtifactRevisionV1;
    /** The sharer's own Project the document is linked to: a new shared folder starts there. */
    projectKey?: string;
    /** The item is end-to-end encrypted (its stored data key says so): the summary says it is sealed to each person. */
    sealed?: boolean;
    /** The presenting card's head takes Copy link and the level meanings (see `ShareSheetProps.publishHeaderActions`). */
    publishHeaderActions?: (actions: React.ReactNode) => void;
    /** The presenting card shows the item's folder in this sheet's place (see `DocumentSharedFolderSectionProps`). */
    openFolderSharing?: (request: SharedFolderShareRequest) => void;
}>;

function useDocumentStorePublication({ scope, name, artifactId, design, enabled }: Readonly<{
    scope: ServerAccountScope;
    name?: string;
    artifactId?: string;
    design?: string | DesignRepoShareIntent;
    enabled: boolean;
}>) {
    const { destinations: publishDestinations, loading: publishDestinationsLoading } = useStorePublishDestinations(scope, enabled);
    const canPublishToStore = enabled && !publishDestinationsLoading;
    const freezeRequest = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => freezeRequest.current?.abort(),
        [canPublishToStore, artifactId, design, scope.accountId, scope.serverId]);
    return canPublishToStore ? {
        ...(publishDestinations.length > 0
            ? { label: t('capabilities.store.community.publish.entry'), description: t('shareSheet.documents.publishDescription') }
            : { label: t('capabilities.store.community.publish.destinationFile'),
                description: t('capabilities.store.community.publish.destinationFileHint') }),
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
                if (signal.aborted || (!design && !artifactId)) return;
                const designPreview = design ? await prepareDesignStorePreview(scope, design, signal) : null;
                const frozen = designPreview
                    ?? (!design && artifactId ? await freezeArtifactForStore(scope, artifactId, signal) : null);
                if (signal.aborted) return;
                if (!frozen) {
                    Modal.alert(t('common.error'), fallback);
                    return;
                }
                const recordPublishedAs = designPreview?.recordPublishedAs
                    ?? (artifactId ? (receipt: StorePublishedAsV1) => recordArtifactPublishedAs(scope, artifactId, receipt) : undefined);
                const onPublished = frozen.publishedAs || !recordPublishedAs ? undefined
                    : ({ indexUrl, slug }: { indexUrl: string; slug: string }) => recordPublishedAs({ indexUrl, listingId: slug });
                showStorePublishSheet({
                    scope,
                    name: name ?? frozen.name,
                    publication: frozen.publication,
                    destinations: publishDestinations,
                    publishedAs: frozen.publishedAs,
                    onPublished,
                });
            } catch (error) {
                if (!signal.aborted) Modal.alert(t('common.error'),
                    resolveActionExecutionErrorMessage(parseActionExecuteFailure(error), fallback));
            } finally {
                freezeRequest.current = null;
            }
        },
        hasIndex: publishDestinations.length > 0,
    } : undefined;
}

const DEFAULT_TEST_ID = 'document-share-editor';
function ScopedDocumentShareSheet(props: DocumentShareSheetProps & Readonly<{ scope: ServerAccountScope }>): React.ReactElement {
    const controller = useDocumentShareController({ artifactId: props.artifactId, kind: props.kind, scope: props.scope,
        reviewLinked: true });
    const linkedDocuments = useLinkedDocumentShareOffer({ scope: props.scope, kind: props.kind, linked: controller.linked,
        grants: controller.model.grants });
    const publicLinkEnabled = useFeatureEnabled('sharing.public', { scopeKind: 'spawn', serverId: props.scope.serverId });
    const sharingPolicy = getArtifactKindPolicyV1(props.kind);
    const suggestCloudPublish = useHappierCloudSuggestion(props.scope, 'happierCloud.publishToCommunity');
    const suggestCloudLinks = useHappierCloudSuggestion(props.scope, 'happierCloud.hostLinks');
    const connectCloud = useConnectHappierCloud(props.onRequestClose);
    const workPreview = props.kind === DESIGN_WORK_ARTIFACT_KIND_V1;
    const anonymousKind = workPreview ? DESIGN_PREVIEW_ARTIFACT_KIND_V1 : props.kind;
    const publicLinkAllowed = publicLinkEnabled && getArtifactKindPolicyV1(anonymousKind).publicLinkAllowed;
    const signedInLinkAllowed = sharingPolicy.signedInLinkAllowed;
    const canManageLinks = controller.model.owner !== null && controller.model.editable
        && !controller.loading && !controller.issue && !controller.model.stale;
    const note = canManageLinks ? props.ownerNote ?? (workPreview ? t('shareSheet.documents.notes.builtPictures') : undefined) : undefined;
    const canManagePublicLink = publicLinkAllowed && canManageLinks;
    const signedInRow = signedInLinkAllowed && canManageLinks;
    const { artifactId, scope } = props;
    const workSource = React.useMemo(() => workPreview ? designWorkPreviewShareSource(scope, artifactId, props.revision) : undefined,
        [workPreview, scope.serverId, scope.accountId, artifactId, props.revision]);
    const workSubject = React.useMemo(() => workSource?.(), [workSource]);
    const publishToStore = useDocumentStorePublication({
        scope, name: props.name, artifactId, design: workPreview ? artifactId : undefined,
        enabled: getArtifactKindPolicyV1(anonymousKind).storePublishAllowed
            && controller.model.owner !== null && (!workPreview || controller.model.editable)
            && !controller.loading && !controller.issue && !controller.model.stale,
    });
    const showCloudPublishSuggestion = publishToStore && !publishToStore.hasIndex && suggestCloudPublish;
    const linkDestination = useDesignCloudLinkDestination(scope, workPreview && canManagePublicLink);
    const cloud = linkDestination.cloud;
    const cloudSubject = React.useMemo(() => cloud ? workSource?.(cloud.destination) : undefined, [cloud, workSource]);
    const cloudSelected = linkDestination.selection === 'cloud';
    const homeLink = useDocumentPublicLinkController({ artifactId, scope, kind: anonymousKind, subject: workSubject,
        enabled: !cloudSelected && publicLinkAllowed && controller.canLoadPublicLink, canManage: canManagePublicLink });
    const cloudLink = useDocumentPublicLinkController({ artifactId, scope, subject: cloudSubject, cloud,
        enabled: cloudSelected && controller.canLoadPublicLink, canManage: cloud !== undefined });
    const publicLink = cloudSelected ? cloudLink : homeLink;
    const signedInLink = useDocumentPublicLinkController({ artifactId, scope, kind: props.kind, audience: 'signed_in',
        enabled: signedInLinkAllowed && controller.canLoadPublicLink, canManage: signedInRow });
    const signedInOperation = useSignedInLinkOperation(!signedInLink.loaded || signedInLink.loading || signedInLink.readOnly);
    const existingPreviewId = publicLink.publication?.subject.id;
    const existingPreviewShareId = publicLink.publication?.id;
    const updatePreview = anonymousKind === DESIGN_PREVIEW_ARTIFACT_KIND_V1 && canManagePublicLink && existingPreviewId && existingPreviewShareId
        ? (isCurrent: () => boolean, photoDelivery: DesignPreviewPhotoDeliveryV1) => updateDesignPreviewLink(scope, existingPreviewId, isCurrent, photoDelivery,
            cloudSelected && cloud ? { destination: cloud.destination, shareId: existingPreviewShareId } : undefined) : undefined;
    const { sections: folderSections, confirmedOutsideSharedFolder } = useDocumentSharedFolderSections({ scope: props.scope, artifactId: props.artifactId, kind: props.kind,
        editable: controller.model.editable, hasInheritedAudience: controller.hasInheritedAudience, onRemovedFromSharedFolder: controller.onRemovedFromSharedFolder, reloadGrants: controller.reloadGrants,
        ...(props.openFolderSharing ? { openFolderSharing: props.openFolderSharing } : {}),
        ...(props.projectKey ? { projectKey: props.projectKey } : {}) });
    const now = Date.now();
    const publicLinkActive = isStoredContentPublicShareActiveV1(publicLink.publication, now);
    const publicLinkState = publicLink.error ? t('common.error')
        : !publicLink.loaded ? t('common.loading')
            : t(publicLinkActive ? 'common.on' : publicLink.publication ? 'approvals.status.expired' : 'common.off');
    const signedInLinkOn = signedInRow && signedInLink.publication !== null;
    // That link's key is known only here and now. Later the row offers a new link, not an address only members can open.
    const joinLinkUnknown = signedInLinkOn && !signedInLink.shareUrl;
    const baseAdapter = createDocumentShareAdapter({
        artifactId: props.artifactId,
        kind: props.kind,
        readersComment: props.readersComment,
        description: note ? [props.description, note].filter(Boolean).join('\n') : props.description,
        grants: controller.grants,
        grantRows: controller.model.grants,
        privateChoices: controller.privateChoices,
        ...(linkedDocuments.offer ? { linkedDocuments: linkedDocuments.offer } : {}),
        ...(props.linkPath && !joinLinkUnknown ? { linkPath: homeShareLinkPath(props.linkPath, props.scope.serverId) } : {}),
        ...(props.onSendCopy ? { sendCopy: props.onSendCopy } : {}),
        loading: controller.loading,
        ...(controller.issue ? { issue: controller.issue } : {}),
        ...(controller.notice ? { notice: controller.notice } : {}),
        readOnly: !controller.loading && !controller.issue && !controller.model.editable,
        retryContent: controller.retryContent,
    });
    // Who can open it: the owner and every direct grant with somebody who holds a key, people and Teams (a Team group counts with the Teams).
    const openGrants = controller.grants.filter(grant => !grant.readiness || grant.readiness.readyCount > 0);
    const teamGrants = openGrants.filter(grant => grant.principal.kind !== 'account').length;
    const audienceFact = t('shareSheet.documents.audience', {
        people: (controller.model.owner ? 1 : 0) + openGrants.length - teamGrants, teams: teamGrants });
    const settled = !controller.loading && !controller.issue;
    // The public link adds everyone who holds it, which no count of people covers. Until it is read, nothing is claimed.
    const destinations = cloud ? [homeLink, cloudLink] : [homeLink];
    const publicLinkOn = canManagePublicLink && destinations.some(link => !link.error && (
        isStoredContentPublicShareActiveV1(link.publication, now)
        || link.activeDesignLinks?.some(publication => isStoredContentPublicShareActiveV1(publication, now))));
    const publicLinkUnknown = canManagePublicLink && destinations.some(link => !link.loaded || link.error);
    // A shared folder may give access even when the caller cannot see the folder.
    const signedInLinkUnknown = signedInRow && (!signedInLink.loaded || signedInLink.error);
    const directAudienceOnly = settled && confirmedOutsideSharedFolder && !controller.hasInheritedAudience
        && !publicLinkOn && !publicLinkUnknown && !signedInLinkOn && !signedInLinkUnknown;
    const accessFact = publicLinkOn ? t(workPreview ? 'shareSheet.documents.guestPreview.emptyBody' : 'shareSheet.documents.anyoneWithPublicLink')
        : directAudienceOnly ? audienceFact : null;
    const shownFolderSections = settled ? folderSections : NO_SECTIONS;
    const adapter = {
        ...baseAdapter,
        ...(publishToStore ? { publishToStore } : {}),
        ...(signedInRow && signedInLink.shareUrl ? { linkUrl: signedInLink.shareUrl } : {}),
        sections: (context: Parameters<NonNullable<typeof baseAdapter.sections>>[0]) => {
            const base = baseAdapter.sections?.(context) ?? {};
            const signedIn: SelectionListSectionDescriptor | null = !signedInRow || context.directoryKind ? null : { kind: 'static', id: 'signed-in-link',
                options: [{ id: 'signed-in-link', testID: `${context.idPrefix}document-share-signed-in-link-row`,
                    label: t('shareSheet.documents.signedInLink.title'), subtitleLines: 2,
                    // A link that could not be read says why, with its details, under the row.
                    subtitle: signedInLink.error ? undefined
                        : signedInLink.pendingApproval ? t('approvals.title')
                        : t(signedInLinkOn ? 'shareSheet.documents.signedInLink.on'
                            : directAudienceOnly ? 'shareSheet.documents.signedInLink.off' : 'common.off'),
                    loading: signedInOperation.pending, rightAccessoryOutsidePressable: true,
                    rightAccessory: () => signedInLink.error
                        ? <ShareRowAction useHost={useShareGrantRowPresentation} label={t('common.retry')} endsRow
                            testID={`${context.idPrefix}document-share-signed-in-link-retry`} onPress={signedInLink.reload} />
                        : signedInLink.pendingApproval
                            ? <ShareRowAction useHost={useShareGrantRowPresentation} label={t('common.open')} endsRow
                                testID={`${context.idPrefix}document-share-signed-in-link-approval`} onPress={signedInLink.openPendingApproval} />
                            : <Switch testID={`${context.idPrefix}document-share-signed-in-link`} value={signedInLinkOn}
                                accessibilityLabel={t('shareSheet.documents.signedInLink.title')}
                                disabled={!signedInLink.loaded || signedInLink.loading || signedInLink.readOnly || signedInOperation.pending}
                                onValueChange={enabled => { void signedInOperation.perform(async () => {
                                    if (enabled) await signedInLink.create(); else await signedInLink.remove();
                                }); }} />,
                    ...(signedInLinkOn || signedInOperation.failure || signedInLink.error ? { expandedContentVisibility: 'always' as const, expandedContentInset: 'text' as const,
                    expandedContent: () => <DocumentSignedInLinkDetails value={signedInLinkOn} shareUrl={signedInLink.shareUrl} issue={signedInLink.issue}
                        scope={props.scope} idPrefix={context.idPrefix} operation={signedInOperation}
                        note={t('botTemplates.signedInLinkKeepsAccess')}
                        presentFailure={signedInLink.presentFailure} disabled={!signedInLink.loaded || signedInLink.loading || signedInLink.readOnly}
                        onReplace={async () => { await signedInLink.create(); }} /> } : {}) }] };
            const cloudPublish: SelectionListSectionDescriptor | null = showCloudPublishSuggestion && !context.directoryKind
                ? { kind: 'static', id: 'connect-cloud-to-publish', options: [{
                    id: 'connect-cloud-to-publish', testID: `${context.idPrefix}document-share-publish-connect-cloud`,
                    label: t('capabilities.store.community.publish.connectCloud'), onSelect: connectCloud,
                }] }
                : null;
            return { ...base,
                ...(signedIn ? { afterAccess: [...base.afterAccess ?? [], signedIn] } : {}),
                ...(!context.directoryKind && (shownFolderSections.length || cloudPublish)
                    ? { trailing: [...base.trailing ?? [], ...shownFolderSections, ...(cloudPublish ? [cloudPublish] : [])] } : {}) };
        },
        // A sheet with people to manage opens on the People composition (and a guest link's tab); grants apply as made.
        ...(canManagePublicLink || signedInRow ? {
            composition: 'people' as const,
            summary: [
                { icon: props.description ? 'info' as const : 'live' as const, text: props.description ?? t('shareSheet.documents.summary.live') },
                ...(note ? [{ icon: props.ownerNote ? 'info' as const : 'image' as const, text: note }] : []),
                ...(props.sealed ? [{ icon: 'lock' as const, text: t('shareSheet.documents.summary.sealed') }] : []),
                ...(settled && accessFact ? [{ icon: 'users' as const, text: accessFact }] : []),
            ],
        } : {}),
        ...(canManagePublicLink ? { publicLink: {
            placement: 'tab' as const,
            ...(publicLink.loaded && !publicLink.error && publicLink.publication ? { tabDetail: publicLinkState } : {}),
            stateLabel: publicLinkState,
            renderContent: (context: Parameters<NonNullable<typeof baseAdapter.sections>>[0]) => <DocumentPublicLinkSection
                    key={`${publicLink.scopeKey}:${publicLink.publication?.id ?? 'off'}:${publicLink.publication?.updatedAt ?? ''}`}
                    link={publicLink} idPrefix={context.idPrefix} publishCommit={context.publishCommit} kind={anonymousKind} updatePreview={updatePreview}
                    destination={cloud ? linkDestination : undefined}
                    onConnectCloud={workPreview && suggestCloudLinks && !cloud ? connectCloud : undefined} workVersion={workPreview ? props.revision?.bodyVersion : undefined} />,
        } } : {}),
    };
    return <>
        {linkedDocuments.run}
        <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={controller.actions} adapter={adapter}
            resolveLinkPath={path => resolvePublicShareApplicationUrl(path, props.scope.serverId)}
            presentation={props.presentation ?? 'full'} onRequestClose={props.onRequestClose} testID={props.testID ?? DEFAULT_TEST_ID}
            {...(props.publishHeaderActions ? { publishHeaderActions: props.publishHeaderActions } : {})} />
    </>;
}

const NO_SECTIONS: readonly SelectionListSectionDescriptor[] = Object.freeze([]);
const noop = () => {};
const UNSCOPED_ACTIONS: ShareSheetActions = {
    setQuery: noop, retryDirectory: noop, loadMore: noop, addPrincipal: noop, retryMutation: noop,
    setAccessLevel: noop, requestRemove: noop, confirmRemove: noop, cancelRemove: noop, explain: noop,
};
const UNSCOPED_MODEL: ShareSheetModel = {
    revision: 0, editable: false, stale: false, owner: null, grants: [], directory: { query: '', sections: [] },
};

type RepoDocumentShareSheetProps = Readonly<{ scope: ServerAccountScope; repo: DesignRepoShareIntent; onRequestClose?: () => void }>;

function RepoDocumentLink({ scope, repo, onRequestClose }: RepoDocumentShareSheetProps): React.ReactElement {
    const enabled = useFeatureEnabled('sharing.public', { scopeKind: 'spawn', serverId: scope.serverId });
    const source = React.useMemo(() => designRepoPreviewShareSource(scope, repo), [scope, repo]);
    const subject = React.useMemo(() => source(), [source]);
    const kind = DESIGN_PREVIEW_ARTIFACT_KIND_V1;
    const publishToStore = useDocumentStorePublication({ scope, name: repo.name, design: repo, enabled: true });
    const linkDestination = useDesignCloudLinkDestination(scope, enabled);
    const suggestCloudLinks = useHappierCloudSuggestion(scope, 'happierCloud.hostLinks');
    const connectCloud = useConnectHappierCloud(onRequestClose);
    const cloud = linkDestination.cloud;
    const cloudSubject = React.useMemo(() => source(cloud?.destination), [source, cloud]);
    const cloudSelected = linkDestination.selection === 'cloud';
    const homeLink = useDocumentPublicLinkController({ scope, kind, subject, enabled: enabled && !cloudSelected, canManage: enabled });
    const cloudLink = useDocumentPublicLinkController({ scope, subject: cloudSubject, cloud,
        enabled: cloudSelected, canManage: cloud !== undefined });
    const link = cloudSelected ? cloudLink : homeLink;
    const previewId = link.publication?.subject.id;
    const existingPreviewShareId = link.publication?.id;
    const updatePreview = previewId && existingPreviewShareId
        ? (isCurrent: () => boolean, photoDelivery: DesignPreviewPhotoDeliveryV1) => updateDesignPreviewLink(scope, previewId, isCurrent, photoDelivery,
            cloudSelected && cloud ? { destination: cloud.destination, shareId: existingPreviewShareId } : undefined) : undefined;
    return <>
        {publishToStore ? <Item testID="document-share-publish-to-store" title={publishToStore.label}
            subtitle={publishToStore.description} onPress={publishToStore.onOpen} /> : null}
        {enabled ? <DocumentPublicLinkSection key={`${link.scopeKey}:${link.publication?.id ?? 'off'}:${link.publication?.updatedAt ?? ''}`}
        link={link} kind={kind} idPrefix="" updatePreview={updatePreview}
        destination={cloud ? linkDestination : undefined} onConnectCloud={suggestCloudLinks && !cloud ? connectCloud : undefined} />
            : <Text>{t('shareSheet.documents.errors.unavailable')}</Text>}
    </>;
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
