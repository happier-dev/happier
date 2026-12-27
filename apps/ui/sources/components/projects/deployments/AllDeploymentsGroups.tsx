import type { DeploymentEnvironmentCollectionV1 } from '@happier-dev/deployments/contracts/v1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { DeploymentEnvironmentRows, type DeploymentEnvironmentColumnsBinding } from './DeploymentEnvironmentRows';

/** Environment rows banded by Project, shared by Services → Apps and Machine → What runs here. */
export function AllDeploymentsGroups(
  props: Readonly<{
    items: readonly DeploymentEnvironmentCollectionV1['items'][number][];
    serverId: string;
    lifetime: ServerAccountScopeLifetime | null;
    /** Rows shown for "Not backed up" open where that Environment's backups are set up. */
    openBackups?: boolean;
    /** On a Machine's own page: rows leave out the Machine they all run on (lab hereMachine). */
    hereMachine?: boolean;
    /** Services → Apps: the table's Columns choice. */
    columns?: DeploymentEnvironmentColumnsBinding;
    demandColumnProjection?: boolean;
  }>,
) {
  return (
    <DeploymentEnvironmentRows
      items={props.items}
      serverId={props.serverId}
      lifetime={props.lifetime}
      testID="all-deployments"
      accessibilityLabel={t('projects.deployments.services.apps')}
      {...(props.openBackups ? { openBackups: true } : {})}
      {...(props.hereMachine ? { hereMachine: true } : {})}
      {...(props.columns ? { columns: props.columns } : {})}
      demandColumnProjection={props.demandColumnProjection === true}
    />
  );
}
