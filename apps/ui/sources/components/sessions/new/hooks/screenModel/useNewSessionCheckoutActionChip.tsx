import * as React from 'react';

import type { AgentInputExtraActionChip, AgentInputExtraActionChipRenderContext } from '@/components/sessions/agentInput/agentInputContracts';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { Text } from '@/components/ui/text/Text';
import {
    type NewSessionCheckoutChipModel,
} from '@/components/sessions/new/modules/newSessionCheckoutChipModel';
import {
    buildGitWorktreeCheckoutCreationDraft,
} from '@/components/sessions/new/modules/buildGitWorktreeCheckoutCreationDraft';
import { t } from '@/text';
import type { NewSessionCheckoutCreationDraft } from '@/sync/domains/state/newSessionCheckoutDraft';
import type { ChooseNewSessionCheckout } from '@/components/sessions/new/hooks/screenModel/useNewSessionCheckoutSelectionState';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { Icon } from '@/components/ui/icons/Icon';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE } from '@/components/sessions/agentInput/definitions/agentInputChipIconMetrics';

import type { WorktreeCreateSelection } from './buildWorktreeSelectionListSteps';
import { ScmPullRequestPrepareWorktreeResponseSchema, type ScmPullRequestReference } from '@happier-dev/protocol/scm';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getScmUserFacingError } from '@/scm/scmUserFacingErrors';
import type { SelectionListStep } from '@/components/ui/selectionList';
import { SelectionListSectionFailure } from '@/components/ui/selectionList/selectionListSectionFailure';
import { useCheckoutSelectionPicker } from './useCheckoutSelectionPicker';
import { getNewSessionCheckoutActionChipPlacement } from '../../newSessionActionChipPlacements';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';
import { isFirstPartyGitScmBackendId } from '@/scm/registry/firstPartyScmBackendIdentity';
import { generateWorktreeName } from '@/utils/worktree/generateWorktreeName';
import { pathsAreSameWorktree } from '@/components/sessions/new/modules/worktreePathComparison';

export const NEW_SESSION_CHECKOUT_CHIP_KEY = 'new-session-checkout';
const CHIP_KEY = NEW_SESSION_CHECKOUT_CHIP_KEY;

/**
 * Module scope on purpose. The chip descriptor below is rebuilt whenever any of its inputs move —
 * including the once-a-minute tick that keeps the picker's relative times fresh. A component
 * declared inside that rebuild would be a new type each time, so React would unmount and remount the
 * chip on a timer, dropping its press state and re-running the popover bridge below as if it were a
 * fresh mount. Everything the chip used to close over arrives as props instead.
 */
function CheckoutChip(props: Readonly<{
    ctx: AgentInputExtraActionChipRenderContext;
    label: string;
    checkoutPickerOpen: boolean;
    setCheckoutPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
}>) {
    const { ctx, checkoutPickerOpen, setCheckoutPickerOpen } = props;
    const toggleCollapsedPopover = ctx.toggleCollapsedPopover;

    React.useEffect(() => {
        if (!checkoutPickerOpen) return;
        // Bridge the legacy auto-open state into the shared overlay controller so the checkout picker
        // participates in the global "only one popover open" behaviour. `checkoutPickerOpen` is a
        // dependency because the chip now survives the rebuild that used to remount it.
        toggleCollapsedPopover?.(CHIP_KEY);
        setCheckoutPickerOpen(false);
    }, [toggleCollapsedPopover, checkoutPickerOpen, setCheckoutPickerOpen]);

    return (
        <AgentInputRailChip
            ref={ctx.chipAnchorRef}
            testID="new-session-checkout-chip"
            onPress={() => {
                if (toggleCollapsedPopover) {
                    toggleCollapsedPopover(CHIP_KEY);
                    return;
                }
                setCheckoutPickerOpen((current) => !current);
            }}
            style={ctx.chipStyle}
            accessibilityRole="button"
            accessibilityLabel={t('newSession.checkout.selectTitle')}
        >
            {normalizeNodeForView(<Icon name="git-branch" size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={ctx.iconColor} style={AGENT_INPUT_CHIP_ICON_STYLE} />)}
            {ctx.showLabel ? (
                <Text numberOfLines={1} style={ctx.textStyle}>
                    {props.label}
                </Text>
            ) : null}
        </AgentInputRailChip>
    );
}

