import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import * as React from 'react';
import { getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, type DesignPreviewPhotoDeliveryV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { isStoredContentPublicShareActiveV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { useActiveServerAccountScope, useArtifact } from '@/sync/domains/state/storage';
import type { StorePublishedAsV1 } from '@happier-dev/protocol/registries';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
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
import { designRepoPreviewShareSource, designRepoShareKey, designWorkPreviewShareSource, openDesignRepoStoreLink, prepareDesignStorePreview, resolveDesignShareAlbum, saveDesignReviewQuestion, updateDesignPreviewLink, type DesignRepoShareIntent } from './designPreviewShareSubject';
import { useShareViewerProfile } from '../useShareViewerProfile';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { DocumentPublicLinkSection } from './DocumentPublicLinkSection';
import { useDocumentSharedFolderSections } from './DocumentSharedFolderSection';
import { DesignAlbumQuestionField, describeDesignAlbum, type DesignAlbumShare } from './DesignAlbumShare';
import type { SharedFolderShareRequest } from '../folders/showSharedFolderShareSheet';
import { DocumentSignedInLinkDetails, useSignedInLinkOperation } from './DocumentSignedInLinkSection';
import { Switch } from '@/components/ui/forms/Switch';
import { useShareGrantRowPresentation } from '@/components/sharing/sharePresentationHost';
import { ReviewedDocumentShareSheet, type ReviewedDocumentShareSelection } from './ReviewedDocumentShareSheet';
import { useLinkedDocumentShareOffer } from './useLinkedDocumentShareOffer';
import { useChartShareParts } from './useChartShareParts';
import { Modal } from '@/modal';
import { Text } from '@/components/ui/text/Text';
import { alertStorePreparationFailure } from '@/components/store/publish/alertStorePreparationFailure';
import { readArtifactPublishedAs } from '@/components/store/publish/storePublication';
import { useStorePublishDestinations } from '@/components/store/publish/useStorePublishDestinations';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useDesignCloudLinkDestination } from './useDesignCloudLinkDestination';
import { useConnectHappierCloud, useHappierCloudSuggestion } from '@/components/account/auth/useHappierCloudSuggestion';
import { describePublicLinkState } from '@/components/sessions/collaboration/SessionPublicLinkSection';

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
    designAlbum?: Readonly<{ photoCount: number; reviewQuestion?: string }>;
    /** The Artifacts browser opens Share from a listed header, before Design has opened its scene. */
    readDesignAlbum?: true;
    presentation?: ShareSheetPresentation;
    onRequestClose?: () => void;
    testID?: string;
    reviewedSelection?: ReviewedDocumentShareSelection;
    /** The revision being shared: a Design Work publishes its frozen guest preview at exactly this one. */
    revision?: ArtifactRevisionV1;
    previousPictureMayRemain?: true;
    readPictureWarning?: (signal: AbortSignal) => Promise<boolean>;
    /** The sharer's own Project the document is linked to: a new shared folder starts there. */
    projectKey?: string;
    /** The item is end-to-end encrypted (its stored data key says so): the summary says it is sealed to each person. */
    sealed?: boolean;
    /** The presenting card's head takes Copy link and the level meanings (see `ShareSheetProps.publishHeaderActions`). */
    publishHeaderActions?: (actions: React.ReactNode) => void;
    /** The presenting card shows the item's folder in this sheet's place (see `DocumentSharedFolderSectionProps`). */
    openFolderSharing?: (request: SharedFolderShareRequest) => void;
}>;

type PendingSourceLink = {
    receipt: StorePublishedAsV1;
    writing?: Promise<boolean>;
};

// A committed Store receipt outlives either share sheet until linked on its exact source.
const pendingSourceLinks = new Map<string, PendingSourceLink>();

function saveStoreSourceLink(
    key: string, receipt: StorePublishedAsV1, write: (receipt: StorePublishedAsV1) => Promise<boolean>,
): Promise<boolean> {
    const pending = pendingSourceLinks.get(key) ?? { receipt };
    if (pending.receipt.indexUrl !== receipt.indexUrl || pending.receipt.listingId !== receipt.listingId) return Promise.resolve(false);
    pendingSourceLinks.set(key, pending);
    return pending.writing ??= Promise.resolve().then(() => write(pending.receipt)).then(saved => {
        if (saved) pendingSourceLinks.delete(key);
        return saved;
    }).finally(() => { pending.writing = undefined; });
}

