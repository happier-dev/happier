import * as React from 'react';
import { useFeatureLocalPolicySettings } from '@/hooks/server/useFeatureLocalPolicySettings';
import { resolveLocalFeaturePolicyEnabled } from '@/sync/domains/features/featureLocalPolicy';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { UnboundSessionHomeScopeCard } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageLoadingRows } from '@/components/ui/layout/PageLoadingRows';
import { useServerCredentialAccountScopeDisplayBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useDeviceType } from '@/utils/platform/responsive';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { DeploymentEnvironmentDraft } from './DeploymentEnvironmentDraft';
import { useDeploymentProjectChoice } from './DeploymentProjectChoice';
import { createDeploymentActions } from './deploymentActions';
import { buildDeploymentEnvironmentHref, type DeploymentNewDefinitionKind } from './deploymentNavigation';
import { useActiveDeploymentAccountLifetime } from './useDeploymentProject';

/** The Store/New app door holds a Project choice; the ordinary create Action commits it with the Environment. */
export function DeploymentDefinitionDraftPage(props: Readonly<{ serverId: string | null; definitionKind: DeploymentNewDefinitionKind;
  /** The Machine a "Deploy an app here" door chose (route `deployMachine`); the draft starts on it. */
  initialMachineId?: string | null }>) {
  const explicitServerId = props.serverId?.trim() || null;
  const activeLifetime = useActiveDeploymentAccountLifetime();
  // An unsent draft stays shown while the same Account's credential is rechecked; another Account or a sign-out drops it.
  const { displayBinding, resolution } = useServerCredentialAccountScopeDisplayBinding(explicitServerId);
  const lifetime = explicitServerId ? displayBinding : activeLifetime;
  const initialMachineId = props.initialMachineId ?? null;
  const canDeploy = resolveLocalFeaturePolicyEnabled('deployments', useFeatureLocalPolicySettings());
  if (explicitServerId && !lifetime && resolution.kind !== 'resolving' && resolution.kind !== 'bound') {
    return <ItemList>
      <UnboundSessionHomeScopeCard resolution={resolution} serverId={explicitServerId} testIDPrefix="project-deployments.definition" />
    </ItemList>;
  }
  if (lifetime && !canDeploy) return <SurfaceStateCard kind="unavailable" title={t('projects.deployments.unavailableTitle')} />;
  return lifetime ? <DefinitionDraft
    key={JSON.stringify([lifetime.scope.serverId, lifetime.scope.accountId, props.definitionKind, initialMachineId])}
    lifetime={lifetime} definitionKind={props.definitionKind} initialMachineId={initialMachineId} />
    : <PageLoadingRows testID="project-deployments.definition.loading" header />;
}

function DefinitionDraft(props: Readonly<{ lifetime: ServerAccountScopeLifetime; definitionKind: DeploymentNewDefinitionKind; initialMachineId: string | null }>) {
  const router = useRouter();
  const phone = useDeviceType() === 'phone';
  const projectChoice = useDeploymentProjectChoice({ lifetime: props.lifetime, initiallyNew: true });
  const actions = React.useMemo(() => createDeploymentActions(props.lifetime), [props.lifetime]);
  return <DeploymentEnvironmentDraft lifetime={props.lifetime} sourceId={null} projectChoice={projectChoice}
    definitionKind={props.definitionKind} phone={phone} actions={actions} initialMachineId={props.initialMachineId}
    onDiscard={() => safeRouterBack({ router, fallbackHref: '/projects/new-app' })}
    onApprovalRequested={artifactId => router.pushRetainingCurrent(buildApprovalHref(artifactId, props.lifetime.scope.serverId))}
    onSaved={(environmentId, { projectSourceId, tab }) => {
      router.replace(buildDeploymentEnvironmentHref({ serverId: props.lifetime.scope.serverId, projectSourceId,
        environmentId, ...(tab ? { tab } : {}) }) as never);
    }} />;
}
