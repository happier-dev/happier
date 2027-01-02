import { artifactAnonymousPublicCopyKindV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ArtifactActionOutputSchemasV1, type ArtifactActionInputV1, type DesignPreviewFrozenV1, type DesignPreviewPublishedVersionV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readArtifactPublicNetworkPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import type { ArtifactPublicLinkIssuedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import type { CloudDesignPreviewDestinationV1, PublicShareCommentSettingsV1, PublicShareLimitsUpdateV1, StoredContentPublicShareV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { createActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { publicLinkExpiryDate } from '@/components/sharing/publicLinkExpiry';
import { type SessionPublicLinkCreateOptions } from '@/components/sessions/collaboration/useSessionPublicLinkController';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { presentActionExecutionFailure, type FailurePresentationOptions } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { HappyError } from '@/utils/errors/errors';
import { SessionAccessApiError } from '@/sync/api/session/sessionAccessApi';
import { presentSessionAccessFailure } from '@/components/sessions/access/presentSessionAccessFailure';
import { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, type DesignPreviewPhotoDeliveryV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readPublicLinkWorkflowDisclosure } from '../publicLinkEnvironment';
import { readArtifactPublicNetworkResource, type ArtifactPublicNetworkOpenedV1 } from './artifactPublicNetworkPreparation';
import { hasSamePublicLinkNetworkPolicy } from '../PublicLinkNetworkChoice';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { openDesignCloudPreviewDestination, readPublishedDesignPreviewOnCloud } from '@/sync/api/accountDirectory/designCloudPreviewPublicLink';
import { cloudDesignPreviewFailure } from '@/sync/api/accountDirectory/accountServiceDesignPreviewPublicationClient';

type PublicLinkAction = 'artifact.public_link.create' | 'artifact.public_link.list' | 'artifact.public_link.update' | 'artifact.public_link.revoke' | 'artifact.public_link.audit' | 'artifact.get' | 'artifact.update';
/** The owner's link was turned off or replaced elsewhere: asking about it again cannot succeed, the current list can. */
function isPublicLinkGone(error: unknown): boolean {
    const code = parseActionExecuteFailure(error)?.errorCode;
    return code === 'public_share_not_found' || code === 'public_share_unavailable';
}

/** What a Work link's frozen preview shows: when it was frozen and, for an Account Work, which Work version. */
export type DocumentPublicLinkFrozen = DesignPreviewFrozenV1;
type PublicationFacts = Readonly<{
    /** What the copy behind the link asks about its photos. */
    reviewQuestion?: string;
    unsplashPhotoDelivery?: DesignPreviewPhotoDeliveryV1;
    frozen?: DocumentPublicLinkFrozen;
    publishedVersion?: DesignPreviewPublishedVersionV1;
    activeDesignLinks?: readonly StoredContentPublicShareV1[];
    workflowDisclosure?: ReturnType<typeof readPublicLinkWorkflowDisclosure>;
}>;
type State = Readonly<{ publication: StoredContentPublicShareV1 | null; loaded: boolean; loading: boolean; error: boolean; failure?: unknown }> & PublicationFacts;
const EMPTY_STATE: State = { publication: null, loaded: false, loading: false, error: false };

/** Design Work links use the Design owner's frozen preview. Workflow links resolve their served copy in the shared Action. */
export type DocumentPublicLinkSubject = Readonly<{
    key?: string;
    designSourceArtifactId?: string;
    list(isCurrent: () => boolean): Promise<readonly Readonly<{ artifactId: string; frozen?: DocumentPublicLinkFrozen;
        readQuestion?: (served?: DocumentPublicLinkFrozen) => string }>[]>;
    /** What a set of photos asks now; a link whose copy asks something else gets a new copy. */
    reviewQuestion?(): string;
    prepare(request: (actionId: 'artifact.get', input: unknown) => Promise<unknown | null>, isCurrent: () => boolean,
        unsplashPhotoDelivery: DesignPreviewPhotoDeliveryV1 | undefined, existingShare?: StoredContentPublicShareV1): Promise<string | null>;
}>;

type DocumentPublicLinkSource =
    | Readonly<{ artifactId: string; subject?: DocumentPublicLinkSubject }>
    | Readonly<{ artifactId?: never; subject: DocumentPublicLinkSubject & Readonly<{ key: string }> }>;

/** One document's local bearer custody. Publication authority stays with the Action/server owner. */
export function useDocumentPublicLinkController(input: Readonly<{
    scope: ServerAccountScope; enabled: boolean; canManage: boolean;
    kind?: string | null;
    audience?: 'anonymous' | 'signed_in';
    cloud?: Readonly<{ key: string; destination: CloudDesignPreviewDestinationV1 }>;
}> & DocumentPublicLinkSource) {
    const { scope, enabled, canManage, subject } = input;
    const artifactId = input.artifactId ?? null;
    const audience = input.audience ?? 'anonymous';
    const cloudDestination = input.cloud?.destination;
    const cloudHosted = cloudDestination !== undefined;
    const scopeKey = JSON.stringify([scope.serverId, scope.accountId, subject?.key ?? artifactId, audience,
        ...(input.cloud ? [input.cloud.key] : [])]);
    const resource = React.useRef(scopeKey);
    resource.current = scopeKey;
    const router = useDestinationRouter();
    const mounted = React.useRef(true);
    const targetArtifact = React.useRef<{ id: string; preparedPhotoDelivery?: DesignPreviewPhotoDeliveryV1; preparedQuestion?: string } | null>(null);
    const permitted = React.useRef(canManage);
    permitted.current = canManage;
    const readable = React.useRef(enabled);
    readable.current = enabled;
    const revision = React.useRef(0);
    const issued = React.useRef<(ArtifactPublicLinkIssuedV1 & {
        observed?: Pick<StoredContentPublicShareV1, 'createdAt' | 'updatedAt' | 'addressRevision'>;
    }) | null>(null);
    const publication = React.useRef<StoredContentPublicShareV1 | null>(null);
    const [storedState, setState] = React.useState<State>(EMPTY_STATE);
    const [stateScopeKey, setStateScopeKey] = React.useState(scopeKey);
    const state = stateScopeKey === scopeKey ? storedState : EMPTY_STATE;
    // The link this sheet showed was found turned off or replaced elsewhere; it outlives the row's remount and ends with a new link.
    const [gone, setGone] = React.useState(false);
    const [networkPolicy, setNetworkPolicy] = React.useState<ReturnType<typeof readArtifactPublicNetworkPolicyV1> | null>(null);
    const anonymousArtifact = audience === 'anonymous' && artifactId !== null;
    const publishesCopy = anonymousArtifact && artifactAnonymousPublicCopyKindV1(input.kind) !== undefined;
    const workflow = anonymousArtifact && input.kind === WORKFLOW_DEFINITION_ARTIFACT_KIND_V1;
    const visual = anonymousArtifact && (input.kind === 'html' || input.kind === 'widget-definition.v1');
    const [execute] = React.useState(() => createFrontDoorActionExecute(undefined, {
        onPublicLinkIssued: (value) => { if (mounted.current && permitted.current) issued.current = value; },
        resolveReviewLinkMaterial: async ({ artifactId: requestedArtifactId, shareId }, signal) => {
            signal?.throwIfAborted();
            const current = issued.current;
            if (!mounted.current || !permitted.current || !current) return null;
            if (current.audience !== 'anonymous' || requestedArtifactId !== targetArtifact.current?.id || current.shareId !== shareId) {
                return null;
            }
            return { lookupId: current.lookupId, secret: current.secret };
        },
    }));
    const approval = useActionApprovalContinuation({ scopeKey, serverId: scope.serverId, onExecuted: () => {} });
    const isCurrent = React.useCallback(() => mounted.current && permitted.current && resource.current === scopeKey, [scopeKey]);
    const isReadCurrent = React.useCallback(() => mounted.current && readable.current && resource.current === scopeKey, [scopeKey]);
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; issued.current = null; publication.current = null; };
    }, []);
    React.useEffect(() => { if (!canManage) issued.current = null; }, [canManage]);
    React.useEffect(() => {
        issued.current = null;
        targetArtifact.current = null;
        publication.current = null;
        setState(EMPTY_STATE);
        setStateScopeKey(scopeKey);
        setGone(false);
    }, [scopeKey]);

    const apply = React.useCallback((value: StoredContentPublicShareV1 | null, facts?: PublicationFacts,
        readFailure?: Readonly<{ failure: unknown }>) => {
        if (!isReadCurrent()) return;
        const issuedLink = issued.current;
        if (issuedLink) {
            const row = value?.id === issuedLink.shareId ? value : facts?.activeDesignLinks?.find(row => row.id === issuedLink.shareId);
            const observed = issuedLink.observed;
            const sameAddress = row && (!observed || (observed.addressRevision !== undefined || row.addressRevision !== undefined
                ? observed.addressRevision === row.addressRevision
                : observed.createdAt === row.createdAt && observed.updatedAt === row.updatedAt));
            if (row && sameAddress) {
                issuedLink.observed = { createdAt: row.createdAt, updatedAt: row.updatedAt, addressRevision: row.addressRevision };
            } else if (row || !value || facts?.activeDesignLinks !== undefined || value.subject.id === publication.current?.subject.id && value.id !== publication.current?.id) {
                issued.current = null;
            }
        }
        publication.current = value;
        setState(state => ({
            publication: value, loaded: value !== null || !readFailure, loading: false,
            ...(readFailure ? { error: true, failure: readFailure.failure } : { error: false }),
            ...(facts ?? (value?.id === state.publication?.id ? {
                unsplashPhotoDelivery: state.unsplashPhotoDelivery, frozen: state.frozen, publishedVersion: state.publishedVersion,
                reviewQuestion: state.reviewQuestion,
            } : {})),
            activeDesignLinks: facts?.activeDesignLinks ?? (value && value.subject.id === state.publication?.subject.id
                ? state.activeDesignLinks?.map(row => row.subject.id === value.subject.id ? value : row) : undefined),
            workflowDisclosure: facts?.workflowDisclosure === undefined ? state.workflowDisclosure : facts.workflowDisclosure,
        }));
    }, [isReadCurrent]);

    const refreshRef = React.useRef<() => Promise<void>>(async () => {});
    const discardSelectedPublication = React.useCallback((shareId: string) => {
        if (!isReadCurrent() || publication.current?.id !== shareId) return false;
        const activeDesignLinks = state.activeDesignLinks?.filter(row => row.id !== shareId);
        const sibling = activeDesignLinks?.[0] ?? null;
        const finishedPreviewDelivery = !subject && !sibling && publication.current.subject.id === artifactId
            ? state.unsplashPhotoDelivery : undefined;
        targetArtifact.current = sibling ? { id: sibling.subject.id } : null;
        apply(sibling, { activeDesignLinks, unsplashPhotoDelivery: finishedPreviewDelivery });
        return true;
    }, [apply, artifactId, isReadCurrent, state.activeDesignLinks, state.unsplashPhotoDelivery, subject]);
    const reconcileWithdrawnPublication = React.useCallback(async (shareId: string) => {
        if (!discardSelectedPublication(shareId)) return;
        setGone(true);
        await refreshRef.current();
    }, [discardSelectedPublication]);
    const request = React.useCallback(async (actionId: PublicLinkAction, payload: unknown,
        options: Readonly<{ confirmed?: boolean; readOnly?: boolean }> = {},
    ): Promise<unknown | null> => {
        const current = options.readOnly ? isReadCurrent : isCurrent;
        if (!current()) throw new HappyError(t('errors.permissionDenied'), false);
        const result = await (options.confirmed ? execute.confirmed : execute)(actionId, payload, { surface: 'ui', authority: 'present_user',
            serverId: scope.serverId, expectedAccountId: scope.accountId, actionRequestId: randomUUID() });
        if (!current()) return null;
        if (!result.ok) throw createActionExecuteFailureError(result);
        const pending = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
        if (pending.success) {
            approval.requestApproval(createActionApprovalContinuation<unknown, PublicLinkAction>({
                artifactId: pending.data.artifactId, actionId, scope, expectedInput: payload,
                onSucceeded: async () => { if (isCurrent()) await refreshRef.current(); },
                onFailed: (code, failure) => { if (isCurrent()) setState(previous => ({ ...previous, loading: false, error: true,
                    failure: failure ?? { ok: false, errorCode: code, error: code } })); },
            }));
            setState(previous => ({ ...previous, loading: false }));
            return null;
        }
        return result.result;
    }, [approval.requestApproval, execute, isCurrent, isReadCurrent, scope.serverId, scope.accountId]);

    const list = React.useCallback(async (payload: ArtifactActionInputV1<'artifact.public_link.list'>) => {
        const value = await request('artifact.public_link.list', payload, { readOnly: true });
        return value === null ? null : ArtifactActionOutputSchemasV1['artifact.public_link.list'].parse(value);
    }, [request]);

    const openNetworkResource = React.useCallback((opened: ArtifactPublicNetworkOpenedV1) =>
        readArtifactPublicNetworkResource({ opened, scope }), [scope.serverId, scope.accountId]);

    const reload = React.useCallback(async (preferredArtifactId?: string) => {
        if (!enabled || !isReadCurrent()) return;
        const reading = ++revision.current;
        const selectedAtStart = publication.current;
        setState(previous => ({ ...previous, loading: true, error: false, failure: undefined }));
        try {
            const current = () => isReadCurrent() && reading === revision.current;
            async function readPublication(): Promise<(PublicationFacts & { active: StoredContentPublicShareV1 | null }) | null | undefined> {
                const candidates = subject ? await subject.list(current) : artifactId ? [{ artifactId }] : [];
                if (!current()) return undefined;
                const preferred = candidates.find(row => row.artifactId === (preferredArtifactId ?? publication.current?.subject.id));
                const batch = subject && candidates.length > 1 && audience === 'anonymous'
                    ? preferred && !cloudHosted ? [preferred, ...candidates.filter(row => row !== preferred)] : candidates
                    : undefined;
                for (const row of batch ? batch.slice(0, 1) : candidates) {
                    const { artifactId: candidate } = row;
                    if (!current()) return undefined;
                    const response = await list({
                        artifactId: candidate, ...(audience === 'signed_in' ? { audience } : {}),
                        ...(cloudDestination ? { cloudDestination } : {}),
                        ...(batch ? { additionalPreviewArtifactIds: batch.slice(1).map(row => row.artifactId) } : {}),
                        ...(batch && cloudHosted && preferred ? { preferredPreviewArtifactId: preferred.artifactId } : {}),
                    });
                    if (!response || !current()) return undefined;
                    const active = batch && cloudHosted
                        ? response.publicShares.find(row => row.id === response.selectedShareId)
                        : response.publicShares.find(row => row.subject.kind === 'artifact' && (publishesCopy
                            || (batch ? batch.some(({ artifactId }) => row.subject.id === artifactId) : row.subject.id === candidate)));
                    if (!active) {
                        // A finished preview shared by itself keeps its photos, so its choice is needed before the link exists.
                        if (!subject && response.unsplashPhotoDelivery) return { active: null, unsplashPhotoDelivery: response.unsplashPhotoDelivery };
                        continue;
                    }
                    // The served copy states its own facts. A Cloud link reports only Cloud's copy, which a refused
                    // update leaves behind the Home preview; an unstamped Home copy falls back to the Home list.
                    const listed = batch ? batch.find(({ artifactId }) => active.subject.id === artifactId) : row;
                    const served = response.frozen ?? (cloudHosted ? undefined : listed?.frozen);
                    const activeDesignLinks = cloudHosted && batch ? response.publicShares
                        : batch && response.publicShares.length > 1
                            ? candidates.flatMap(({ artifactId }) => response.publicShares.filter(row => row.subject.kind === 'artifact' && row.subject.id === artifactId))
                            : undefined;
                    return { active, activeDesignLinks, unsplashPhotoDelivery: response.unsplashPhotoDelivery, frozen: served, publishedVersion: response.publishedVersion,
                        reviewQuestion: listed?.readQuestion?.(response.frozen) };
                }
                return null;
            }
            const [publicationRead, content] = await Promise.all([
                readPublication(),
                visual || workflow ? request('artifact.get', { artifactId }, { readOnly: true }).then(
                    value => ({ status: 'loaded', value }) as const,
                    (failure: unknown) => ({ status: 'failed', failure }) as const,
                ) : null,
            ]);
            if (!current() || publicationRead === undefined) return;
            if (publicationRead?.active) targetArtifact.current = { id: publicationRead.active.subject.id };
            let disclosure: PublicationFacts['workflowDisclosure'] = null;
            let readFailure: Readonly<{ failure: unknown }> | undefined;
            try {
                if (content?.status === 'failed') throw content.failure;
                if (content?.status === 'loaded') {
                    const opened = ArtifactActionOutputSchemasV1['artifact.get'].parse(content.value).artifact;
                    if (!opened) throw new HappyError(t('session.collaboration.pane.linkLoadFailed'), false);
                    if (workflow) disclosure = readPublicLinkWorkflowDisclosure(opened);
                    if (visual) {
                        const resource = await openNetworkResource(opened);
                        if (!current()) return;
                        setNetworkPolicy(resource.policy);
                    }
                }
            } catch (failure) {
                readFailure = { failure };
            }
            if (!current()) return;
            const selected = publication.current;
            const read = publicationRead?.active ?? null;
            // A settings write can reconcile this same link while the full read is pending.
            const reconciled = selected && selected !== selectedAtStart && selected.id === read?.id ? selected : null;
            const activeDesignLinks = publicationRead?.activeDesignLinks;
            const facts = publicationRead || workflow ? {
                unsplashPhotoDelivery: publicationRead?.unsplashPhotoDelivery, frozen: publicationRead?.frozen,
                publishedVersion: publicationRead?.publishedVersion, reviewQuestion: publicationRead?.reviewQuestion,
                activeDesignLinks: (reconciled
                    ? activeDesignLinks?.map(row => row.id === reconciled.id ? reconciled : row)
                    : activeDesignLinks) ?? (subject ? [] : undefined),
                workflowDisclosure: readFailure ? null : disclosure,
            } : undefined;
            apply(reconciled ?? read, facts, readFailure);
        } catch (failure) {
            if (isReadCurrent() && reading === revision.current) setState(previous => ({ ...previous, loading: false, error: true, failure }));
        }
    }, [apply, artifactId, audience, cloudDestination, cloudHosted, enabled, isReadCurrent, list, request, subject, visual, workflow, publishesCopy, openNetworkResource]);
    refreshRef.current = reload;
    React.useEffect(() => { void reload(); }, [reload]);

    const create = React.useCallback(async (options: SessionPublicLinkCreateOptions = { isConsentRequired: false }) => {
        if (!isCurrent()) throw new HappyError(t('errors.permissionDenied'), false);
        const writing = ++revision.current;
        const current = () => isCurrent() && writing === revision.current;
        const active = publication.current;
        let target = publishesCopy ? artifactId : active?.subject.id ?? artifactId;
        let unsplashPhotoDelivery = state.unsplashPhotoDelivery;
        const question = subject?.reviewQuestion?.();
        if (subject && (!active || (question !== undefined && question !== (state.reviewQuestion ?? '')))) {
            if (!active) unsplashPhotoDelivery = options.networkOff === false ? 'linked_unsplash' : 'embedded';
            const prepared = targetArtifact.current;
            target = !active && prepared && prepared.preparedPhotoDelivery === unsplashPhotoDelivery && prepared.preparedQuestion === question ? prepared.id
                : await subject.prepare(request, current, unsplashPhotoDelivery, active ?? undefined);
            if (!target || !current()) return null;
            targetArtifact.current = { id: target, preparedPhotoDelivery: unsplashPhotoDelivery, preparedQuestion: question };
        }
        if (!target || !current()) return null;
        targetArtifact.current ??= { id: target };
        if (visual) {
            const content = await request('artifact.get', { artifactId });
            if (content === null || !isCurrent()) return null;
            const opened = ArtifactActionOutputSchemasV1['artifact.get'].parse(content).artifact;
            if (!opened) throw new HappyError(t('session.collaboration.pane.linkLoadFailed'), false);
            const resource = await openNetworkResource(opened);
            if (!isCurrent()) return null;
            setNetworkPolicy(resource.policy);
            if (!options.networkOff && (!networkPolicy || !hasSamePublicLinkNetworkPolicy(networkPolicy, resource.policy))) {
                throw new HappyError(t('approvals.staleFailure'), true, { code: 'approval_stale' });
            }
        }
        const expiresAt = publicLinkExpiryDate(options.expiresInDays);
        const settings = { ...(expiresAt === undefined ? {} : { expiresAt }),
            ...(options.maxUses ? { maxUses: options.maxUses } : {}), isConsentRequired: options.isConsentRequired,
            // A preview frozen just now already carries the choice; a replacement link reuses the preview and must carry it itself.
            ...(options.networkOff && (!subject || active) ? { networkOff: true } : {}),
            ...(options.commentMode ? { commentMode: options.commentMode } : {}),
            ...(options.commentVisibility ? { commentVisibility: options.commentVisibility } : {}) };
        const value = await request('artifact.public_link.create', audience === 'signed_in'
            ? { artifactId: target, audience }
            : { artifactId: target, ...settings, ...(cloudDestination ? { cloudDestination } : {}),
                ...(subject?.designSourceArtifactId ? { designSourceArtifactId: subject.designSourceArtifactId } : {}) },
        { confirmed: true }).catch(async (error: unknown) => {
            const code = parseActionExecuteFailure(error)?.errorCode;
            if (cloudDestination && current() && (code === 'cloud_link_destination_outcome_unknown'
                || code === 'conflict' || code === 'invalid_action_output')) {
                await refreshRef.current();
            }
            throw error;
        });
        if (value === null || !isCurrent()) return null;
        const { publicShare, publishedVersion, frozen } = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(value);
        if (issued.current?.shareId === publicShare.id) {
            issued.current.observed = { createdAt: publicShare.createdAt, updatedAt: publicShare.updatedAt, addressRevision: publicShare.addressRevision };
        }
        if (!current()) return publicShare;
        // Creation rotates the one-current share; the exact issued callback owns its new bearer.
        publication.current = null;
        if (publishesCopy) targetArtifact.current = { id: publicShare.subject.id };
        setGone(false);
        // Either its copy was made just now with this question, or the link that was replaced had it already.
        apply(publicShare, { unsplashPhotoDelivery, frozen, publishedVersion, reviewQuestion: question });
        return publicShare;
    }, [apply, artifactId, audience, cloudDestination, isCurrent, request, subject, visual, openNetworkResource, networkPolicy,
        state.unsplashPhotoDelivery, state.reviewQuestion, publishesCopy]);
    /** Whether the link now shows the latest: not when the request waits for an answer or the link is gone. */
    const refreshWorkflow = React.useCallback(async (): Promise<boolean> => {
        const active = publication.current;
        if (!publishesCopy || !artifactId || !active) return false;
        const reading = revision.current;
        const current = () => isCurrent() && reading === revision.current && publication.current === active;
        try {
            const value = await request('artifact.public_link.update', { artifactId, shareId: active.id, refreshContent: true }, { confirmed: true });
            if (value === null || !current()) return false;
            const { publicShare } = ArtifactActionOutputSchemasV1['artifact.public_link.update'].parse(value);
            apply(publicShare);
            return true;
        } catch (error) {
            // Turned off elsewhere: show that instead of the old link.
            if (!current() || !isPublicLinkGone(error)) throw error;
            await reconcileWithdrawnPublication(active.id);
            return false;
        }
    }, [apply, artifactId, isCurrent, reconcileWithdrawnPublication, request, publishesCopy]);
    const remove = React.useCallback(async () => {
        const current = publication.current;
        if (!current) return;
        if (!isCurrent()) throw new HappyError(t('errors.permissionDenied'), false);
        ++revision.current;
        try {
            const value = await request('artifact.public_link.revoke', { artifactId: current.subject.id, shareId: current.id,
                ...(audience === 'signed_in' ? { audience } : {}), ...(cloudDestination ? { cloudDestination } : {}) });
            if (value === null || !isCurrent()) return;
            ArtifactActionOutputSchemasV1['artifact.public_link.revoke'].parse(value);
        } catch (error) {
            // Already off: what the person asked for holds, so show what is current instead of an error.
            if (!isCurrent() || !isPublicLinkGone(error)) throw error;
            await reconcileWithdrawnPublication(current.id);
            return;
        }
        if (isCurrent() && discardSelectedPublication(current.id) && (subject || (publishesCopy && state.error))) {
            await refreshRef.current();
        }
    }, [audience, cloudDestination, discardSelectedPublication, isCurrent, reconcileWithdrawnPublication, request, state.error, subject, publishesCopy]);
    /** Settings change in place: the URL, fragment key and issued bearer stay this sheet's. */
    const updateSettings = React.useCallback(async (settings: PublicShareCommentSettingsV1 & PublicShareLimitsUpdateV1) => {
        const active = publication.current;
        if (!active) return;
        if (!isCurrent()) throw new HappyError(t('errors.permissionDenied'), false);
        const writing = ++revision.current;
        const current = () => isCurrent() && writing === revision.current;
        let saved: StoredContentPublicShareV1;
        try {
            const value = await request('artifact.public_link.update', { artifactId: active.subject.id, shareId: active.id,
                ...settings, ...(cloudDestination ? { cloudDestination } : {}) });
            if (value === null || !isCurrent()) return;
            saved = ArtifactActionOutputSchemasV1['artifact.public_link.update'].parse(value).publicShare;
        } catch (error) {
            if (current()) {
                if (isPublicLinkGone(error)) await reconcileWithdrawnPublication(active.id);
                // A concurrent settings change may have committed even though this one was refused.
                else if (publication.current?.id === active.id) void refreshRef.current();
            }
            throw error;
        }

        function showSettings(row: StoredContentPublicShareV1) {
            if (issued.current?.shareId === row.id && issued.current.observed?.addressRevision === undefined
                && row.addressRevision === undefined && row.updatedAt === saved.updatedAt) {
                issued.current.observed = { createdAt: row.createdAt, updatedAt: row.updatedAt };
            }
            apply(row);
        }
        if (current() && publication.current === active) {
            showSettings(saved);
            return;
        }

        // A superseded response may have committed last. Read this link without taking over link selection.
        while (isCurrent() && publication.current?.id === active.id) {
            const selected = publication.current;
            const response = await list({ artifactId: active.subject.id,
                ...(audience === 'signed_in' ? { audience } : {}), ...(cloudDestination ? { cloudDestination } : {}) })
                .catch((failure: unknown) => ({ failure }));
            if (!isCurrent() || publication.current?.id !== active.id) return;
            if (publication.current !== selected) continue;
            if (response && 'failure' in response) {
                setState(previous => ({ ...previous, error: true, failure: response.failure }));
                return;
            }
            const row = response?.publicShares.find(row => row.id === active.id);
            if (row) showSettings(row);
            else if (response) await reconcileWithdrawnPublication(active.id);
            return;
        }
    }, [apply, audience, cloudDestination, isCurrent, list, reconcileWithdrawnPublication, request]);
    const listAccessLog = React.useCallback(async () => {
        const current = publication.current;
        if (!current || !isCurrent()) throw new HappyError(t('errors.permissionDenied'), false);
        const reading = revision.current;
        const result = await request('artifact.public_link.audit', { artifactId: current.subject.id, shareId: current.id }).catch(async (error: unknown) => {
            if (isCurrent() && reading === revision.current && isPublicLinkGone(error)) await reconcileWithdrawnPublication(current.id);
            throw error;
        });
        if (result === null || !isCurrent()) throw new HappyError(t('errors.permissionDenied'), false);
        return ArtifactActionOutputSchemasV1['artifact.public_link.audit'].parse(result);
    }, [isCurrent, reconcileWithdrawnPublication, request]);
    const presentFailure = React.useCallback((error: unknown,
        detailsAudience: FailurePresentationOptions['detailsAudience'] = 'recipient',
    ): ReturnType<typeof presentSessionAccessFailure> => {
        const failure = parseActionExecuteFailure(error);
        if (!failure) return presentSessionAccessFailure(error);
        const presentation = presentActionExecutionFailure(failure, t('session.collaboration.pane.linkLoadFailed'),
            { safeToRetry: failure.effectAttempted === false, ...(detailsAudience ? { detailsAudience } : {}) });
        const diagnosticDetail = presentation.technicalDetails.filter(detail => detail.key !== 'code')
            .map(detail => `${detail.label}: ${detail.value}`).join('\n') || undefined;
        if (failure.errorCode === 'public_share_isolation_unavailable') {
            if (cloudHosted) {
                return { code: failure.errorCode, message: `${t('setupOnboarding.relayCloudTitle')} · ${t('common.unavailable')}`,
                    retryable: true, diagnosticDetail };
            }
            const unavailable = presentSessionAccessFailure(new SessionAccessApiError(failure.errorCode));
            return { ...unavailable, diagnosticDetail: [unavailable.diagnosticDetail, diagnosticDetail].filter(Boolean).join('\n') };
        }
        return { code: failure.errorCode, message: presentation.reason, retryable: !isPublicLinkGone(error), diagnosticDetail };
    }, [cloudHosted]);
    const recordPreviewFailure = async (shareId: string, failure: unknown) => {
        if (cloudHosted && isPublicLinkGone(failure)) await reconcileWithdrawnPublication(shareId);
    };
    const recordPreviewRefresh = async (shareId: string, unsplashPhotoDelivery: DesignPreviewPhotoDeliveryV1 | undefined,
        facts?: Pick<PublicationFacts, 'publishedVersion' | 'frozen' | 'reviewQuestion'>) => {
        const previous = publication.current;
        if (!isReadCurrent() || previous?.id !== shareId) return;
        const recordFacts = (read?: Readonly<{ failure: unknown }> | null) => {
            setState(state => state.publication?.id === shareId ? {
                ...state, unsplashPhotoDelivery: unsplashPhotoDelivery ?? state.unsplashPhotoDelivery, ...facts,
                ...(read ? { loading: false, error: true, failure: read.failure } : {}),
            } : state);
        };
        if (cloudHosted) {
            recordFacts();
            return;
        }

        // A successful Home freeze can outlive its share. Reconcile only the preview touched by Update.
        const reading = revision.current;
        const response = await list({ artifactId: previous.subject.id }).catch((failure: unknown) => ({ failure }));
        const selected = publication.current;
        if (!isReadCurrent() || selected?.id !== shareId || selected.addressRevision !== previous.addressRevision) return;
        // The publish wrote the copy. A concurrent settings change only supersedes the listing.
        if (reading !== revision.current || selected !== previous) {
            recordFacts();
            return;
        }
        if (!response || 'failure' in response) {
            recordFacts(response);
            return;
        }
        const current = response.publicShares.find(share => share.id === shareId);
        if (!current) {
            await reconcileWithdrawnPublication(shareId);
            return;
        }
        apply(current, { unsplashPhotoDelivery: unsplashPhotoDelivery ?? response.unsplashPhotoDelivery,
            frozen: facts?.frozen ?? response.frozen ?? state.frozen,
            publishedVersion: facts?.publishedVersion ?? response.publishedVersion,
            reviewQuestion: facts ? facts.reviewQuestion : state.reviewQuestion });
    };
    const { publication: previewLink, publishedVersion: previewVersion } = state;
    const readPreview = !previewLink || !previewVersion || !canManage ? undefined : async (signal: AbortSignal) => {
        const artifactId = previewLink.subject.id;
        if (!isCurrent()) throw cloudDesignPreviewFailure('action_account_scope_changed');
        if (previewVersion.kind === 'cloud' && cloudDestination) {
            const client = await openDesignCloudPreviewDestination(cloudDestination, scope, signal);
            const result = await readPublishedDesignPreviewOnCloud({ client, artifactId, shareId: previewLink.id,
                bodyVersion: previewVersion.bodyVersion, signal });
            if (!isCurrent()) throw cloudDesignPreviewFailure('action_account_scope_changed');
            return result;
        }
        if (previewVersion.kind !== 'home' || cloudDestination) throw cloudDesignPreviewFailure('public_share_unavailable');
        const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
        try {
            const artifact = await account.readArtifact(artifactId, { fresh: true, ownerOnly: true, signal });
            if (!artifact?.isDecrypted || !artifact.body || artifact.rawHeader?.kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1) {
                throw cloudDesignPreviewFailure('artifact_content_unavailable');
            }
            if (artifact.headerVersion !== previewVersion.revision.headerVersion || artifact.bodyVersion !== previewVersion.revision.bodyVersion) {
                throw cloudDesignPreviewFailure('version-mismatch');
            }
            const binaryBytes = typeof artifact.body === 'string' ? undefined
                : await account.readArtifactBinary(artifactId, artifact.body, signal, artifact);
            account.assertCurrent();
            if (!isCurrent()) throw cloudDesignPreviewFailure('action_account_scope_changed');
            return { artifact, binaryBytes };
        } finally {
            account.dispose();
        }
    };
    return { ...state, publicationGone: gone && isCurrent(), issue: state.error ? presentFailure(state.failure) : null, presentFailure, networkPolicy, scopeKey, configurationScope: scope, shareUrl: canManage && issued.current?.shareId === state.publication?.id ? issued.current?.url ?? null : null,
        canChoosePhotoDelivery: subject !== undefined, recordPreviewRefresh, recordPreviewFailure, readPreview,
        selectDesignLink: reload,
        cloudHosted,
        readOnly: !canManage, pendingApproval: approval.approvalPending, reload, create, remove, updateSettings, updateComments: updateSettings, listAccessLog,
        refreshWorkflow: publishesCopy ? refreshWorkflow : undefined,
        openPendingApproval: () => { if (approval.approvalId) router.push(`/inbox/approvals/${encodeURIComponent(approval.approvalId)}?serverId=${encodeURIComponent(scope.serverId)}`); } };
}