function useDocumentStorePublication({ scope, name, artifactId, design, enabled, onNavigate }: Readonly<{
    scope: ServerAccountScope;
    name?: string;
    artifactId?: string;
    design?: string | DesignRepoShareIntent;
    enabled: boolean;
    onNavigate?: () => void;
}>) {
    const { destinations: publishDestinations, loading: publishDestinationsLoading } = useStorePublishDestinations(scope, enabled);
    // A listed item stays with its listing: the publish step says why that Store can't be used now.
    const listed = readArtifactPublishedAs(useArtifact(artifactId ?? null)?.rawHeader ?? {}) !== undefined;
    const canPublishToStore = enabled && !publishDestinationsLoading;
    const freezeRequest = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => freezeRequest.current?.abort(),
        [canPublishToStore, artifactId, design, scope.accountId, scope.serverId]);
    const open = async () => {
        if (freezeRequest.current) return;
        const request = new AbortController();
        freezeRequest.current = request;
        const { signal } = request;
        let linkingSource = false;
        try {
            const [{ freezeArtifactForStore, recordArtifactPublishedAs }, { showStorePublishSheet }] = await Promise.all([
                import('@/components/store/publish/freezeArtifactForStore'),
                import('@/components/store/publish/showStorePublishSheet'),
            ]);
            if (signal.aborted) return;
            const repo = typeof design === 'object' ? design : undefined;
            const sourceArtifactId = artifactId ?? (typeof design === 'string' ? design : undefined);
            const source = repo ? {
                key: serverAccountScopedResourceKey(scope, 'design-repository', designRepoShareKey(repo.ref)),
                write: (receipt: StorePublishedAsV1) => openDesignRepoStoreLink(scope, repo.ref).recordPublishedAs(receipt),
            } : sourceArtifactId ? {
                key: serverAccountScopedResourceKey(scope, 'artifact', sourceArtifactId),
                write: (receipt: StorePublishedAsV1) => recordArtifactPublishedAs(scope, sourceArtifactId, receipt),
            } : null;
            if (!source) return;
            const { key, write } = source;
            const pending = pendingSourceLinks.get(key);
            if (pending) {
                linkingSource = true;
                if (!await saveStoreSourceLink(key, pending.receipt, write)) throw new Error('store_source_link_failed');
                linkingSource = false;
                if (signal.aborted) return;
            }
            const designPreview = design ? await prepareDesignStorePreview(scope, design, signal) : null;
            const frozen = designPreview
                ?? (!design && artifactId ? await freezeArtifactForStore(scope, artifactId, signal) : null);
            if (signal.aborted) return;
            if (!frozen) {
                Modal.alert(t('common.error'), t('capabilities.store.community.publish.errors.invalid_payload'));
                return;
            }
            const onPublished = frozen.publishedAs ? undefined
                : ({ indexUrl, slug }: { indexUrl: string; slug: string }) => saveStoreSourceLink(key, { indexUrl, listingId: slug }, write);
            showStorePublishSheet({
                scope,
                name: name ?? frozen.name,
                publication: frozen.publication,
                destinations: publishDestinations,
                publishedAs: frozen.publishedAs,
                onPublished,
                onNavigate,
            });
        } catch (error) {
            if (!signal.aborted) alertStorePreparationFailure(error, () => { void open(); }, linkingSource);
        } finally {
            freezeRequest.current = null;
        }
    };
    return canPublishToStore ? {
        ...(publishDestinations.length > 0 || listed
            ? { label: t('capabilities.store.community.publish.entry'), description: t('shareSheet.documents.publishDescription') }
            : { label: t('capabilities.store.community.publish.destinationFile'),
                description: t('capabilities.store.community.publish.destinationFileHint') }),
        onOpen: open,
        hasIndex: publishDestinations.length > 0,
    } : undefined;
}

