import type { DeploymentSecretRecipientV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { describeSecretsSent } from './deploymentSecretRecipients';

export function DeploymentSecretRecipientsNotice({ recipients, serverId, testID }: Readonly<{
  recipients: readonly DeploymentSecretRecipientV1[];
  serverId?: string;
  testID: string;
}>) {
  const machineNames = useMachineDisplayNamesById(recipients.map(recipient => recipient.machineId), { serverId });
  const title = describeSecretsSent(recipients, machineNames);
  return title ? <SurfaceStateCard testID={testID} size="line" kind="empty" iconName="lock" title={title} /> : null;
}
