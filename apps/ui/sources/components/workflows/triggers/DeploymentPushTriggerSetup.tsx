import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED } from '@happier-dev/protocol/automations/event-setup-result';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import { GITLAB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';

import { Modal } from '@/modal';
import { describeWebhookMayRemain } from '@/components/workflows/presentation/describeWebhookMayRemain';
import { readScopedConnectedAccountActionFormOptions } from '@/sync/ops/connectedAccounts/connectedAccountFormOptions';
import { connectedAccountBrokerFailure } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { stageHostedRepositoryPush } from './hostedRepositoryPushSetup';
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
import { buildDeploymentPushEventSeed, describeHostedDeploymentPushFailure, readHostedDeploymentPushSource, saveDeploymentPushTrigger, type DeploymentPushSetupConfig } from './deploymentPushSetup';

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
  const { repository, repositoryId, provider } = config;
  const repositoryOrigin = provider?.baseUrl;
  const [setup, setSetup] = React.useState<HostedSetup | null>(null);
  const [, refreshSetup] = React.useReducer(version => version + 1, 0);
  const activeSetup = React.useRef<AbortSignal>(null);
  const close = React.useRef(onRequestClose);
  close.current = onRequestClose;
  React.useEffect(() => {
    if (!accountLifetime?.isCurrent()) return;
    const controller = new AbortController();
    const { signal } = controller;
    activeSetup.current = signal;
    const retirement = accountLifetime.onRetire(() => controller.abort());
    let prepared: HostedSetup | null = null;
    const discard = (pending: HostedSetup | null) => {
      if (!pending?.registration || pending.saved || !accountLifetime.isCurrent()) return;
      void pending.registration.discard().catch(error => {
        if (!accountLifetime.isCurrent()) return;
        const code = parseActionExecuteFailure(error)?.errorCode ?? readHomeAppRefusalCode(error);
        Modal.alert(t('projects.deployments.pushDelivery.title'), code === HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED
          ? describeWebhookMayRemain([(repositoryOrigin ? GITLAB_CONNECTED_ACCOUNT_SERVICE : GITHUB_CONNECTED_ACCOUNT_SERVICE).pluginId])
          : describeHostedDeploymentPushFailure(code));
      });
    };
    void (async () => {
      if (!repositoryOrigin) {
        try {
          return { source: await readHostedDeploymentPushSource(repository, repositoryId, accountLifetime) };
        } catch (error) {
          const code = readHomeAppRefusalCode(error);
          if (code !== 'route_unavailable' && code !== 'github_app_not_installed') throw error;
        }
      }
      signal.throwIfAborted();
      const service = repositoryOrigin ? GITLAB_CONNECTED_ACCOUNT_SERVICE : GITHUB_CONNECTED_ACCOUNT_SERVICE;
      const options = await readScopedConnectedAccountActionFormOptions(accountLifetime, service, signal);
      const accounts = options.flatMap(({ value, label }) => 'service' in value ? [{ value, label }] : []);
      if (accounts.length === 0) return connectedAccountBrokerFailure('broker_credential_unavailable');
      let credential: QualifiedConnectedAccountRef | undefined;
      await Modal.alertAsync(t('projects.sources.chooseAccount'), undefined, [
        ...accounts.map(({ value, label }) => ({ text: label, onPress: () => { credential = value; } })),
        { text: t('common.cancel'), style: 'cancel' },
      ], { signal });
      if (!credential) return null;
      const registration = await stageHostedRepositoryPush({ repository, repositoryId,
        ...(repositoryOrigin ? { provider: { kind: 'gitlab', baseUrl: repositoryOrigin } } : {}) },
      credential, accountLifetime, signal);
      return { source: registration.source, registration };
    })().then(answer => {
      prepared = answer;
      if (signal.aborted || !accountLifetime.isCurrent()) return discard(answer);
      if (answer) setSetup(answer);
      else close.current();
    }, error => {
      if (signal.aborted || !accountLifetime.isCurrent()) return;
      close.current();
      void Modal.alert(t('projects.deployments.overviewStatus.pushSetupFailed'),
        describeHostedDeploymentPushFailure(parseActionExecuteFailure(error)?.errorCode ?? readHomeAppRefusalCode(error)));
    });
    return () => {
      retirement.dispose();
      controller.abort();
      discard(prepared);
    };
  }, [repository, repositoryId, repositoryOrigin, accountLifetime]);
  return setup ? <DeploymentPushTriggerEditor {...props} hostedSetup={setup} onAskFallback={async () => {
    const current = setup.registration;
    const signal = activeSetup.current;
    if (!current?.retryAsAsk || !signal || signal.aborted) return false;
    await current.discard();
    const registration = await current.retryAsAsk();
    if (signal.aborted) {
      await registration.discard();
      return false;
    }
    setup.registration = registration;
    setup.source = registration.source;
    refreshSetup();
    return true;
  }} /> : null;
}

type HostedSetup = {
  source: PluginEventTriggerInput;
  registration?: Awaited<ReturnType<typeof stageHostedRepositoryPush>>;
  saved?: true;
};

function DeploymentPushTriggerEditor(props: SetupProps & Readonly<{ hostedSetup?: HostedSetup; onAskFallback?: () => Promise<boolean> }>) {
  const fixedSource = props.hostedSetup?.source;
  const [approval, setApproval] = React.useState<'automatic' | 'ask' | undefined>();
  const [branch, setBranch] = React.useState('');
  const eventSeed = props.config.hosted ? undefined : props.eventSeed ?? buildDeploymentPushEventSeed(props.config);
  const askOnly = props.hostedSetup?.registration?.askOnly === true;
  const displayedApproval = askOnly ? 'ask' : approval ?? 'automatic';
  return <TriggerPopover
    key={fixedSource?.sourceInstanceId}
    testID="deployment-push-trigger-setup"
    anchorRef={props.anchorRef}
    onRequestClose={props.onRequestClose}
    newTitle={t('workflows.examples.deployOnPush.title')}
    initial={null}
    initialWhen={{ kind: 'pluginEvent', value: fixedSource ?? null, eventRef: eventSeed?.eventRef }}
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
      approval={displayedApproval} inherited={approval === undefined} onApprovalChange={setApproval} askOnly={askOnly}
      environment={props.config.environment}
      confirmedWebhookEndpointId={!props.hostedSetup?.registration && fixedSource?.observationTransport.kind === 'durablePush'
        ? fixedSource.observationTransport.webhookEndpointId : undefined}
      source={when.kind === 'pluginEvent' ? when.value : undefined} />}
    onSubmit={async (_value, write) => {
      if (write.trigger === null) return;
      try {
        await props.hostedSetup?.registration?.register();
      } catch (error) {
        if (parseActionExecuteFailure(error)?.errorCode === 'gitlab_webhook_signing_unavailable'
          && await props.onAskFallback?.()) return false;
        throw error;
      }
      const saved = await saveDeploymentPushTrigger(props.config, write.trigger,
        askOnly ? 'ask' : approval, branch,
        props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime });
      if (props.hostedSetup) props.hostedSetup.saved = true;
      showDeploymentPushDeliveryResult(saved.managedGithubRepositoryHook);
      fireAndForget(sync.refreshAutomations());
    }}
  />;
}
