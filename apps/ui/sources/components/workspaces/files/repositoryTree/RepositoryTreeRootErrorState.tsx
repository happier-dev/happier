import { isFilesystemErrorRetryable, resolveFilesystemErrorReason } from '@/components/ui/filesystemBrowser/filesystemErrorReason';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { CheckoutUnreachableState, resolveCheckoutReadPresence, useAnnouncedCheckoutMachine, useCheckoutReachability, type CheckoutMachineScope } from '@/components/workspaces/reachability/checkoutReachability';
import { MANAGED_POWER_REQUIRED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { ManagedWorkspaceStoppedState } from '@/components/workspaces/reachability/ManagedWorkspaceStoppedState';
import { useCheckoutFolderMissingSaidAbove } from '@/components/workspaces/reachability/checkoutFolderMissing';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { t } from '@/text';

/** Files failures belong here, including an unresolved target before any directory read. */
export function RepositoryTreeRootErrorState(props: Readonly<{
    /** The machine the files live on, so the title says where the listing failed. */
    machineName?: string | null;
    /** Known attribution when target resolution cannot yet supply an executable scope. */
    machineScope?: CheckoutMachineScope | null;
    /** The attached workspace this listing reads; a stopped one offers Start through its managed owner. */
    workspaceScope?: WorkspaceScopeBase | null;
}> & (Readonly<{ kind?: 'error'; error: string; onRetry: () => void }>
    | Readonly<{ kind: 'unavailable'; error?: never; onRetry?: () => void }>)) {
    // A listing that waits for an unreachable machine is that one state, not a failure of its own.
    const announcedMachine = useAnnouncedCheckoutMachine();
    const machineScope = props.machineScope ?? announcedMachine;
    const reachability = useCheckoutReachability(machineScope);
    const folderMissingSaidAbove = useCheckoutFolderMissingSaidAbove();
    // A cold controller has not answered presence yet, so no listing was attempted.
    const presence = props.kind === 'unavailable' ? resolveCheckoutReadPresence(reachability, machineScope != null) : null;
    if (presence === 'unreachable') {
        return <CheckoutUnreachableState reachability={reachability} returns={t('projects.checkouts.filesReturn')} testID="repository-tree-unreachable" />;
    }
    if (presence === 'pending') {
        return <SurfaceStateCard testID="repository-tree-root-loading" kind="loading" title={t('common.loading')} />;
    }
    // A stopped workspace is not a listing failure: it names the workspace and its one next step (lab project-stoppedCold).
    if (props.kind !== 'unavailable' && props.error === MANAGED_POWER_REQUIRED) {
        return <ManagedWorkspaceStoppedState testID="repository-tree-root-error" workspaceName={props.machineName ?? null}
            reason={t('files.pane.managedStoppedReason')} workspaceScope={props.workspaceScope ?? null} onStarted={props.onRetry} />;
    }
    const folderMissing = props.kind !== 'unavailable' && props.error === 'root_not_found';
    const missingOn = folderMissing && !folderMissingSaidAbove ? props.machineName : null;
    // The sentence is said once: in this title, or by the page above.
    const reason = missingOn || (folderMissing && folderMissingSaidAbove) ? undefined : props.kind === 'unavailable'
        ? t('files.pane.workspaceUnavailableReason')
        : resolveFilesystemErrorReason(props.error);

    return <SurfaceStateCard
        testID="repository-tree-root-error"
        kind={props.kind ?? 'error'}
        iconName="folder"
        size={folderMissing && folderMissingSaidAbove ? 'line' : undefined}
        title={missingOn
            ? t('files.pane.rootMissingTitle', { machine: missingOn })
            : props.machineName
            ? t('files.pane.rootErrorTitle', { machine: props.machineName })
            : t('files.pane.rootErrorTitleUnnamed')}
        reason={reason}
        diagnosticCode={props.error}
        action={props.onRetry && isFilesystemErrorRetryable(props.error)
            ? { label: t('common.retry'), onPress: props.onRetry } : undefined}
    />;
}
