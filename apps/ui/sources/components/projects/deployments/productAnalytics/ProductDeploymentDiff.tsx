import type { ScmRevisionRangeV1 } from '@happier-dev/protocol/scm';
import type { MachineWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildProjectRouteHref } from '@/components/projects/detail/projectRouteState';
import { useCapturedScmComparison } from '@/components/sessions/files/comparison/useCapturedScmComparison';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { scmReviewComparisonOfCaptured } from '@/sync/domains/scm/diffSummary/selection';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { DeploymentSourceCheckoutRow, useOwnSourceCheckout } from '../DeploymentSourceCheckoutRow';
import { useDeploymentRepositoryComparison } from '../useDeploymentRepositoryComparison';

type Props = Readonly<{
  projectSourceId: string;
  range: ScmRevisionRangeV1;
  lifetime: ServerAccountScopeLifetime;
}>;

/** Mounted only when the person asks to view the changes between the two releases. */
export function ProductDeploymentDiff(props: Props) {
  const { serverId } = props.lifetime.scope;
  const workspace = useOwnSourceCheckout(props.projectSourceId, serverId, 'machine');
  return workspace
    ? <ProductDeploymentCheckoutDiff {...props} workspace={workspace} />
    : <DeploymentSourceCheckoutRow testID="product-deployment-diff.checkout" projectSourceId={props.projectSourceId}
        serverId={serverId} checkout={null} purpose={t('projects.deployments.editors.comparisonNeedsCheckout')} />;
}

function ProductDeploymentCheckoutDiff({ lifetime, range, workspace }: Props & { workspace: MachineWorkspaceRefV1 }) {
  const router = useRouter();
  const { serverId, accountId } = lifetime.scope;
  const active = lifetime.isCurrent();
  const history = useDeploymentRepositoryComparison({ range, serverId, accountId, workspaceRef: workspace,
    demand: { mounted: true, visible: active, focused: active } });
  const checkout = { machineId: workspace.machineId, basePath: workspace.rootPath };
  const capture = useCapturedScmComparison({ host: { machineId: workspace.machineId }, machine: checkout,
    identity: checkout, serverId, comparison: range, active,
    // The summary displays the index's total. The normal Changes view owns demand for the file pages.
    indexPageSize: 1 });
  const historyUnavailable = history.unavailable || (history.comparison !== null && !history.proven && !history.pending);
  if (historyUnavailable || capture.error) {
    return <SurfaceStateCard kind="unavailable" size="line" title={t('projects.deployments.editors.comparisonUnavailable')}
      detail={historyUnavailable ? undefined : capture.error ?? undefined}
      diagnosticCode={historyUnavailable ? history.unreadable?.code ?? undefined : capture.failure?.errorCode}
      action={{ label: t('common.retry'), onPress: historyUnavailable ? history.refresh : capture.retry }} />;
  }
  const comparison = history.proven && capture.comparison && scmReviewComparisonOfCaptured(capture.comparison);
  if (!comparison) return <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />;
  const files = capture.comparison?.inventory.state === 'complete'
    ? capture.page?.totalFiles ?? capture.comparison.inventory.files.length : null;
  const count = history.newerCommitCount;
  return <Item testID="product-deployment-diff.files" title={t('common.files')}
    subtitle={count !== null && files !== null ? t('deploymentTelemetry.product.impact.commits', { count, files }) : undefined}
    onPress={() => {
      if (!lifetime.isCurrent()) return;
      router.push(buildProjectRouteHref({ workspaceRefId: workspace.id, serverId, segment: 'changes',
        activeRootPath: workspace.rootPath, defaultRootPath: workspace.rootPath,
        details: { kind: 'scmReview', comparison, view: 'files', explain: false } }) as never);
    }} />;
}
