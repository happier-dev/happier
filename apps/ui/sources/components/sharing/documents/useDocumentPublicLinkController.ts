import * as React from 'react';
import { ActionApprovalRequestCreatedResultSchema, createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { readArtifactPublicNetworkPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import type { ArtifactPublicLinkIssuedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import type { PublicShareCommentSettingsV1, StoredContentPublicShareV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { createActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { SessionPublicLinkCreateOptions } from '@/components/sessions/collaboration/useSessionPublicLinkController';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { presentActionExecutionFailure, type FailurePresentationOptions } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { HappyError } from '@/utils/errors/errors';
import { SessionAccessApiError } from '@/sync/api/session/sessionAccessApi';
import { presentSessionAccessFailure } from '@/components/sessions/access/presentSessionAccessFailure';
import type { createDesignCloudPreviewPublicLink } from '@/sync/api/accountDirectory/designCloudPreviewPublicLink';
import { readArtifactPublicNetworkResource, type ArtifactPublicNetworkOpenedV1 } from './artifactPublicNetworkPreparation';
import { hasSamePublicLinkNetworkPolicy } from '../PublicLinkNetworkConfirmation';

type PublicLinkAction = 'artifact.public_link.create' | 'artifact.public_link.list' | 'artifact.public_link.update' | 'artifact.public_link.revoke' | 'artifact.public_link.audit' | 'artifact.get' | 'artifact.update';
/** The owner's link was turned off or replaced elsewhere: asking about it again cannot succeed, the current list can. */
function isPublicLinkGone(error: unknown): boolean {
    const code = parseActionExecuteFailure(error)?.errorCode;
    return code === 'public_share_not_found' || code === 'public_share_unavailable';
}

type State = Readonly<{ publication: StoredContentPublicShareV1 | null; loaded: boolean; loading: boolean; error: boolean; failure?: unknown }>;
const EMPTY_STATE: State = { publication: null, loaded: false, loading: false, error: false };
type IssuedBearer = ArtifactPublicLinkIssuedV1 | Pick<ArtifactPublicLinkIssuedV1, 'shareId' | 'url'>;

/** Work links point at the owner's frozen previews. Other Artifacts serve as their own subject. */
export type DocumentPublicLinkSubject = Readonly<{
    key?: string;
    list(isCurrent: () => boolean): Promise<readonly string[]>;
    prepare(request: (actionId: 'artifact.get', input: unknown) => Promise<unknown | null>, isCurrent: () => boolean): Promise<string | null>;
}>;

type DocumentPublicLinkSource =
    | Readonly<{ artifactId: string; subject?: DocumentPublicLinkSubject }>
    | Readonly<{ artifactId?: never; subject: DocumentPublicLinkSubject & Readonly<{ key: string }> }>;

/** One document's local bearer custody. Publication authority stays with the Action/server owner. */
export function useDocumentPublicLinkController(input: Readonly<{
    scope: ServerAccountScope; enabled: boolean; canManage: boolean;
    kind?: string | null;
    audience?: 'anonymous' | 'signed_in';
    cloud?: Readonly<{ key: string; link: ReturnType<typeof createDesignCloudPreviewPublicLink> }>;
}> & DocumentPublicLinkSource) {
    const { scope, enabled, canManage, subject } = input;
    const artifactId = input.artifactId ?? null;
    const audience = input.audience ?? 'anonymous';
    const cloud = input.cloud?.link;
    const cloudHosted = cloud !== undefined;
    const scopeKey = JSON.stringify([scope.serverId, scope.accountId, subject?.key ?? artifactId, audience,
        ...(input.cloud ? [input.cloud.key] : [])]);
    const resource = React.useRef(scopeKey);
    resource.current = scopeKey;
    const router = useDestinationRouter();
    const mounted = React.useRef(true);
    const targetArtifactId = React.useRef<string | null>(subject ? null : artifactId);
    const permitted = React.useRef(canManage);
    permitted.current = canManage;
    const readable = React.useRef(enabled);
    readable.current = enabled;
    const revision = React.useRef(0);
    const issued = React.useRef<IssuedBearer | null>(null);
    const publication = React.useRef<StoredContentPublicShareV1 | null>(null);
    const [storedState, setState] = React.useState<State>(EMPTY_STATE);
    const [stateScopeKey, setStateScopeKey] = React.useState(scopeKey);
    const state = stateScopeKey === scopeKey ? storedState : EMPTY_STATE;
    // The link this sheet showed was found turned off or replaced elsewhere; it outlives the row's remount and ends with a new link.
    const [gone, setGone] = React.useState(false);
    const [networkPolicy, setNetworkPolicy] = React.useState<ReturnType<typeof readArtifactPublicNetworkPolicyV1> | null>(null);
    const visual = artifactId !== null && (input.kind === 'html' || input.kind === 'widget-definition.v1');
    const [execute] = React.useState(() => createFrontDoorActionExecute(undefined, {
        onPublicLinkIssued: (value) => { if (mounted.current && permitted.current) issued.current = value; },
        resolveReviewLinkMaterial: async ({ artifactId: requestedArtifactId, shareId }, signal) => {
            signal?.throwIfAborted();
            const current = issued.current;
            if (!mounted.current || !permitted.current || !current || !('audience' in current)) return null;
            if (current.audience !== 'anonymous' || requestedArtifactId !== targetArtifactId.current || current.shareId !== shareId) {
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
        if (!cloud) {
            issued.current = null;
            targetArtifactId.current = subject ? null : artifactId;
        }
    }, [cloud, scopeKey, subject, artifactId]);
    React.useEffect(() => {
        issued.current = null;
        targetArtifactId.current = null;
        publication.current = null;
        setState(EMPTY_STATE);
        setStateScopeKey(scopeKey);
        setGone(false);
    }, [scopeKey]);

    const apply = React.useCallback((value: StoredContentPublicShareV1 | null) => {
        if (!isReadCurrent()) return;
        const previous = publication.current;
        if (!value || issued.current?.shareId !== value.id
            || (previous?.id === value.id && (previous.updatedAt !== value.updatedAt || previous.createdAt !== value.createdAt))) {
            issued.current = null;
        }
        publication.current = value;
        setState({ publication: value, loaded: true, loading: false, error: false });
    }, [isReadCurrent]);

    const refreshRef = React.useRef<() => Promise<void>>(async () => {});
    const request = React.useCallback(async (actionId: PublicLinkAction, payload: unknown,
        options: Readonly<{ confirmed?: boolean; readOnly?: boolean }> = {},
    ): Promise<unknown | null> => {
        const current = options.readOnly ? isReadCurrent : isCurrent;
        if (!current()) throw new HappyError(t('errors.permissionDenied'), false);
        const result = await (options.confirmed ? execute.confirmed : execute)(actionId, payload, { surface: 'ui', authority: 'present_user',
            serverId: scope.serverId, expectedAccountId: scope.accountId, actionRequestId: randomUUID() });
        if (!current()) return null;
        if (!result.ok) throw createActionExecuteFailureError(result);
        const pending = ActionApprovalRequestCreatedResultSchema.safeParse(result.result);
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

    const openNetworkResource = React.useCallback((opened: ArtifactPublicNetworkOpenedV1) =>
        readArtifactPublicNetworkResource({ opened, scope }), [scope.serverId, scope.accountId]);

    const reload = React.useCallback(async () => {
        if (!enabled || !isReadCurrent()) return;
        const reading = ++revision.current;
        setState(previous => ({ ...previous, loading: true, error: false, failure: undefined }));
        try {
            const current = () => isReadCurrent() && reading === revision.current;
            async function readPublication(): Promise<StoredContentPublicShareV1 | null | undefined> {
                const candidates = subject ? await subject.list(current) : artifactId ? [artifactId] : [];
                for (const candidate of candidates) {
                    if (!current()) return undefined;
                    if (cloud) {
                        const active = await cloud.read(candidate);
                        if (!current()) return undefined;
                        if (active) return active.publicShare;
                        continue;
                    }
                    // The public-link Action owns the audience and access for each frozen Artifact.
                    const value = await request('artifact.public_link.list', { artifactId: candidate,
                        ...(audience === 'signed_in' ? { audience } : {}) }, { readOnly: true });
                    if (value === null || !current()) return undefined;
                    const response = ArtifactActionOutputSchemasV1['artifact.public_link.list'].parse(value);
                    const active = response.publicShares.find(row => row.subject.kind === 'artifact' && row.subject.id === candidate);
                    if (active) return active;
                }
                return null;
            }
            const [active, content] = await Promise.all([
                readPublication(),
                visual ? request('artifact.get', { artifactId }, { readOnly: true }) : Promise.resolve(null),
            ]);
            if (!current() || active === undefined) return;
            if (visual) {
                const opened = ArtifactActionOutputSchemasV1['artifact.get'].parse(content).artifact;
                if (!opened) throw new HappyError(t('session.collaboration.pane.linkLoadFailed'), false);
                const resource = await openNetworkResource(opened);
                if (!isReadCurrent() || reading !== revision.current) return;
                setNetworkPolicy(resource.policy);
            }
            targetArtifactId.current = active?.subject.id ?? (subject ? null : artifactId);
            apply(active);
        } catch (failure) {
            if (isReadCurrent() && reading === revision.current) setState(previous => ({ ...previous, loading: false, error: true, failure }));
        }
    }, [apply, artifactId, audience, cloud, enabled, isReadCurrent, request, subject, visual, openNetworkResource]);
    refreshRef.current = reload;
    React.useEffect(() => { void reload(); }, [reload]);

    const create = React.useCallback(async (options: SessionPublicLinkCreateOptions = { isConsentRequired: false }) => {
        if (!isCurrent()) throw new HappyError(t('errors.permissionDenied'), false);
        const writing = ++revision.current;
        const current = () => isCurrent() && writing === revision.current;
        const target = targetArtifactId.current ?? (subject ? await subject.prepare(request, current) : artifactId);
        if (!target || !current()) return null;
        targetArtifactId.current = target;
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
        const settings = { ...(options.expiresInDays ? { expiresAt: Date.now() + options.expiresInDays * 24 * 60 * 60 * 1000 } : {}),
            ...(options.maxUses ? { maxUses: options.maxUses } : {}), isConsentRequired: options.isConsentRequired,
            ...(options.networkOff ? { networkOff: true } : {}) };
        let publicShare: StoredContentPublicShareV1;
        if (cloud) {
            const result = await cloud.create(target, settings);
            if (!isCurrent()) return null;
            publicShare = result.publicShare;
            issued.current = { shareId: publicShare.id, url: result.url };
        } else {
            const value = await request('artifact.public_link.create', audience === 'signed_in'
                ? { artifactId: target, audience } : { artifactId: target, ...settings }, { confirmed: true });
            if (value === null || !isCurrent()) return null;
            publicShare = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(value).publicShare;
        }
        // Creation rotates the one-current share; the exact issued callback owns its new bearer.
        publication.current = null;
        setGone(false);
        apply(publicShare);
        return publicShare;
    }, [apply, artifactId, audience, cloud, isCurrent, request, subject, visual, openNetworkResource, networkPolicy]);
    const remove = React.useCallback(async () => {
        const current = publication.current;
        if (!current) return;
        if (!isCurrent()) throw new HappyError(t('errors.permissionDenied'), false);
        ++revision.current;
        try {
            if (cloud) await cloud.revoke(current.subject.id);
            else {
                const value = await request('artifact.public_link.revoke', { artifactId: current.subject.id, shareId: current.id, ...(audience === 'signed_in' ? { audience } : {}) });
                if (value === null || !isCurrent()) return;
                ArtifactActionOutputSchemasV1['artifact.public_link.revoke'].parse(value);
            }
        } catch (error) {
            // Already off: what the person asked for holds, so show what is current instead of an error.
            if (!isCurrent() || !isPublicLinkGone(error)) throw error;
            setGone(true);
            await refreshRef.current();
            return;
        }
        if (!isCurrent()) return;
        if (subject) targetArtifactId.current = null;
        apply(null);
    }, [apply, audience, cloud, isCurrent, request, subject]);
    /** Guest comment settings change in place: the URL, fragment key and issued bearer stay this sheet's. */
    const updateComments = React.useCallback(async (settings: PublicShareCommentSettingsV1) => {
        const current = publication.current;
        if (!current) return;
        if (!isCurrent()) throw new HappyError(t('errors.permissionDenied'), false);
        ++revision.current;
        try {
            let publicShare: StoredContentPublicShareV1;
            if (cloud) {
                publicShare = (await cloud.update(current.subject.id, settings)).publicShare;
            } else {
                const value = await request('artifact.public_link.update', { artifactId: current.subject.id, shareId: current.id, ...settings });
                if (value === null) return;
                publicShare = ArtifactActionOutputSchemasV1['artifact.public_link.update'].parse(value).publicShare;
            }
            if (!isCurrent()) return;
            publication.current = publicShare;
            apply(publicShare);
        } catch (error) {
            if (isCurrent() && isPublicLinkGone(error)) {
                setGone(true);
                await refreshRef.current();
            }
            throw error;
        }
    }, [apply, cloud, isCurrent, request]);
    const uploadPreview = React.useCallback(async (artifactId: string) => {
        if (!cloud || !isCurrent()) return;
        ++revision.current;
        const result = await cloud.updatePreview(artifactId);
        if (!isCurrent()) return;
        publication.current = result.publicShare;
        apply(result.publicShare);
    }, [apply, cloud, isCurrent]);
    const listAccessLog = React.useCallback(async () => {
        const current = publication.current;
        if (!current || !isCurrent()) throw new HappyError(t('errors.permissionDenied'), false);
        const result = await request('artifact.public_link.audit', { artifactId: current.subject.id, shareId: current.id }).catch(async (error: unknown) => {
            if (isPublicLinkGone(error)) {
                setGone(true);
                await refreshRef.current();
            }
            throw error;
        });
        if (result === null || !isCurrent()) throw new HappyError(t('errors.permissionDenied'), false);
        return ArtifactActionOutputSchemasV1['artifact.public_link.audit'].parse(result);
    }, [isCurrent, request]);
    const presentFailure = React.useCallback((error: unknown,
        detailsAudience: FailurePresentationOptions['detailsAudience'] = 'recipient',
    ): ReturnType<typeof presentSessionAccessFailure> & Readonly<{ diagnosticDetail?: string }> => {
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
            return { ...presentSessionAccessFailure(new SessionAccessApiError(failure.errorCode)), diagnosticDetail };
        }
        return { code: failure.errorCode, message: presentation.reason, retryable: !isPublicLinkGone(error), diagnosticDetail };
    }, [cloudHosted]);
    return { ...state, publicationGone: gone && isCurrent(), issue: state.error ? presentFailure(state.failure) : null, presentFailure, networkPolicy, scopeKey, configurationScope: scope, shareUrl: canManage && issued.current?.shareId === state.publication?.id ? issued.current?.url ?? null : null,
        cloudHosted, uploadPreview,
        readOnly: !canManage, pendingApproval: approval.approvalPending, reload, create, remove, updateComments, listAccessLog,
        openPendingApproval: () => { if (approval.approvalId) router.push(`/inbox/approvals/${encodeURIComponent(approval.approvalId)}?serverId=${encodeURIComponent(scope.serverId)}`); } };
}
