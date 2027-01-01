import * as React from 'react';
import type { ManagedGithubRepositoryHookSaveResultV1 } from '@happier-dev/protocol/automations/event-setup-result';
import type { AutomationPluginEventDefinitionTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { Modal } from '@/modal';
import { readDeploymentPushManagedRepositoryId } from './deploymentPushSetup';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { useEnvironmentName } from '@/components/projects/deployments/useEnvironmentName';
import { t } from '@/text';

export function DeploymentPushTriggerFields(props: Readonly<{
  branch: string; onBranchChange: (value: string) => void;
  approval: 'automatic' | 'ask'; inherited?: boolean; askOnly?: boolean;
  onApprovalChange: (value: 'automatic' | 'ask') => void;
  /** Where these deploys go. The row names it once read, since nothing asks again before one runs. */
  environment: Readonly<{ serverId: string; environmentId: string }> | null;
  source?: Omit<AutomationPluginEventDefinitionTrigger, 'enabled'> | null;
  confirmedWebhookEndpointId?: string | null;
}>) {
  const { name } = useEnvironmentName(props.environment?.serverId ?? null, props.environment?.environmentId ?? null);
  const deliverySubtitle = props.source
    ? props.source.observationTransport.kind === 'durablePush'
      ? (props.confirmedWebhookEndpointId && props.source.observationTransport.webhookEndpointId === props.confirmedWebhookEndpointId
        ? t('projects.deployments.pushDelivery.webhook')
        : t('projects.deployments.pushDelivery.pending'))
      : readDeploymentPushManagedRepositoryId(props.source) !== undefined
        ? t('projects.deployments.pushDelivery.managedOnSave')
        : t('projects.deployments.pushDelivery.polling')
    : null;
  return <>
    <Item title={t('projects.open.branch')} showChevron={false} rightElement={<FieldTextInput
      testID="deployment-push-branch" value={props.branch} onChangeText={props.onBranchChange}
      accessibilityLabel={t('projects.open.branch')} autoCapitalize="none" />} />
    {props.askOnly ? <Item mode="info" title={t('settingsApiTokens.grant.deployApproval.ask')}
      subtitle={t('settingsApiTokens.grant.deployApproval.askDescription')} /> : <SegmentedChoiceItem title={t('settingsApiTokens.grant.deployApproval.title')}
      testIDPrefix="deployment-push-approval" value={props.approval}
      valueSource={props.inherited ? 'inherited' : 'set'} onChange={props.onApprovalChange}
      options={[
        { id: 'automatic', label: t('settingsApiTokens.grant.deployApproval.automatic'),
          description: name === null ? t('settingsApiTokens.grant.deployApproval.automaticDescription')
            : t('settingsApiTokens.grant.deployApproval.automaticNamedDescription', { name }) },
        { id: 'ask', label: t('settingsApiTokens.grant.deployApproval.ask'),
          description: t('settingsApiTokens.grant.deployApproval.askDescription') },
      ]} />}
    {deliverySubtitle ? <Item mode="info" testID="deployment-push-trigger-setup.delivery"
      title={t('projects.deployments.pushDelivery.title')}
      subtitle={deliverySubtitle} /> : null}
  </>;
}

export function showDeploymentPushDeliveryResult(delivery: ManagedGithubRepositoryHookSaveResultV1 | undefined) {
  if (!delivery || delivery.kind === 'webhook') return;
  const code = delivery.kind === 'polling' ? delivery.code : undefined;
  if (code === 'github_webhook_home_unreachable') {
    void Modal.alert(t('projects.deployments.pushDelivery.saved'), [
      t('workflows.problem.githubWebhookHomeUnreachable'),
      t('projects.deployments.pushDelivery.polling'),
    ].join(' '));
    return;
  }
  const needsReconnect = code === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialScopeMissing
    || code === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;
  const detail = delivery.kind === 'pendingVerification' ? 'pending'
    : code === 'route_unavailable' ? 'polling' : needsReconnect ? 'reconnect' : 'unconfirmed';
  void Modal.alert(t('projects.deployments.pushDelivery.saved'), t(`projects.deployments.pushDelivery.${detail}`));
}
