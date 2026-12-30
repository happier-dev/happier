import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { MachineComputerUseCard } from '@/components/machines/computer/MachineComputerUseSection';
import { useMachineRemoval } from '@/components/machines/details/useMachineRemoval';
import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { describeMachineIsolationTile } from '@/components/machines/security/isolation/machineIsolationSummary';
import { useMachineIsolationPresets } from '@/components/machines/security/isolation/useMachineIsolationSummary';
import {
  agentsRunAsChoices,
  useMachineAgentsRunAs,
} from '@/components/machines/security/useMachineAgentsRunAs';
import { useMachineAuthority } from '@/components/machines/security/useMachineAuthority';
import { describeMachineAlertsCard } from '@/components/machines/vitals/machineAlertsPresentation';
import { MachineBusyLimitsCard } from '@/components/machines/resources/MachineBusyLimitsCard';
import { MachineMonitoringCard } from '@/components/machines/vitals/MachineMonitoringCard';
import { MachineTerminalCard } from '@/components/machines/terminal/MachineTerminalCard';
import {
  MachineAcceptWorkCard,
  MachineFreshCopiesCard,
} from '@/components/projects/workers/MachineProjectWorkSection';
import { machinePageHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import {
  SettingCard,
  SettingCardState,
} from '@/components/ui/lists/SettingCard';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useMachineIsolationPolicy } from '@/hooks/machine/useMachineIsolationPolicy';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { isMachineGuardOn } from '@/sync/domains/machines/guard/useMachineGuardView';
import { useMachineResourcesPolicy } from '@/sync/domains/machines/resources/useMachineResourcesPolicy';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { formatOSPlatform } from '@/utils/sessions/sessionUtils';

import { useMachinePageState } from './machinePageContext';
import { useMachineAdministrationActions } from './MachinePageHeader';
import type { MachinePageTabBodyProps } from './machinePageTabQuery';
import { MACHINE_SUB_PAGE_TITLE_KEYS } from './machineSubPages';
import { useMachineThisMachineSummaries } from './MachineThisMachineSection';
import { describeMachineSharingSummary } from './machineThisMachineSummaries';
import { useMachinesDoor } from './machinesDoor';
import { MachineResourcesAskBlock } from '@/components/machines/resources/ask/MachineResourcesAskBlock';
import { useMachineShareController } from '@/components/sharing/machines/useMachineShareController';
import { cachedVersionState } from '@/updates/items/buildMachineUpdateItems';
import { readGuestCliFacts, resolveHomeOffer } from '@/updates/remoteCliUpdateItems';
import { useHomeGuestCliFacts } from '@/updates/useHomeGuestCliFacts';

/**
 * Settings (machine-surfaces-1204 b5): the machine's own settings as cards in four groups (Sessions here, Work here,
 * Keeping it healthy, Connection and upkeep). Each card is one setting from its owner: a value chosen in place is a
 * select, a value that opens its page is text and ›, a state is a dot and its word.
 */
export function MachineSettingsTab(props: MachinePageTabBodyProps) {
  const { target } = useMachinePageState();
  const machine = target.machine;
  if (!machine) return null;
  return (
    <>
      <MachineSettingsBody {...props} machine={machine} machineName={target.machineSentenceName} />
      {/* Ask an agent's one line stands before This machine, so Remove stays the tab's last action (R4-25). */}
      <MachineResourcesAskBlock serverId={props.serverId} machineId={props.machineId} machineName={target.machineSentenceName}
        presentation="compact" />
      <MachineThisMachineActions target={target} machine={machine} />
    </>
  );
}

/**
 * This machine (b5): the machine's own actions, Rename and Replace / Undo replacement from the header's owners, then
 * Remove last from the one removal owner (its approval is the confirmation).
 */
function MachineThisMachineActions(props: Readonly<{ target: ReturnType<typeof useMachinePageState>['target']; machine: Machine }>) {
  const { onRename } = useMachinePageState();
  const { binding } = useServerCredentialAccountScopeBinding(props.target.serverId);
  const { rename, replacement } = useMachineAdministrationActions(props.target, binding?.isCurrent() ? binding.scope : null, onRename);
  const removal = useMachineRemoval({ machine: props.machine, serverId: props.target.serverId });
  return (
    <ItemGroup title={t('machineDetailPage.thisMachineTitle')}>
      {rename ? <Item testID="machine-settings-rename" title={rename.title} showChevron onPress={() => { void rename.onSelect(); }} /> : null}
      {replacement.map((action) => (
        <Item key={action.id} testID={action.testID ?? `machine-settings-${action.id}`} title={action.title}
          {...(action.id === 'replace' ? { subtitle: t('machineDetailPage.settingsTab.replaceDescription') } : {})}
          destructive={action.destructive} disabled={action.disabled} loading={action.loading} showChevron={false}
          onPress={() => { void action.onSelect(); }} />
      ))}
      {removal.offered ? (
        <Item testID="machine-settings-remove" title={t('machineDetailPage.settingsTab.removeTitle')}
          subtitle={t('machineDetailPage.settingsTab.removeDescription')} accessibilityHint={removal.consequence}
          destructive disabled={removal.disabled} loading={removal.loading} showChevron={false} onPress={removal.remove} />
      ) : null}
    </ItemGroup>
  );
}

