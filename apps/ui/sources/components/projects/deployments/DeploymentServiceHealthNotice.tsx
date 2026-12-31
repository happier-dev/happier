import type { DeploymentHealthLeadingCauseV1 } from '@happier-dev/deployments';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { t } from '@/text';
import { deploymentServiceHealthTitle } from './deploymentPresentation';

export function DeploymentServiceHealthNotice({ cause, serverId, testID, tone }: Readonly<{
  cause: Extract<DeploymentHealthLeadingCauseV1, { kind: 'service' }>;
  serverId: string;
  testID: string;
  tone: 'danger' | 'warning';
}>) {
  const router = useRouter();
  return (
    <AttentionBanner
      testID={testID}
      tone={tone}
      title={deploymentServiceHealthTitle(cause)}
      description={t(cause.state === 'notRunning' ? 'projects.deployments.overviewStatus.serviceNotRunningBody'
        : 'projects.deployments.overviewStatus.serviceCauseBody')}
      action={{
        label: t('projects.deployments.overviewStatus.openService'),
        onPress: () => router.push(machinePageHref({ door: 'rail', target: { machineId: cause.machineId, serverId },
          tab: { id: 'services', page: 'service', service: cause.serviceId } })),
      }}
    />
  );
}