function useDesignAlbumQuestion(scope: ServerAccountScope, artifactId: string,
    startingQuestion: string, revision: ArtifactRevisionV1 | undefined) {
    const [saved, setSaved] = React.useState(startingQuestion);
    const [error, setError] = React.useState<string | null>(null);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const current = React.useRef({ question: startingQuestion, revision });
    const draft = React.useRef(startingQuestion);
    const setReviewQuestion = React.useCallback((question: string) => { draft.current = question.trim(); }, []);
    // Leaving the field and pressing Create save at the same moment: one after the other, each on the revision before it.
    const writing = React.useRef<Promise<unknown>>(Promise.resolve());
    const store = React.useCallback((isCurrent: () => boolean, fallbackRevision?: ArtifactRevisionV1) => {
        const next = writing.current.then(async () => {
            const question = draft.current;
            const expected = current.current.revision ?? fallbackRevision;
            if (question === current.current.question) return { ok: true as const, revision: expected, question };
            if (!expected) return { ok: false as const, code: 'invalid_action_input', reason: 'invalid_action_input' };
            const outcome = await saveDesignReviewQuestion({ serverId: scope.serverId, accountId: scope.accountId }, artifactId, expected, question, isCurrent);
            if (!outcome.ok) return outcome;
            current.current = { question, revision: outcome.revision };
            setSaved(question);
            return { ...outcome, question };
        });
        writing.current = next.catch(() => undefined);
        return next;
    }, [scope.serverId, scope.accountId, artifactId]);
    const commit = React.useCallback(async () => {
        const fallback = t('shareSheet.album.notSaved');
        try {
            const outcome = await store(() => mounted.current);
            if (mounted.current) setError(outcome.ok ? null : resolveActionExecutionErrorMessage(
                { ...outcome, errorCode: outcome.code, error: 'message' in outcome && outcome.message ? outcome.message : outcome.reason }, fallback));
            return outcome.ok;
        } catch (failure) {
            if (mounted.current) setError(resolveActionExecutionErrorMessage(parseActionExecuteFailure(failure), fallback));
            return false;
        }
    }, [store]);
    const review = React.useMemo(() => ({ draft: () => draft.current, save: store }), [store]);
    return { question: { saved, error, setReviewQuestion, commit }, review };
}

function useDesignShareName(profile: Parameters<typeof formatAccountDisplayName>[0] | null, album: boolean) {
    const sharerName = album && profile ? formatAccountDisplayName(profile) ?? undefined : undefined;
    const current = React.useRef(sharerName);
    current.current = sharerName;
    return { sharerName, readSharerName: React.useCallback(() => current.current, []) };
}