function MachineSettingsBody(
  props: MachinePageTabBodyProps & Readonly<{ machine: Machine }>,
) {
  const { machine, setParams, serverId, machineId } = props;
  const online = props.online === true;
  const router = useRouter();
  const door = useMachinesDoor();
  const canManage = canManageMachine(machine);
  const { binding } = useServerCredentialAccountScopeBinding(serverId);
  const sharing = useMachineShareController({ machineId, machineName: props.machineName,
    scope: binding?.isCurrent() ? binding.scope : null, online: props.online });
  const { summaries, open } = useMachineThisMachineSummaries({
    serverId,
    machine,
  });
  const authority = useMachineAuthority({
    machineId,
    serverId,
    enabled: true,
    freshness: online ? 'current' : 'stale',
    sharedMachine: machine.isShared === true,
  });
  const runAs = useMachineAgentsRunAs({
    serverId,
    machineId,
    machineName: props.machineName,
    canManage,
    authority,
    testID: 'machine-settings-separate-users',
    onOpenApproval: (artifactId) =>
      router.push(`/approvals/${encodeURIComponent(artifactId)}` as never),
  });
  const browserEnabled = useFeatureDecision('browser', { scopeKind: 'spawn', serverId })?.state === 'enabled';
  // Only a machine pool places work by these limits.
  const poolsEnabled = useFeatureDecision('machines.pools', { scopeKind: 'spawn', serverId })?.state === 'enabled';
  const runAsChoices = agentsRunAsChoices();
  const runAsLabel = runAsChoices.find(
    (choice) => choice.id === runAs.value,
  )?.label;
  const { policy: isolationPolicy } = useMachineIsolationPolicy({
    serverId,
    machine,
  });
  const presets = useMachineIsolationPresets(serverId, isolationPolicy);
  const isolation =
    isolationPolicy && presets.settled
      ? describeMachineIsolationTile({
          policy: isolationPolicy,
          nameOf: (id) => presets.byEntry.get(id)?.name ?? null,
        })
      : undefined;
  const resources = useMachineResourcesPolicy({ serverId, machineId });
  const guardPolicy = resources.policy?.guard ?? null;
  const alerts =
    resources.status === 'ready' ? (resources.policy?.alerts ?? null) : null;
  const alertsOn = alerts
    ? (['memory', 'disk', 'cpu'] as const).some((rule) => alerts[rule].enabled)
    : null;
  const cliUpdate = machine.metadata?.cliUpdate ?? null;
  // The CLI's cached check is already filtered to this Machine's channel, and says nothing about a release made since.
  // On a computer its Home made, that Home's own Happier decides instead, as in Updates.
  const home = useHomeGuestCliFacts(serverId);
  const homeOffer = resolveHomeOffer({
    platform: machine.metadata?.platform ?? null,
    happyCliVersion: machine.metadata?.happyCliVersion || null,
    guestCli: readGuestCliFacts(machine),
  }, home);
  const updateState = homeOffer?.state
    ?? cachedVersionState(cliUpdate?.currentVersion ?? null, cliUpdate?.latestVersion ?? null);
  const updateWaiting = updateState === 'available' ? homeOffer?.version ?? cliUpdate?.latestVersion : null;
  const openAlerts = () =>
    router.push(
      machinePageHref({
        door,
        target: { machineId, serverId },
        page: 'alerts',
      }) as never,
    );
  const s = 'machineDetailPage.settingsTab' as const;

  return (
    <>
      <ItemGroup
        title={t(`${s}.sessionsTitle`)}
        description={t(`${s}.sessionsDescription`, {
          machine: props.machineName,
        })}
        columns={2}
      >
        <MachineTerminalCard
          serverId={serverId}
          machineId={machineId}
          onOpenTerminalPage={() => open('terminal')}
        />
        <SettingCard
          testID="machine-settings-agents-run-as"
          controlIsField={Boolean(runAs.value && canManage)}
          icon="users"
          title={t(`${s}.agentsRunAsTitle`)}
          subtitle={t(`${s}.agentsRunAs`)}
          control={
            runAs.value && canManage ? (
              <PolicyValueSelect
                testID="machine-settings-agents-run-as-select"
                label={t(`${s}.agentsRunAsTitle`)}
                value={runAsLabel ?? ''}
                choices={runAsChoices.map((choice) => ({
                  id: choice.id,
                  title: choice.label,
                }))}
                selectedId={runAs.value}
                onSelect={(id) => {
                  const chosen = runAsChoices.find(
                    (choice) => choice.id === id,
                  );
                  if (chosen) runAs.onChoose(chosen.id);
                }}
                disabled={!online}
              />
            ) : undefined
          }
          value={runAs.value && canManage ? undefined : runAsLabel}
        />
        <SettingCard
          testID="machine-settings-isolation"
          icon="cube"
          title={t('machineDetailPage.isolation.whereTitle')}
          subtitle={t(`${s}.whereSessionsRun`)}
          value={isolation ?? undefined}
          onPress={() => setParams({ id: 'security', page: 'isolation' })}
        />
        <SettingCard
          testID="machine-settings-share"
          icon="users"
          title={t(`${s}.shareTitle`)}
          subtitle={t(`${s}.share`)}
          value={describeMachineSharingSummary(machine, sharing.grantCount)}
          onPress={() => setParams({ id: 'security', page: 'sharing' })}
        />
      </ItemGroup>

      <ItemGroup
        title={t(`${s}.workTitle`)}
        description={t(`${s}.workDescription`)}
        columns={2}
      >
        <MachineComputerUseCard
          serverId={serverId}
          machineId={machineId}
          machineName={props.machineName}
          online={online}
          onOpen={() => open('computer')}
        />
        {/* The Machine only ever connects its owner's browser, so nobody it is shared with is led there. */}
        {browserEnabled && machine.isShared !== true ? (
          <SettingCard
            testID="machine-settings-browser"
            icon="browsers"
            title={t(MACHINE_SUB_PAGE_TITLE_KEYS.browser)}
            subtitle={t(`${s}.browser`)}
            onPress={() => open('browser')}
          />
        ) : null}
        <MachineFreshCopiesCard
          serverId={serverId}
          machineId={machineId}
          machineName={props.machineName}
        />
        <MachineAcceptWorkCard
          serverId={serverId}
          machineId={machineId}
          machineName={props.machineName}
        />
        {poolsEnabled ? <MachineBusyLimitsCard serverId={serverId} machineId={machineId} /> : null}
        <MachineMonitoringCard serverId={serverId} machineId={machineId} />
      </ItemGroup>

      <ItemGroup
        title={t(`${s}.healthTitle`)}
        description={t(`${s}.healthDescription`, {
          machine: props.machineName,
        })}
        columns={2}
      >
        <SettingCard
          testID="machine-settings-guard-row"
          icon="shield"
          title={t('machineGuard.tab')}
          subtitle={t(`${s}.guard`)}
          control={
            guardPolicy === null ? undefined : (
              <SettingCardState
                tone={isMachineGuardOn(guardPolicy) ? 'on' : 'off'}
                label={
                  isMachineGuardOn(guardPolicy)
                    ? t('machineGuard.on')
                    : t('machineGuard.off')
                }
              />
            )
          }
          onPress={() => setParams({ id: 'guard' })}
        />
        <SettingCard
          testID="machine-settings-alerts"
          icon="bell"
          title={t('machineVitals.alerts.title')}
          subtitle={describeMachineAlertsCard({
            machineName: props.machineName,
            alerts,
            readOnlyReason: resources.readOnlyReason,
          })}
          control={
            alertsOn === null ? undefined : (
              <SettingCardState
                tone={alertsOn ? 'on' : 'off'}
                label={alertsOn ? t('machineGuard.on') : t('machineGuard.off')}
              />
            )
          }
          onPress={openAlerts}
        />
      </ItemGroup>

      <ItemGroup
        title={t(`${s}.upkeepTitle`)}
        description={t(`${s}.upkeepDescription`)}
        columns={2}
      >
        <SettingCard
          testID="machine-settings-connection"
          icon="arrows-left-right"
          title={t(MACHINE_SUB_PAGE_TITLE_KEYS.connection)}
          subtitle={t(`${s}.connection`)}
          value={summaries.connection}
          onPress={() => open('connection')}
        />
        <SettingCard
          testID="machine-settings-updates"
          icon="arrows-clockwise"
          title={t(`${s}.updatesTitle`)}
          subtitle={t(`${s}.updates`)}
          control={
            cliUpdate === null ? undefined : (
              <SettingCardState
                tone={updateWaiting ? 'attention' : updateState === 'upToDate' ? 'on' : 'off'}
                label={
                  updateWaiting
                    ? t(`${s}.updateAvailable`, { version: updateWaiting })
                    : updateState === 'upToDate'
                      ? t(`${s}.upToDate`)
                      : t(cliUpdate.latestVersion ? 'updates.summary.unchecked' : 'updates.summary.notCheckedYet')
                }
              />
            )
          }
        />
        <SettingCard
          testID="machine-settings-doctor"
          icon="first-aid-kit"
          title={t(MACHINE_SUB_PAGE_TITLE_KEYS.doctor)}
          subtitle={t(`${s}.doctor`)}
          value={summaries.doctor}
          onPress={() => open('doctor')}
        />
        <SettingCard
          testID="machine-settings-details"
          icon="info"
          title={t(MACHINE_SUB_PAGE_TITLE_KEYS.details)}
          subtitle={t(`${s}.details`)}
          value={formatOSPlatform(machine.metadata?.platform)}
          onPress={() => open('details')}
        />
      </ItemGroup>
    </>
  );
}