export type NewSessionPullRequestReview = Readonly<{
    scope: ServerAccountScope;
    machineId: string;
    path: string;
    reference: ScmPullRequestReference;
    label: string;
}>;

function buildPullRequestReviewStep(
    target: NewSessionPullRequestReview,
    onCheckout: (machineId: string, path: string) => void,
): SelectionListStep {
    const { scope, machineId, path, reference } = target;
    const unavailable = t('projects.deployments.editors.prUnavailable');
    return {
        id: 'checkout:pull-request',
        title: t('session.composerBanners.promptLink.reviewCheckout'),
        sections: [{
            id: 'checkout:pull-request:preview',
            kind: 'dynamic',
            resolverKey: JSON.stringify([scope.serverId, scope.accountId, machineId, path, reference]),
            seedFromInput: () => '',
            showSkeletonsOnFirstLoad: true,
            errorHint: unavailable,
            resolve: async (_query, signal) => {
                const { machineScmPullRequestGet } = await import('@/sync/ops/scm/machineScm');
                const result = await machineScmPullRequestGet(machineId, { cwd: path, prReference: reference },
                    { serverId: scope.serverId, accountId: scope.accountId, signal });
                if (!result.success) throw new SelectionListSectionFailure({
                    hint: getScmUserFacingError({ ...result, fallback: unavailable, subject: 'pullRequest' }),
                    causeKey: result.errorCode,
                });
                if (!result.pullRequest) return { options: [], emptyHint: unavailable };
                const { number, title } = result.pullRequest;
                return { options: [{
                    id: 'checkout:pull-request:confirm',
                    label: `#${number} · ${title}`,
                    subtitle: t('newSession.checkout.newWorktree'),
                    onSelect: async () => {
                        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
                        const outcome = await createFrontDoorActionExecute()('scm.pullRequest.prepareWorktree',
                            { cwd: path, sourcePath: path, prReference: reference, mode: 'worktree' }, {
                                surface: 'ui', authority: 'present_user',
                                serverId: scope.serverId, expectedAccountId: scope.accountId,
                                externalActionTarget: { kind: 'machine', machineId },
                            });
                        if (!outcome.ok || isDeferredApprovalResult(outcome)) {
                            if (outcome.ok || !isActionApprovalDeclinedErrorCode(outcome.errorCode)) {
                                const { presentActionExecutionResult } = await import('@/sync/ops/actions/alertActionExecutionFailure');
                                presentActionExecutionResult(outcome);
                            }
                            return;
                        }
                        const response = ScmPullRequestPrepareWorktreeResponseSchema.safeParse(outcome.result);
                        if (!response.success || !response.data.success) {
                            const { Modal } = await import('@/modal');
                            Modal.alert(t('common.error'), getScmUserFacingError({
                                ...(response.success ? response.data : {}), fallback: unavailable, subject: 'pullRequest',
                            }));
                            return;
                        }
                        onCheckout(machineId, response.data.targetPath);
                    },
                }] };
            },
        }],
    };
}

