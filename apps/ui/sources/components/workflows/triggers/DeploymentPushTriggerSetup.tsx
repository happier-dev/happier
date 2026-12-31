import { Modal } from '@/modal';
import { resolveGithubHomeAppFailureCopy } from '@/components/plugins/homeChannelApps/githubHomeAppFailureCopy';
import { readHomeAppRefusalCode } from '@/components/plugins/homeChannelApps/homeAppApproval';
import type { PluginEventTriggerInput } from './sessionTriggerForm';
import * as React from 'react';
import type { View } from 'react-native';
import type { PluginEventAutomationSetupSeed } from '@/components/automations/editor/pluginEventAutomationSetup';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { DeploymentPushTriggerFields, showDeploymentPushDeliveryResult } from './DeploymentPushTriggerFields';
import { TriggerPopover } from './TriggerPopover';
import { buildDeploymentPushEventSeed, readHostedDeploymentPushSource, saveDeploymentPushTrigger, type DeploymentPushSetupConfig } from './deploymentPushSetup';

const NO_WORKFLOWS = [] as const;

/** Repository setup and save failures remain owned by the ordinary Event/trigger editor. */
type SetupProps = Readonly<{
  config: DeploymentPushSetupConfig;
  anchorRef: React.RefObject<View | null>;
  onRequestClose: () => void;
  eventSeed?: PluginEventAutomationSetupSeed;
  accountLifetime?: ServerAccountScopeLifetime | null;
}>;

export function DeploymentPushTriggerSetup({ config, ...props }: SetupProps) {
  return config.hosted
    ? <HostedDeploymentPushTriggerSetup {...props} config={config} />
    : <DeploymentPushTriggerEditor {...props} config={config} />;
}

function HostedDeploymentPushTriggerSetup(props: Omit<SetupProps, 'config'> & Readonly<{
  config: Extract<DeploymentPushSetupConfig, { hosted: true }>;
}>) {
  const { config, accountLifetime, onRequestClose } = props;
  const { repository, repositoryId } = config;
  const [source, setSource] = React.useState<PluginEventTriggerInput | null>(null);
  const close = React.useRef(onRequestClose);
  close.current = onRequestClose;
  React.useEffect(() => {
    if (!accountLifetime?.isCurrent()) return;
    let active = true;
    void readHostedDeploymentPushSource(repository, repositoryId, accountLifetime).then(source => {
      if (active && accountLifetime.isCurrent()) setSource(source);
    }, error => {
      if (!active || !accountLifetime.isCurrent()) return;
      close.current();
      void Modal.alert(t('common.error'), resolveGithubHomeAppFailureCopy(readHomeAppRefusalCode(error)));
    });
    return () => { active = false; };
  }, [repository, repositoryId, accountLifetime]);
  return source ? <DeploymentPushTriggerEditor {...props} fixedSource={source} /> : null;
}

function DeploymentPushTriggerEditor(props: SetupProps & Readonly<{ fixedSource?: PluginEventTriggerInput }>) {
  const [approval, setApproval] = React.useState<'automatic' | 'ask' | undefined>();
  const [branch, setBranch] = React.useState('');
  const eventSeed = props.config.hosted ? undefined : props.eventSeed ?? buildDeploymentPushEventSeed(props.config);
  const displayedApproval = approval ?? 'automatic';
  return <TriggerPopover
    testID="deployment-push-trigger-setup"
    anchorRef={props.anchorRef}
    onRequestClose={props.onRequestClose}
    newTitle={t('workflows.examples.deployOnPush.title')}
    initial={null}
    initialWhen={{ kind: 'pluginEvent', value: props.fixedSource ?? null, eventRef: eventSeed?.eventRef }}
    fixedEventSource={props.config.hosted}
    initialEventSeed={eventSeed}
    whenKinds={['pluginEvent']}
    sessionId={null}
    showThen={false}
    accountLifetime={props.accountLifetime}
    workflowOptions={NO_WORKFLOWS}
    machineId={props.config.hosted ? null : props.config.project.machineId}
    directory={props.config.hosted ? null : props.config.project.directory}
    serverId={props.accountLifetime?.scope.serverId ?? props.config.environment.serverId}
    afterRows={when => <DeploymentPushTriggerFields branch={branch} onBranchChange={setBranch}
      approval={displayedApproval} automaticOnly={props.config.hosted} inherited={approval === undefined} onApprovalChange={setApproval}
      environment={props.config.environment}
      confirmedWebhookEndpointId={props.fixedSource?.observationTransport.kind === 'durablePush'
        ? props.fixedSource.observationTransport.webhookEndpointId : undefined}
      source={when.kind === 'pluginEvent' ? when.value : undefined} />}
    onSubmit={async (_value, write) => {
      if (write.trigger === null) return;
      const saved = await saveDeploymentPushTrigger(props.config, write.trigger,
        props.config.hosted ? 'automatic' : approval, branch,
        props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime });
      showDeploymentPushDeliveryResult(saved.managedGithubRepositoryHook);
      fireAndForget(sync.refreshAutomations());
    }}
  />;
}
