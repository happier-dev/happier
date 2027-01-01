import * as React from 'react';
import { POWERPOINT_PRESENTATION_MIME } from '@happier-dev/plugins-document-previews/office-action-contract';
import { getArtifactKindPolicyV1, getArtifactUseTargetV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { isArtifactHtmlHeaderV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { DESIGN_WORK_ARTIFACT_KIND_V1, readArtifactKindFromHintV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readWidgetSurfaceArtifactV1, WIDGET_SURFACE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets';
import type { ArtifactRevisionAcceptanceV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';

import { showDocumentShareSheet } from '@/components/sharing/documents/showDocumentShareSheet';
import type { ShareSheetAnchor } from '@/components/sharing/presentShareSheet';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { Modal } from '@/modal';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { t } from '@/text';
import { resolveActionExecutionErrorMessage, resolveActionExecutionFailureTitle } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readWidgetAreaLayoutDeleteProtectionV1 } from '@/sync/ops/actions/widgetAreaActionDeps';
import { confirmDashboardDelete } from '@/components/projects/overview/confirmDashboardDelete';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

import { createArtifactActionsClient, createMountedArtifactActionExecute } from './artifactActionsClient';
import { artifactRemovalWithdrawsPublicLink, describeArtifactRemoval, describePublicLinkRemoval } from './confirmSelectedRemoval';
import { artifactViewRoute, classifyArtifactViewKind, isArtifactProseDocument, isArtifactTextDocument, opensInArtifactView, type ArtifactBrowserArtifact } from './artifactBrowserModel';
import { artifactKindLabel } from './artifactKindPresentation';
import { showArtifactHistorySheet } from './ArtifactHistorySheet';
import { presentArtifactActionFailure } from './artifactActionFailure';
import { usePendingRows } from './useArtifactRowActivity';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';

export type ArtifactOperationCapabilities = Readonly<{
    canRead: boolean;
    canEdit: boolean;
    canManage: boolean;
    canShare: boolean;
}>;

export function canRemoveArtifact(artifact: DecryptedArtifact | null): artifact is DecryptedArtifact {
    if (!artifact) return false;
    const { canDelete } = readArtifactAccessCapabilities(artifact);
    if (artifact.isDecrypted === false) {
        return typeof artifact.kindHint === 'string'
            && canDelete && getArtifactKindPolicyV1(readArtifactKindFromHintV1(artifact.kindHint)).ownerDeleteAllowed;
    }
    // Older decrypted inventory omitted access for items owned by the Account.
    return canDelete || (artifact.owner?.kind !== 'team' && artifact.access === undefined);
}

/** What sharing reads of an item: a listed row has it, and so does a Prompt Document opened in its editor. */
export type ShareableArtifact = ArtifactBrowserArtifact
    & Pick<DecryptedArtifact, 'owner' | 'canManageGrants' | 'canDelete' | 'storageMode' | 'provenance'>
    & Readonly<{ isDecrypted?: boolean; revision?: Readonly<{ headerVersion: number; bodyVersion: number }> }>;

export function canShareArtifact(artifact: ShareableArtifact | null): boolean {
    if (artifact === null || artifact.isDecrypted === false || !readArtifactAccessCapabilities(artifact).canShare) return false;
    const header = artifact.rawHeader ?? artifact.header ?? {};
    const sharing = getArtifactKindPolicyV1(header.kind);
    // A kind its owner lets people share and open by its address (a Review) is shared from its own page even when the
    // Artifacts browser does not list it; a kind shared through its own owner's flow (a Deployment) is not.
    return (sharing.browserListed || (sharing.peopleSharingAllowed && sharing.addressedReadAllowed)
            || classifyArtifactViewKind(artifact) === 'dashboard'
            || getArtifactUseTargetV1({ artifactId: artifact.id, header, body: artifact.body ?? null }, 'signed_in').publicLinkAllowed)
        && (sharing.peopleSharingAllowed || sharing.publicLinkAllowed);
}

/** A document, a page or a file can go out as a copy of one version; other kinds are shared whole. */
function sharesOneVersion(artifact: DecryptedArtifact): boolean {
    return opensInArtifactView(artifact) && (isArtifactTextDocument(artifact) || typeof artifact.body === 'object'
        || isArtifactHtmlHeaderV1(artifact.rawHeader ?? artifact.header));
}

/** `anchor`: the Share control (or ⋯) it came from; the sheet hangs from it on wide layouts. `shown`: the version on screen. */
export function shareArtifactFrom(scope: ServerAccountScope, target: ShareableArtifact, anchor?: ShareSheetAnchor, shown?: DecryptedArtifact): void {
    if (!canShareArtifact(target)) return;
    const header = target.rawHeader ?? target.header ?? {};
    const projectKey = readArtifactAccessCapabilities(target).isOwner ? target.provenance?.projectKey : undefined;
    const version = shown?.id === target.id && shown.bodyVersion !== undefined && shown.body && sharesOneVersion(shown)
        ? { artifact: shown, body: shown.body, bodyVersion: shown.bodyVersion, latest: shown.bodyVersion === target.revision?.bodyVersion }
        : undefined;
    const edition = version?.artifact ?? target;
    const readPictureWarning = edition.body === undefined && header.mime === POWERPOINT_PRESENTATION_MIME
        ? async (signal: AbortSignal) => {
            const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
            try {
                const artifact = await account.readArtifact(target.id, { signal, prepareRecipientKeys: false,
                    ...(target.revision ? { revision: target.revision } : {}) });
                return artifact?.provenance?.previousPictureMayRemain === true;
            } finally { account.dispose(); }
        } : undefined;
    showDocumentShareSheet({ artifactId: target.id, kind: typeof header.kind === 'string' ? header.kind : null,
        kindLabel: artifactKindLabel(classifyArtifactViewKind(target)), scope,
        name: target.title || t('artifacts.untitled'), linkPath: artifactViewRoute(target.id), ...(anchor ? { anchor } : {}),
        ...(target.revision ? { revision: target.revision } : {}),
        ...(header.kind === DESIGN_WORK_ARTIFACT_KIND_V1 ? { readDesignAlbum: true as const } : {}),
        ...(edition.provenance?.previousPictureMayRemain ? { previousPictureMayRemain: true as const } : {}),
        ...(readPictureWarning ? { readPictureWarning } : {}),
        ...(version ? { version } : {}),
        ...(isArtifactProseDocument(target) ? { readersComment: true } : {}),
        ...(typeof projectKey === 'string' ? { projectKey } : {}),
        ...(target.storageMode === 'e2ee' ? { sealed: true } : {}) });
}

/** Pure access & shareability policy shared by row actions, panes, and pages without per-row hooks. */
export function readArtifactOperationCapabilities(artifact: DecryptedArtifact | null): ArtifactOperationCapabilities {
    const canRead = artifact !== null && artifact.isDecrypted !== false;
    const access = readArtifactAccessCapabilities(artifact);
    const canEdit = canRead && access.canEdit;
    const canManage = canRemoveArtifact(artifact);
    return { canRead, canEdit, canManage, canShare: canShareArtifact(artifact) };
}

/** The same access, sharing, history and confirmed delete operations for a row, pane and page. */
export function useArtifactOperations(artifact: DecryptedArtifact | null, onDeleted?: (artifactId: string) => void, addressedScope?: ServerAccountScope) {
    const commandBridge = useCurrentUiContextCommandBridge();
    const router = useRouter();
    const activeScope = useActiveServerAccountScope();
    // A Delete outlives its row, which may go before the Home answers: keep the row's Home for it.
    const homeRef = React.useRef(artifact?.sourceServerId);
    if (artifact) homeRef.current = artifact.sourceServerId;
    const mounted = useMountedActionExecution(addressedScope ?? homeRef.current ?? activeScope);
    const scope = mounted.binding?.scope ?? null;
    const client = React.useMemo(() => scope ? createArtifactActionsClient(scope,
        createMountedArtifactActionExecute(mounted.execute)) : null, [scope, mounted.execute]);
    const deletions = usePendingRows();
    const deleting = deletions.pending.size > 0;
    const [accepting, setAccepting] = React.useState(false);
    const { canRead, canEdit, canManage, canShare } = readArtifactOperationCapabilities(artifact);
    const shareArtifact = (target: DecryptedArtifact, anchor?: ShareSheetAnchor, shown?: DecryptedArtifact) => {
        if (scope) shareArtifactFrom(scope, { ...target, ...(target.bodyVersion !== undefined
            ? { revision: { headerVersion: target.headerVersion, bodyVersion: target.bodyVersion } } : {}) }, anchor, shown);
    };
    const share = (anchor?: ShareSheetAnchor, shown?: DecryptedArtifact) => {
        if (artifact) shareArtifact(artifact, anchor, shown);
    };
    const openHistory = (target: DecryptedArtifact, acceptedVersions?: ReadonlySet<number>, compareFromBodyVersion?: number) => {
        const targetCanRead = target.isDecrypted !== false;
        const targetCanEdit = targetCanRead && readArtifactAccessCapabilities(target).canEdit;
        if (targetCanRead && client) showArtifactHistorySheet({
            artifactId: target.id,
            name: target.title || t('artifacts.untitled'),
            canRestore: targetCanEdit,
            commandBridge,
            client,
            currentArtifact: target,
            ...(acceptedVersions ? { acceptedVersions } : {}),
            ...(compareFromBodyVersion === undefined ? {} : { compareFromBodyVersion }),
        });
    };
    /** `acceptedVersions`: the versions accepted suggestions made, when the caller reads the Doc's threads. */
    const history = (acceptedVersions?: ReadonlySet<number>, compareFromBodyVersion?: number) => {
        if (artifact) openHistory(artifact, acceptedVersions, compareFromBodyVersion);
    };
    /** Accepts exactly this version. The Home keeps the first acceptance; a refusal or a lost reply says so in its own words. */
    const accept = async (bodyVersion: number): Promise<ArtifactRevisionAcceptanceV1 | null> => {
        if (!artifact || !client || accepting) return null;
        setAccepting(true);
        try {
            const outcome = await client.acceptRevision({ artifactId: artifact.id, bodyVersion });
            if (!mounted.isCurrent() || 'approvalId' in outcome) return null;
            if (outcome.ok) return outcome.value;
            alertActionFailure(presentArtifactActionFailure(outcome.failure, t('common.requestFailed')));
            return null;
        } finally {
            if (mounted.isCurrent()) setAccepting(false);
        }
    };
    const readRemovalArtifact = async (target: DecryptedArtifact): Promise<DecryptedArtifact | null> => {
        if (!scope) return null;
        const account = await captureLazyActionAccountContext(scope.serverId, mounted.getSignal(), undefined, scope);
        try { return await account.fetchArtifact(target.id); }
        finally { account.dispose(); }
    };
    const prepareRemoval = async (target: DecryptedArtifact): Promise<DecryptedArtifact | null> =>
        target.bodyVersion === undefined ? readRemovalArtifact(target) : target;
    /** `confirmation`: the caller already asked, for a selection (`bulk`) or in place beside the control (`inline`). */
    const removeArtifact = async (artifact: DecryptedArtifact, presentFailure = true, notifyDeleted = true,
        confirmation?: 'bulk' | 'inline'): Promise<ActionExecuteResult | null> => {
        if (!canRemoveArtifact(artifact) || deletions.has(artifact.id)) return null;
        const locked = artifact.isDecrypted === false;
        const header = artifact.rawHeader ?? artifact.header ?? {};
        const name = artifact.title || t('artifacts.untitled');
        const dashboard = header.kind === WIDGET_SURFACE_ARTIFACT_KIND_V1;
        let current: DecryptedArtifact | null = artifact;
        let layout: ReturnType<typeof readWidgetSurfaceArtifactV1> = null;
        if (dashboard) {
            // A dashboard's delete is the layout owner's: ask it before offering a confirmation that it would refuse.
            // The default can only be recognised from the content, so a dashboard nobody here can open is never deleted.
            if (!deletions.begin(artifact.id)) return null;
            try {
                // Header-only list rows resolve their body revision through the existing read owner.
                current = artifact.bodyVersion === undefined || artifact.body === undefined ? await readRemovalArtifact(artifact) : artifact;
                layout = current ? readWidgetSurfaceArtifactV1({ artifactId: artifact.id, header: current.rawHeader ?? current.header ?? {}, body: current.body ?? null }) : null;
                if (layout && current?.access === 'owner' && layout.surface.accountId === scope?.accountId
                    && await readWidgetAreaLayoutDeleteProtectionV1(layout.surface)) {
                    if (presentFailure && mounted.isCurrent()) Modal.alert(name, t('projects.dashboard.defaultProtected'));
                    return { ok: false, error: 'widget_area_layout_default_protected', errorCode: 'widget_area_layout_default_protected' };
                }
            } catch (error) {
                if (presentFailure && mounted.isCurrent()) Modal.alert(resolveActionExecutionFailureTitle(error, t('common.error')), resolveActionExecutionErrorMessage(error, t('artifacts.deleteError')));
                return { ok: false, ...normalizeActionExecutorThrownError(error, 'artifact.delete') };
            } finally {
                if (mounted.isCurrent()) deletions.end(artifact.id);
            }
        }
        const hasOpenPublicLink = artifactRemovalWithdrawsPublicLink(artifact);
        const confirmed = dashboard ? confirmation !== undefined || await confirmDashboardDelete(name)
            : locked ? confirmation === 'bulk' || await Modal.confirm(t('artifacts.browser.locked.deleteTitle'),
                describePublicLinkRemoval(t('artifacts.browser.locked.deleteBody'), hasOpenPublicLink), {
                confirmText: t('artifacts.delete'), destructive: true,
            })
            : confirmation !== undefined || await Modal.confirm(t('artifacts.deleteConfirm', { name }),
                describePublicLinkRemoval(await describeArtifactRemoval(artifact), hasOpenPublicLink), {
                confirmText: t('artifacts.delete'), destructive: true,
            });
        if (!confirmed || !mounted.isCurrent() || !deletions.begin(artifact.id)) return null;
        try {
            if (!dashboard) current = await prepareRemoval(artifact);
            if (!client || !current || current.bodyVersion === undefined) throw new Error('artifact_content_unavailable');
            const expectedRevision = { headerVersion: current.headerVersion, bodyVersion: current.bodyVersion };
            // Dashboard policy remains with the widget owner. Other callers retain generic internal-kind exclusion.
            const outcome = layout && current.access === 'owner' && layout.surface.accountId === scope?.accountId
                ? await client.deleteDashboard({ surface: layout.surface, expectedRevision }, { confirmed: true })
                : await client.deleteArtifact({ artifactId: artifact.id, expectedRevision }, { confirmed: true });
            if (!mounted.isCurrent() || 'approvalId' in outcome) return null;
            if (!outcome.ok) {
                if (presentFailure) alertActionFailure(presentArtifactActionFailure(outcome.failure, t('artifacts.deleteError')));
                return { ...outcome.failure, ok: false, error: outcome.failure.error ?? outcome.failure.code, errorCode: outcome.failure.code };
            }
            if (notifyDeleted) {
                if (onDeleted) onDeleted(artifact.id);
                else router.replace('/artifacts');
            }
            return { ok: true, result: outcome.value };
        } catch (error) {
            if (presentFailure && mounted.isCurrent()) Modal.alert(resolveActionExecutionFailureTitle(error, t('common.error')), resolveActionExecutionErrorMessage(error, t('artifacts.deleteError')));
            return { ok: false, ...normalizeActionExecutorThrownError(error, 'artifact.delete') };
        } finally {
            if (mounted.isCurrent()) deletions.end(artifact.id);
        }
    };
    const remove = async () => artifact ? removeArtifact(artifact) : null;
    return { canRead, canEdit, canManage, canShare, accepting, accept, deleting, deletingArtifactIds: deletions.pending, share, shareArtifact, history, openHistory, remove, removeArtifact, prepareRemoval, approval: mounted.approval };
}