export function useNewSessionCheckoutActionChip(params: Readonly<{
    repoScmSnapshot: ScmWorkingSnapshot | null;
    refreshRepoScmSnapshot?: () => void;
    checkoutChipModel: NewSessionCheckoutChipModel;
    checkoutPickerOpen: boolean;
    setCheckoutPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
    checkoutCreationDraft: NewSessionCheckoutCreationDraft | null;
    /** The start was refused because the draft's worktree name is taken: the picker opens where it is named. */
    worktreeNameTaken?: boolean;
    pullRequestReview?: NewSessionPullRequestReview | null;
    onPullRequestCheckout?: (machineId: string, path: string) => void;
    serverId?: string | null;
    selectedMachineId: string | null;
    selectedPath: string;
    setSelectedPath: React.Dispatch<React.SetStateAction<string>>;
    setCheckoutCreationDraft: ChooseNewSessionCheckout;
    quickCreateWorktreeRef?: React.MutableRefObject<(() => void) | null>;
    sameFolderSelectedRef?: React.MutableRefObject<(() => void) | null>;
    pendingGitWorktreeBaseRefRef: React.MutableRefObject<string | null>;
    pendingGitWorktreeSourceKindRef: React.MutableRefObject<'current' | 'local' | 'remote'>;
    router: Readonly<{ push: (href: any) => void }>;
    /**
     * Optional canonical home directory for the selected machine (e.g. `/Users/leeroy`,
     * `C:\\Users\\leeroy`). Threaded into `buildWorktreeSelectionListSteps` so tilde-prefixed
     * worktree paths and the canonical current dir compare correctly (R10 contract).
     */
    machineHomeDir?: string | null;
    /**
     * Optional machine platform. Used with `machineHomeDir` for platform-specific path aliases such
     * as macOS `/private/tmp` and `/tmp`.
     */
    machinePlatform?: string | null;
}>): AgentInputExtraActionChip | null {
    const {
        checkoutCreationDraft,
        checkoutPickerOpen,
        pendingGitWorktreeBaseRefRef,
        pendingGitWorktreeSourceKindRef,
        setCheckoutCreationDraft,
        setCheckoutPickerOpen,
        setSelectedPath,
        worktreeNameTaken,
    } = params;

    const clearPending = React.useCallback(() => {
        pendingGitWorktreeBaseRefRef.current = null;
        pendingGitWorktreeSourceKindRef.current = 'current';
    }, [pendingGitWorktreeBaseRefRef, pendingGitWorktreeSourceKindRef]);
    const closePopover = React.useCallback(() => {
        setCheckoutPickerOpen(false);
    }, [setCheckoutPickerOpen]);

    // Choosing an existing checkout — the folder itself, a listed worktree or
    // the one a branch already has — is one effect here: it retires any pending
    // creation and moves the Session's path.
    const selectCheckoutPath = React.useCallback((path: string | null) => {
        if (path === null || pathsAreSameWorktree(path, params.selectedPath, params.machineHomeDir, params.machinePlatform)) {
            params.sameFolderSelectedRef?.current?.();
        }
        setCheckoutCreationDraft(null, path === null ? undefined : { machineId: params.selectedMachineId, path });
        clearPending();
        if (path !== null) setSelectedPath(path);
        closePopover();
    }, [clearPending, closePopover, params.machineHomeDir, params.machinePlatform, params.sameFolderSelectedRef,
        params.selectedMachineId, params.selectedPath, setCheckoutCreationDraft, setSelectedPath]);

    const createWorktree = React.useCallback((selection: WorktreeCreateSelection) => {
        pendingGitWorktreeBaseRefRef.current = selection.baseRef;
        pendingGitWorktreeSourceKindRef.current = selection.sourceKind;
        setCheckoutCreationDraft((current) => buildGitWorktreeCheckoutCreationDraft({
            existingDraft: current,
            // The current selection replaces any earlier suggestion.
            displayName: selection.name,
            fallbackDisplayName: selection.name,
            automatic: selection.automatic,
            // A worktree on an existing branch starts from nothing else.
            baseRef: selection.branchMode === 'existing' ? null : selection.baseRef,
            branchMode: selection.branchMode ?? 'new',
        }));
        clearPending();
        closePopover();
    }, [
        clearPending,
        closePopover,
        pendingGitWorktreeBaseRefRef,
        pendingGitWorktreeSourceKindRef,
        setCheckoutCreationDraft,
    ]);
    const canQuickCreate = params.repoScmSnapshot?.repo.isRepo === true
        && isFirstPartyGitScmBackendId(params.repoScmSnapshot.repo.backendId)
        && Boolean(params.repoScmSnapshot.branch.head);
    React.useEffect(() => {
        const quickCreate = canQuickCreate
            ? () => createWorktree({ baseRef: null, sourceKind: 'local', name: generateWorktreeName(), automatic: true })
            : null;
        if (params.quickCreateWorktreeRef) params.quickCreateWorktreeRef.current = quickCreate;
        return () => { if (params.quickCreateWorktreeRef?.current === quickCreate) params.quickCreateWorktreeRef.current = null; };
    }, [canQuickCreate, createWorktree, params.quickCreateWorktreeRef]);

    // A pending git-worktree creation (chosen but not yet materialized) is
    // surfaced as a selected "New worktree: <name>" row so the choice is
    // visible/highlighted on reopen.
    const pendingWorktreeName = checkoutCreationDraft?.kind === 'git_worktree'
        ? checkoutCreationDraft.displayName
        : null;
    const pendingWorktreeBaseRef = checkoutCreationDraft?.kind === 'git_worktree'
        ? checkoutCreationDraft.baseRef ?? null
        : null;
    const creation = React.useMemo(() => ({
        pendingWorktree: pendingWorktreeName === null
            ? null
            : { name: pendingWorktreeName, baseRef: pendingWorktreeBaseRef },
        pendingNameTaken: worktreeNameTaken,
        onCreateWorktree: createWorktree,
        onSelectPendingWorktree: closePopover,
    }), [closePopover, createWorktree, pendingWorktreeBaseRef, pendingWorktreeName, worktreeNameTaken]);

    const picker = useCheckoutSelectionPicker({
        repoScmSnapshot: params.repoScmSnapshot,
        checkoutChipModel: params.checkoutChipModel,
        ...(params.serverId !== undefined ? { serverId: params.serverId } : {}),
        selectedMachineId: params.selectedMachineId,
        selectedPath: params.selectedPath,
        machineHomeDir: params.machineHomeDir ?? null,
        machinePlatform: params.machinePlatform ?? null,
        onSelectCheckoutPath: selectCheckoutPath,
        creation,
    });

    const pullRequestReview = params.pullRequestReview;
    const onPullRequestCheckout = params.onPullRequestCheckout;
    const pullRequestStep = React.useMemo(() => pullRequestReview && onPullRequestCheckout
        ? buildPullRequestReviewStep(pullRequestReview, onPullRequestCheckout) : null,
    [pullRequestReview, onPullRequestCheckout]);
    const refreshRepoScmSnapshot = params.refreshRepoScmSnapshot;
    return React.useMemo<AgentInputExtraActionChip | null>(() => {
        const rootStep = pullRequestStep ?? picker?.rootStep;
        if (!rootStep) return null;
        const label = pullRequestReview?.label ?? picker?.selectedLabel ?? t('newSession.checkout.selectTitle');
        return {
            key: CHIP_KEY,
            controlId: 'checkout',
            placement: getNewSessionCheckoutActionChipPlacement(),
            collapsedOptionsPopover: {
                presentation: 'list',
                onOpen: pullRequestStep ? undefined : refreshRepoScmSnapshot,
                title: t('newSession.checkout.selectTitle'),
                label,
                icon: (tint: string) => normalizeNodeForView(<Icon name="git-branch" size={16} color={tint} />),
                rootStep,
                ...(!pullRequestStep && picker?.renameStep ? { openAt: picker.renameStep } : {}),
                selectedOptionId: pullRequestStep ? undefined : picker?.selectedOptionId,
                onSelect: () => {
                    // Selection actions live on each SelectionList option's `onSelect`; the wrapper
                    // forwards the selected id here only for parity with the chip-picker contract.
                    // No-op: actions have already been dispatched by the option callbacks.
                },
                maxHeightCap: 480,
                maxWidthCap: 720,
                heightBehavior: 'stabilizedContentHeight',
            },
            render: (ctx) => (
                <CheckoutChip
                    ctx={ctx}
                    label={label}
                    checkoutPickerOpen={checkoutPickerOpen}
                    setCheckoutPickerOpen={setCheckoutPickerOpen}
                />
            ),
        };
    }, [checkoutPickerOpen, picker, pullRequestReview?.label, pullRequestStep, refreshRepoScmSnapshot, setCheckoutPickerOpen]);
}
