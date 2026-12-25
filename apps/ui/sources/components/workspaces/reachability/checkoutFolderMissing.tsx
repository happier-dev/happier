import * as React from 'react';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';

import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { useWorkspaceScmSnapshotError } from '@/sync/domains/state/storage';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { t } from '@/text';

import { useCheckoutReachability } from './checkoutReachability';

const FolderMissingSaidAbove = React.createContext(false);

/** The page above already says the checkout's folder is gone, so a card beneath it leaves the cause out. */
export function useCheckoutFolderMissingSaidAbove(): boolean {
  return React.useContext(FolderMissingSaidAbove);
}

/**
 * The page's one line for a checkout whose folder was renamed or deleted on its computer. It reads the answer
 * the page's source control read already has; a computer that isn't answering has its own line.
 */
export function CheckoutFolderMissingScope(
  props: Readonly<{ scope: WorkspaceScopeBase | null; children: React.ReactNode }>,
) {
  const error = useWorkspaceScmSnapshotError(props.scope);
  const reachability = useCheckoutReachability(props.scope);
  const missing = error?.errorCode === SCM_OPERATION_ERROR_CODES.ROOT_NOT_FOUND && !reachability.unreachable;
  return (
    <>
      {missing ? <SurfaceFreshnessLine testID="project-checkout-folder-missing" tone="warning"
        reason={t('files.pane.rootMissingTitle', { machine: reachability.machineName })} /> : null}
      <FolderMissingSaidAbove.Provider value={missing}>{props.children}</FolderMissingSaidAbove.Provider>
    </>
  );
}