const DEFAULT_TEST_ID = 'document-share-editor';
function ScopedDocumentShareSheet(props: DocumentShareSheetProps & Readonly<{ scope: ServerAccountScope }>): React.ReactElement {
    const controller = useDocumentShareController({ artifactId: props.artifactId, kind: props.kind, scope: props.scope,
        reviewLinked: true });
    const linkedDocuments = useLinkedDocumentShareOffer({ scope: props.scope, kind: props.kind, linked: controller.linked,
        grants: controller.model.grants });
    const chartParts = useChartShareParts({ scope: props.scope, artifactId: props.artifactId, kind: props.kind, controller,
        onRequestClose: props.onRequestClose });
    const publicLinkEnabled = useFeatureEnabled('sharing.public', { scopeKind: 'spawn', serverId: props.scope.serverId });
    const sharingPolicy = getArtifactKindPolicyV1(props.kind);
    const suggestCloudPublish = useHappierCloudSuggestion(props.scope, 'happierCloud.publishToCommunity');
    const suggestCloudLinks = useHappierCloudSuggestion(props.scope, 'happierCloud.hostLinks');
    const connectCloud = useConnectHappierCloud(props.onRequestClose);
    const workPreview = props.kind === DESIGN_WORK_ARTIFACT_KIND_V1;
    const anonymousKind = workPreview ? DESIGN_PREVIEW_ARTIFACT_KIND_V1 : props.kind;
    const publicLinkAllowed = publicLinkEnabled && getArtifactKindPolicyV1(anonymousKind).publicLinkAllowed;
    const signedInLinkAllowed = sharingPolicy.signedInLinkAllowed;
    const { readPictureWarning } = props;
    const [pictureWarning, setPictureWarning] = React.useState<boolean>();
    React.useEffect(() => {
        if (!readPictureWarning) return;
        const request = new AbortController();
        const settle = (warning: boolean) => { if (!request.signal.aborted) setPictureWarning(warning); };
        void readPictureWarning(request.signal).then(settle, () => settle(false));
        return () => request.abort();
    }, [readPictureWarning]);
    const pictureNote = props.previousPictureMayRemain || pictureWarning ? t('files.pane.page.previousPictureMayRemain') : undefined;
    const loading = controller.loading || (readPictureWarning !== undefined && pictureWarning === undefined);
    const canManageLinks = controller.model.owner !== null && controller.model.editable
        && !loading && !controller.issue && !controller.model.stale;
    const note = canManageLinks ? props.ownerNote ?? (workPreview ? t('shareSheet.documents.notes.builtPictures') : undefined) : undefined;
    const canManagePublicLink = publicLinkAllowed && canManageLinks;
    const signedInRow = signedInLinkAllowed && canManageLinks;
    const { artifactId, scope } = props;
    const { actions } = controller;
    const { question, review } = useDesignAlbumQuestion(scope, artifactId, props.designAlbum?.reviewQuestion ?? '', props.revision);
    const { sharerName, readSharerName } = useDesignShareName(controller.viewerProfile, props.designAlbum !== undefined);
    const album: DesignAlbumShare | undefined = workPreview && props.designAlbum ? { photoCount: props.designAlbum.photoCount, sharerName, question } : undefined;
    const workReview = album ? review : undefined;
    const workSource = React.useMemo(() => workPreview
        ? designWorkPreviewShareSource(scope, artifactId, props.revision, readSharerName, workReview) : undefined,
    [workPreview, scope.serverId, scope.accountId, artifactId, props.revision, readSharerName, workReview]);
    const workLink = React.useMemo(() => workSource?.(), [workSource]);
    const publishToStore = useDocumentStorePublication({
        scope, name: props.name, artifactId, design: workPreview ? artifactId : undefined,
        enabled: getArtifactKindPolicyV1(anonymousKind).storePublishAllowed
            && controller.model.owner !== null && (!workPreview || controller.model.editable)
            && !controller.loading && !controller.issue && !controller.model.stale,
        onNavigate: props.onRequestClose,
    });
    const showCloudPublishSuggestion = publishToStore && !publishToStore.hasIndex && suggestCloudPublish;
    const linkDestination = useDesignCloudLinkDestination(scope, workPreview && canManagePublicLink);
    const cloud = linkDestination.cloud;
    const cloudWorkLink = React.useMemo(() => cloud ? workSource?.(cloud.destination) : undefined, [cloud, workSource]);
    const cloudSelected = linkDestination.selection === 'cloud';
    const homeLink = useDocumentPublicLinkController({ artifactId, scope, kind: anonymousKind, subject: workLink?.subject,
        enabled: !cloudSelected && publicLinkAllowed && controller.canLoadPublicLink, canManage: canManagePublicLink });
    const cloudLink = useDocumentPublicLinkController({ artifactId, scope, subject: cloudWorkLink?.subject, cloud,
        enabled: cloudSelected && controller.canLoadPublicLink, canManage: cloud !== undefined });
    const publicLink = cloudSelected ? cloudLink : homeLink;
    const signedInLink = useDocumentPublicLinkController({ artifactId, scope, kind: props.kind, audience: 'signed_in',
        enabled: signedInLinkAllowed && controller.canLoadPublicLink, canManage: signedInRow });
    const signedInOperation = useSignedInLinkOperation(!signedInLink.loaded || signedInLink.loading || signedInLink.readOnly);
    const existingPreviewId = publicLink.publication?.subject.id;
    const existingPreviewShareId = publicLink.publication?.id;
    const updatePreview = anonymousKind === DESIGN_PREVIEW_ARTIFACT_KIND_V1 && canManagePublicLink && existingPreviewId && existingPreviewShareId
        ? (isCurrent: () => boolean, photoDelivery: DesignPreviewPhotoDeliveryV1 | undefined) => {
            const selected = cloudSelected ? cloudWorkLink : workLink;
            return selected ? selected.refresh(existingPreviewId, existingPreviewShareId, isCurrent, photoDelivery)
                : updateDesignPreviewLink(scope, existingPreviewId, isCurrent, photoDelivery);
        } : undefined;
    const { sections: folderSections, confirmedOutsideSharedFolder } = useDocumentSharedFolderSections({ scope: props.scope, artifactId: props.artifactId, kind: props.kind,
        editable: controller.model.editable, hasInheritedAudience: controller.hasInheritedAudience, onRemovedFromSharedFolder: controller.onRemovedFromSharedFolder, reloadGrants: controller.reloadGrants,
        ...(props.openFolderSharing ? { openFolderSharing: props.openFolderSharing } : {}),
        ...(props.projectKey ? { projectKey: props.projectKey } : {}) });
    const now = Date.now();
    const publicLinkState = publicLink.error ? t('common.error')
        : !publicLink.loaded ? t('common.loading')
            : publicLink.publication ? describePublicLinkState(publicLink.publication) : t('common.off');
    const signedInLinkOn = signedInRow && signedInLink.publication !== null;
    // That link's key is known only here and now. Later the row offers a new link, not an address only members can open.
    const joinLinkUnknown = signedInLinkOn && !signedInLink.shareUrl;
    const baseAdapter = createDocumentShareAdapter({
        artifactId: props.artifactId,
        kind: props.kind,
        readersComment: props.readersComment,
        photoSet: album !== undefined,
        description: [props.description, note, pictureNote].filter(Boolean).join('\n') || undefined,
        grants: controller.grants,
        grantRows: controller.model.grants,
        privateChoices: controller.privateChoices,
        ...(linkedDocuments.offer ? { linkedDocuments: linkedDocuments.offer } : {}),
        ...(chartParts ? { chartParts } : {}),
        ...(props.linkPath && !joinLinkUnknown ? { linkPath: homeShareLinkPath(props.linkPath, props.scope.serverId) } : {}),
        ...(props.onSendCopy ? { sendCopy: props.onSendCopy } : {}),
        loading,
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
    const [onlyGrant] = controller.model.grants;
    const onlyPerson = controller.model.grants.length === 1 && onlyGrant?.principal.ref.kind === 'account' ? onlyGrant.principal.displayName : undefined;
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
    // Whoever is added opens the photos at once: the question they were asked is saved first.
    const sheetActions = !album ? actions : { ...actions,
        addPrincipal: (principal: Parameters<typeof actions.addPrincipal>[0]) => { void question.commit().then(saved => { if (saved) actions.addPrincipal(principal); }); } };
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
            ...(album && controller.model.editable ? { summaryLead: <DesignAlbumQuestionField question={question} testID="document-share-question" /> } : {}),
            summary: [
                ...(album ? [{ icon: 'eye' as const, text: describeDesignAlbum(album, { comments: true, name: onlyPerson }) }] : []),
                { icon: props.description ? 'info' as const : 'live' as const, text: props.description ?? t('shareSheet.documents.summary.live') },
                ...(note ? [{ icon: props.ownerNote ? 'info' as const : 'image' as const, text: note }] : []),
                ...(pictureNote ? [{ icon: 'info' as const, text: pictureNote }] : []),
                ...(props.sealed ? [{ icon: 'lock' as const, text: t('shareSheet.documents.summary.sealed') }] : []),
                ...(settled && accessFact ? [{ icon: 'users' as const, text: accessFact }] : []),
            ],
        } : {}),
        ...(canManagePublicLink ? { publicLink: {
            placement: 'tab' as const,
            ...(publicLink.loaded && !publicLink.error && publicLink.publication ? { tabDetail: publicLinkState } : {}),
            stateLabel: publicLinkState,
            renderContent: (context: Parameters<NonNullable<typeof baseAdapter.sections>>[0]) => <DocumentPublicLinkSection
                    key={`${publicLink.scopeKey}:${publicLink.publication?.id ?? 'off'}:${publicLink.publication?.addressRevision ?? ''}`}
                    link={publicLink} idPrefix={context.idPrefix} publishCommit={context.publishCommit} kind={anonymousKind} updatePreview={updatePreview}
                    album={album} destination={cloud ? linkDestination : undefined}
                    onConnectCloud={workPreview && suggestCloudLinks && !cloud ? connectCloud : undefined} workVersion={workPreview ? props.revision?.bodyVersion : undefined} />,
        } } : {}),
    };
    return <>
        {linkedDocuments.run}
        <ShareSheet host={SHARE_SHEET_HOST} model={controller.model} actions={sheetActions} adapter={adapter}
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
    const profile = useShareViewerProfile(scope);
    const photoCount = 'photoCount' in repo ? repo.photoCount : undefined;
    const { sharerName, readSharerName } = useDesignShareName(profile, photoCount !== undefined);
    const album = photoCount === undefined ? undefined : { photoCount, sharerName };
    const source = React.useMemo(() => designRepoPreviewShareSource(scope, repo, readSharerName), [scope, repo, readSharerName]);
    const subject = React.useMemo(() => source(), [source]);
    const kind = DESIGN_PREVIEW_ARTIFACT_KIND_V1;
    const publishToStore = useDocumentStorePublication({ scope, name: repo.name, design: repo, enabled: true, onNavigate: onRequestClose });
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
        ? (isCurrent: () => boolean, photoDelivery: DesignPreviewPhotoDeliveryV1 | undefined) => updateDesignPreviewLink(scope, previewId, isCurrent, photoDelivery,
            cloudSelected && cloud ? { destination: cloud.destination, shareId: existingPreviewShareId } : undefined, sharerName) : undefined;
    return <>
        {publishToStore ? <Item testID="document-share-publish-to-store" title={publishToStore.label}
            subtitle={publishToStore.description} onPress={publishToStore.onOpen} /> : null}
        {enabled ? <DocumentPublicLinkSection key={`${link.scopeKey}:${link.publication?.id ?? 'off'}:${link.publication?.addressRevision ?? ''}`}
        link={link} kind={kind} idPrefix="" updatePreview={updatePreview} album={album}
        destination={cloud ? linkDestination : undefined} onConnectCloud={suggestCloudLinks && !cloud ? connectCloud : undefined} />
            : <Text>{t('shareSheet.documents.errors.unavailable')}</Text>}
    </>;
}

