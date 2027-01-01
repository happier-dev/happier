import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED } from '@happier-dev/protocol/automations/event-setup-result';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import { GITLAB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { Modal } from '@/modal';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { describeWebhookMayRemain } from '@/components/workflows/presentation/describeWebhookMayRemain';
import { readScopedConnectedAccountActionFormOptions } from '@/sync/ops/connectedAccounts/connectedAccountFormOptions';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readBundledPluginName } from '@/sync/domains/plugins/ui/installedPluginText';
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
import { FieldSelect, TriggerPopover } from './TriggerPopover';
import { buildDeploymentPushEventSeed, describeHostedDeploymentPushFailure, namesExactDeploymentBranch, readHostedDeploymentPushSource, saveDeploymentPushTrigger, type DeploymentPushSetupConfig } from './deploymentPushSetup';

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

type HostedSetup = {
  source: PluginEventTriggerInput;
  registration?: Awaited<ReturnType<typeof stageHostedRepositoryPush>>;
  /** Saving found that this GitLab can only ask first; the form stayed open. */
  askFoundAtSave?: true;
  saved?: true;
};
type PushAccount = Readonly<{ value: QualifiedConnectedAccountRef; label: string }>;

function HostedDeploymentPushTriggerSetup(props: Omit<SetupProps, 'config'> & Readonly<{
  config: Extract<DeploymentPushSetupConfig, { hosted: true }>;
}>) {
  const { config, accountLifetime, onRequestClose } = props;
  const { repository, repositoryId, provider } = config;
  const repositoryOrigin = provider?.baseUrl;
  const service = repositoryOrigin ? GITLAB_CONNECTED_ACCOUNT_SERVICE : GITHUB_CONNECTED_ACCOUNT_SERVICE;
  const [setup, setSetup] = React.useState<HostedSetup | null>(null);
  const [, refreshSetup] = React.useReducer(version => version + 1, 0);
  /** Read only when no GitHub App brings this repository's pushes: an account then adds the webhook. */
  const [accounts, setAccounts] = React.useState<readonly PushAccount[] | null>(null);
  const [credential, setCredential] = React.useState<QualifiedConnectedAccountRef | null>(null);
  const [accountFailure, setAccountFailure] = React.useState<string | null>(null);
  const [accountsRead, readAccountsAgain] = React.useReducer(version => version + 1, 0);
  const activeSetup = React.useRef<AbortSignal>(null);
  const close = React.useRef(onRequestClose);
  close.current = onRequestClose;
  React.useEffect(() => {
    if (!accountLifetime?.isCurrent()) return;
    const controller = new AbortController();
    const { signal } = controller;
    const retirement = accountLifetime.onRetire(() => controller.abort());
    void (async () => {
      if (!repositoryOrigin) {
        try {
          const source = await readHostedDeploymentPushSource(repository, repositoryId, accountLifetime);
          if (!signal.aborted) setSetup({ source });
          return;
        } catch (error) {
          const code = readHomeAppRefusalCode(error);
          if (code !== 'route_unavailable' && code !== 'github_app_not_installed') throw error;
        }
      }
      signal.throwIfAborted();
      const options = await readScopedConnectedAccountActionFormOptions(accountLifetime, service, signal);
      if (signal.aborted) return;
      const read = options.flatMap(({ value, label }) => 'service' in value ? [{ value, label }] : []);
      setAccounts(read);
      if (read.length === 1) setCredential(read[0].value);
    })().catch(error => {
      if (signal.aborted || !accountLifetime.isCurrent()) return;
      close.current();
      void Modal.alert(t('projects.deployments.overviewStatus.pushSetupFailed'),
        describeHostedDeploymentPushFailure(parseActionExecuteFailure(error)?.errorCode ?? readHomeAppRefusalCode(error)));
    });
    return () => {
      retirement.dispose();
      controller.abort();
    };
  }, [repository, repositoryId, repositoryOrigin, service, accountLifetime, accountsRead]);
  React.useEffect(() => {
    if (!credential || !accountLifetime?.isCurrent()) return;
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
          ? describeWebhookMayRemain([service.pluginId])
          : describeHostedDeploymentPushFailure(code));
      });
    };
    setSetup(null);
    setAccountFailure(null);
    void stageHostedRepositoryPush({ repository, repositoryId,
      ...(repositoryOrigin ? { provider: { kind: 'gitlab', baseUrl: repositoryOrigin } } : {}) },
    credential, accountLifetime, signal).then(registration => {
      prepared = { source: registration.source, registration };
      if (signal.aborted || !accountLifetime.isCurrent()) return discard(prepared);
      setSetup(prepared);
    }, error => {
      if (signal.aborted || !accountLifetime.isCurrent()) return;
      setAccountFailure(resolveActionExecutionErrorMessage(error,
        t('projects.deployments.overviewStatus.pushAccount.refused', { repository }), { closedCodesOnly: true }));
    });
    return () => {
      retirement.dispose();
      controller.abort();
      discard(prepared);
    };
  }, [repository, repositoryId, repositoryOrigin, service, accountLifetime, credential]);
  const connect = async () => {
    if (!accountLifetime?.isCurrent()) return;
    const result = await presentConnectSheet({ scope: accountLifetime.scope, service, intent: 'add', methodOrder: 'declaredDefault',
      reason: t('projects.deployments.overviewStatus.pushAccount.missing', { repository }) });
    if (result.kind !== 'dismissed' && accountLifetime.isCurrent()) readAccountsAgain();
  };
  if (!setup && !accounts) return null;
  const providerName = readBundledPluginName(service.pluginId) ?? '';
  const accountTitle = t('projects.deployments.overviewStatus.pushAccount.title', { provider: providerName });
  const connectTitle = t('connectedServicesSetup.connectAccount', { account: providerName });
  return <DeploymentPushTriggerEditor {...props} hostedSetup={setup ?? undefined} accountMissing={accounts?.length === 0}
    accountRow={accounts === null ? undefined : accounts.length === 0
      ? <Item testID="deployment-push-account-missing" title={accountTitle} subtitleLines={0} showChevron={false}
        subtitle={t('projects.deployments.overviewStatus.pushAccount.missing', { repository })}
        rightElement={<RoundButton testID="deployment-push-account-connect" size="small" display="secondary" title={connectTitle}
          onPress={() => fireAndForget(connect())} />} />
      : <FieldSelect testID="deployment-push-account" title={accountTitle} listsNames
        subtitle={accountFailure ?? (credential && !setup ? t('common.loading')
          : t('projects.deployments.overviewStatus.pushAccount.use', { repository }))}
        items={accounts.map(({ value, label }) => ({ id: value.accountId, title: label }))}
        selectedId={credential?.accountId ?? null}
        onSelect={id => {
          const chosen = accounts.find(({ value }) => value.accountId === id);
          // The same account chosen again is another try.
          if (chosen && (accountFailure || id !== credential?.accountId)) setCredential({ ...chosen.value });
        }} />}
    onAskFallback={async () => {
      const current = setup?.registration;
      const signal = activeSetup.current;
      if (!setup || !current?.retryAsAsk || !signal || signal.aborted) return false;
      await current.discard();
      const registration = await current.retryAsAsk();
      if (signal.aborted) {
        await registration.discard();
        return false;
      }
      setup.registration = registration;
      setup.source = registration.source;
      setup.askFoundAtSave = true;
      refreshSetup();
      return true;
    }} />;
}

