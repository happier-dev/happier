import * as React from 'react';
import type { ManagedGithubRepositoryHookSaveResultV1 } from '@happier-dev/protocol/automations/event-setup-result';
import type { AutomationPluginEventDefinitionTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import { Modal } from '@/modal';
import { namesExactDeploymentBranch, readDeploymentPushManagedRepositoryId } from './deploymentPushSetup';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { useEnvironmentName } from '@/components/projects/deployments/useEnvironmentName';
import { t } from '@/text';

export function DeploymentPushTriggerFields(props: Readonly<{
  branch: string; onBranchChange: (value: string) => void;
  approval: 'automatic' | 'ask'; inherited?: boolean;
  /** Why this repository’s deploys can only ask first. */
  askOnlyReason?: string;
  /** These deploys use a key shared with the Team: one exact branch, and no asking first. */
  teamKey?: boolean;
  onApprovalChange: (value: 'automatic' | 'ask') => void;
  /** Where these deploys go. The row names it once read, since nothing asks again before one runs. */
  environment: Readonly<{ serverId: string; environmentId: string }> | null;
  source?: Omit<AutomationPluginEventDefinitionTrigger, 'enabled'> | null;
  confirmedWebhookEndpointId?: string | null;
}>) {
  const { name } = useEnvironmentName(props.environment?.serverId ?? null, props.environment?.environmentId ?? null);
  // A webhook is not checked in the meantime, so until it is confirmed there is nothing to say about its delivery.
  const deliverySubtitle = props.source
    ? props.source.observationTransport.kind === 'durablePush'
      ? (props.confirmedWebhookEndpointId && props.source.observationTransport.webhookEndpointId === props.confirmedWebhookEndpointId
        && props.source.eventRef.pluginId === GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId
        ? t('projects.deployments.pushDelivery.webhook') : null)
      : readDeploymentPushManagedRepositoryId(props.source) !== undefined
        ? t('projects.deployments.pushDelivery.managedOnSave')
        : t('projects.deployments.pushDelivery.polling')
    : null;
  const branchHelp = props.teamKey ? t('projects.deployments.overviewStatus.pushTeamKey.branch') : undefined;
  return <>
    <Item title={t('projects.open.branch')} showChevron={false}
      subtitle={branchHelp} subtitleLines={0} rightElement={<FieldTextInput
      testID="deployment-push-branch" value={props.branch} onChangeText={props.onBranchChange}
      placeholder={props.teamKey ? undefined : t('projects.deployments.overviewStatus.pushEveryBranch')}
      invalid={props.teamKey && props.branch.trim() !== '' && !namesExactDeploymentBranch(props.branch)}
      accessibilityHint={branchHelp}
      accessibilityLabel={t('projects.open.branch')} autoCapitalize="none" />} />
    <SegmentedChoiceItem title={t('settingsApiTokens.grant.deployApproval.title')}
      testIDPrefix="deployment-push-approval" value={props.approval}
      valueSource={props.inherited ? 'inherited' : 'set'} onChange={props.onApprovalChange}
      options={[
        { id: 'automatic', label: t('settingsApiTokens.grant.deployApproval.automatic'),
          description: name === null ? t('settingsApiTokens.grant.deployApproval.automaticDescription')
            : t('settingsApiTokens.grant.deployApproval.automaticNamedDescription', { name }),
          unavailableReason: props.askOnlyReason },
        { id: 'ask', label: t('settingsApiTokens.grant.deployApproval.ask'),
          description: props.askOnlyReason ? undefined : t('settingsApiTokens.grant.deployApproval.askDescription'),
          // One reason at a time: when neither choice works, Automatic's own says why.
          disabled: props.teamKey,
          unavailableReason: props.teamKey && !props.askOnlyReason ? t('projects.deployments.overviewStatus.pushTeamKey.askUnavailable') : undefined },
      ]} />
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