function ListedDesignWorkShareSheet(props: DocumentShareSheetProps & Readonly<{ scope: ServerAccountScope }>): React.ReactElement | null {
    const { scope: { serverId, accountId }, artifactId, revision } = props;
    const [opened, setOpened] = React.useState<Awaited<ReturnType<typeof resolveDesignShareAlbum>>>();
    React.useEffect(() => {
        const request = new AbortController();
        const { signal } = request;
        const settle = (result: Awaited<ReturnType<typeof resolveDesignShareAlbum>>) => {
            if (!signal.aborted) setOpened(result);
        };
        void resolveDesignShareAlbum({ serverId, accountId }, artifactId, revision, signal).then(settle, () => settle(null));
        return () => request.abort();
    }, [serverId, accountId, artifactId, revision]);
    if (opened === undefined) return null;
    return <ScopedDocumentShareSheet {...props} revision={opened?.revision ?? revision}
        designAlbum={opened?.album ?? undefined} />;
}

function ArtifactDocumentShareSheet(props: DocumentShareSheetProps): React.ReactElement {
    const activeScope = useActiveServerAccountScope();
    const scope = props.scope ?? activeScope;
    if (scope && props.reviewedSelection) return <ReviewedDocumentShareSheet key={`${scope.serverId}:${scope.accountId}:${props.artifactId}`}
        {...props} scope={scope} reviewedSelection={props.reviewedSelection} />;
    if (scope && props.readDesignAlbum && !props.designAlbum) return <ListedDesignWorkShareSheet
        key={`${scope.serverId}:${scope.accountId}:${props.artifactId}:${props.revision?.headerVersion}:${props.revision?.bodyVersion}`} {...props} scope={scope} />;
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