function DeploymentPushTriggerEditor(props: SetupProps & Readonly<{ hostedSetup?: HostedSetup; accountRow?: React.ReactNode; accountMissing?: boolean; onAskFallback?: () => Promise<boolean> }>) {
  const fixedSource = props.hostedSetup?.source;
  const [approval, setApproval] = React.useState<'automatic' | 'ask' | undefined>();
  const [branch, setBranch] = React.useState('');
  const eventSeed = props.config.hosted ? undefined : props.eventSeed ?? buildDeploymentPushEventSeed(props.config);
  const initialWhen = React.useMemo(() => ({ kind: 'pluginEvent' as const, value: fixedSource ?? null, eventRef: eventSeed?.eventRef }),
    [fixedSource, eventSeed?.eventRef]);
  const askOnly = props.hostedSetup?.registration?.askOnly === true;
  const teamKey = props.config.hosted === true && props.config.teamKey === true;
  const displayedApproval = askOnly && !teamKey ? 'ask' : approval ?? 'automatic';
  const askOnlyReason = !askOnly ? undefined : teamKey ? t('projects.deployments.overviewStatus.pushTeamKey.unsigned') : [t('projects.deployments.overviewStatus.pushAccount.askOnly'),
    ...(props.hostedSetup?.askFoundAtSave ? [t('projects.deployments.overviewStatus.pushAccount.notSavedYet')] : [])].join(' ');
  return <TriggerPopover
    testID="deployment-push-trigger-setup"
    anchorRef={props.anchorRef}
    onRequestClose={props.onRequestClose}
    newTitle={t('workflows.examples.deployOnPush.title')}
    initial={null}
    initialWhen={initialWhen}
    fixedEventSource={props.config.hosted}
    lockWhileSubmitting={props.config.hosted}
    hostComplete={!teamKey || (!askOnly && namesExactDeploymentBranch(branch))}
    initialEventSeed={eventSeed}
    whenKinds={['pluginEvent']}
    sessionId={null}
    showThen={false}
    accountLifetime={props.accountLifetime}
    workflowOptions={NO_WORKFLOWS}
    machineId={props.config.hosted ? null : props.config.project.machineId}
    directory={props.config.hosted ? null : props.config.project.directory}
    serverId={props.accountLifetime?.scope.serverId ?? props.config.environment.serverId}
    afterRows={when => <>{props.accountRow}{props.accountMissing ? null : <DeploymentPushTriggerFields branch={branch} onBranchChange={setBranch}
      approval={displayedApproval} inherited={approval === undefined} onApprovalChange={setApproval} askOnlyReason={askOnlyReason} teamKey={teamKey}
      environment={props.config.environment}
      confirmedWebhookEndpointId={!props.hostedSetup?.registration && fixedSource?.observationTransport.kind === 'durablePush'
        ? fixedSource.observationTransport.webhookEndpointId : undefined}
      source={when.kind === 'pluginEvent' ? when.value : undefined} />}</>}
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
