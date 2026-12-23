import * as React from 'react';
import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { DeploymentBrokerGrantWithdrawRow, readDeploymentBrokerGrantClose } from './DeploymentBrokerGrantWithdrawal';
import { DeploymentPlatformCredentialDisclosure } from './DeploymentPlatformCredentialDisclosure';
import type { DeploymentActions } from './deploymentActions';
import { useDeploymentPlatformTargetTitles } from './DeploymentPlatformTargetSheet';

/** Present the runtime link's recorded identity; the viewer's deploy permission does not own its credentials. */
export function DeploymentPlatformAccess(props: Readonly<{
  detail: DeploymentEnvironmentReadDetailV1;
  scope: ServerAccountScope | null;
  lifetime: ServerAccountScopeLifetime | null;
  /** The Environment's grant withdrawal, where this viewer may change its Links. */
  withdrawBrokerGrant?: DeploymentActions['withdrawBrokerGrant'] | null;
}>) {
  const runtime = props.detail.runtimeTargetLink;
  const row = props.detail.targetLinks.find(item => item.targetLink.id === runtime?.id);
  const content = row?.content;
  const principal = content?.credentialPrincipal;
  const provider = content?.providerIdentity;
  const platformTitle = useDeploymentPlatformTargetTitles(props.lifetime, principal !== undefined && runtime?.source.kind === 'plugin');
  if (!runtime || !principal || !provider) return null;
  const platform = runtime.source.kind === 'plugin' ? platformTitle(runtime.source) ?? t('projects.deployments.platformLink.platform')
    : t('projects.deployments.platformLink.platform');
  const withdrawBrokerGrant = props.withdrawBrokerGrant ?? null;
  const close = withdrawBrokerGrant ? readDeploymentBrokerGrantClose(props.detail.environment, row, props.scope?.accountId ?? null) : null;
  return <DeploymentPlatformCredentialDisclosure principal={principal} provider={provider}
    platform={platform} scope={props.scope} lifetime={props.lifetime} serverId={props.detail.environment.serverId}>
    {close && withdrawBrokerGrant ? <DeploymentBrokerGrantWithdrawRow key={close.resourceId} close={close} withdrawBrokerGrant={withdrawBrokerGrant}
      platform={platform} testID="project-deployments.environment.permissions.platform.withdraw" /> : null}
  </DeploymentPlatformCredentialDisclosure>;
}
