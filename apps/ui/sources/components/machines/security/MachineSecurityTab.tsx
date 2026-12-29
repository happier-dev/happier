import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import * as React from 'react';
import { View } from 'react-native';
import { MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/reachability/actionIdsV1';
import { MACHINE_AGENT_ISOLATION_ACTION_IDS } from '@happier-dev/protocol/actions/specs/machine/agentIsolationActionIdsV1';

import { useMachinePageState } from '@/components/machines/page/machinePageContext';
import type { MachinePageTabBodyProps } from '@/components/machines/page/machinePageTabQuery';
import { MachineTabSubHead } from '@/components/machines/page/MachineTabSubHead';
import { describeMachineSetupRowSummary, describeMachineSharingSummary } from '@/components/machines/page/machineThisMachineSummaries';
import { MachineNetworkSection } from '@/components/machines/security/network/MachineNetworkSection';
import { useMachineNetwork } from '@/components/machines/security/network/useMachineNetwork';
import { useMachineNetworkProviderTitle } from '@/components/machines/security/network/useMachineNetworkProviderTitle';
import { deriveMachineNetworkLead, describeNetworkRowSummary, useMachineNetworkRowFacts } from '@/components/machines/security/network/useMachineNetworkLead';
import { MachineSecuritySection } from '@/components/machines/security/MachineSecuritySection';
import { MachineSecurityGradeSummary, machineSecurityGradeSays, machineSecurityGradeView, type MachineSecurityAdministratorCheckControl } from '@/components/machines/security/grade/MachineSecurityGradeSummary';
import { ActionOperationSudoQuestion } from '@/components/inbox/actionOperations/ActionOperationSudoQuestion';
import { readActionOperationTaskQuestion } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useMachineSecurityObservation } from '@/components/machines/security/useMachineSecurityObservation';
import { MachineRolesSection } from '@/components/machines/security/MachineRolesSection';
import { describeMachineIsolationAvailability, MachineIsolationOfflineLine } from '@/components/machines/security/isolation/MachineIsolationAvailability';
import { MachineIsolationPage } from '@/components/machines/security/isolation/MachineIsolationPage';
import { MachineIsolationSummaryRow } from '@/components/machines/security/isolation/MachineIsolationSummaryRow';
import { MachineHostedSandboxesSection } from '@/components/machines/sandboxes/MachineSandboxesTab';
import { useMachineIsolationSummary } from '@/components/machines/security/isolation/useMachineIsolationSummary';
import { useMachineIsolationPolicy } from '@/hooks/machine/useMachineIsolationPolicy';
import type { MachineIsolationWorkKind } from '@/components/machines/security/isolation/machineIsolationChoices';
import { MachineApprovalProfileSection } from '@/components/machines/security/MachineApprovalProfileSection';
import { readHappierFirewallFix } from '@/components/settings/machines/managed/managedProvisionerKind';
import { MachineAgentReachSection } from '@/components/machines/security/MachineAgentReachSection';
import { MachineAccessClassSection } from '@/components/machines/security/MachineAccessClassSection';
import { MachineMaintenanceSection } from '@/components/machines/security/MachineMaintenanceSection';
import { MachineSharingSection } from '@/components/sharing/machines/MachineSharingSection';
import { MachineWorkSummaryReader } from '@/components/sharing/machines/MachineWorkSummaryReader';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useActiveServerAccountScope, useMachineField } from '@/sync/store/hooks';
import { t } from '@/text';

type SecurityPage = 'network' | 'sharing' | 'isolation';

/**
 * The Machine's Security tab (MACH-COMPOSE D1): who can do what on it, what waits to update, then the pages it
 * pushes for how the Machine is reached (Network) and who it is shared with (Sharing). Each page keeps the section
 * that owns it; this tab only places them and leads back.
 */
export function MachineSecurityTab(props: MachinePageTabBodyProps) {
  const { target, managedEnrolled, refreshKey } = useMachinePageState();
  const machine = target.machine;
  const page: SecurityPage | undefined =
    props.params.id === 'security' ? props.params.page : undefined;
  const { setParams } = props;
  const openRunAs = React.useCallback(() => setParams({ id: 'settings' }), [setParams]);
  const open = React.useCallback(
    (next: SecurityPage) => setParams({ id: 'security', page: next }),
    [setParams],
  );
  const openSetup = React.useCallback(() => setParams({ id: 'setup' }), [setParams]);
  // Another door (the Sandboxes tab, a discovery offer) asks Isolation to open its add flow once.
  const addFor = props.params.id === 'security' && props.params.page === 'isolation' ? props.params.add : undefined;
  const clearAddIntent = React.useCallback(() => setParams({ id: 'security', page: 'isolation' }), [setParams]);
  // A pushed page whose read needs administrator access leads back to the tab with Administrator power in view, once.
  const revealAdmin = props.params.id === 'security' && page == null && props.params.reveal === 'admin';
  const openAdminAccess = React.useCallback(() => setParams({ id: 'security', reveal: 'admin' }), [setParams]);
  const clearRevealIntent = React.useCallback(() => setParams({ id: 'security' }), [setParams]);
  const back = React.useMemo(
    () => ({
      label: t('machineDetailPage.subPages.security'),
      onPress: () => setParams({ id: 'security' }),
      testID: 'machine-security-page-back',
    }),
    [setParams],
  );
  // One Security read for the tab (plan U1c): the grade summary and the Updates details share it.
  const canManage = machine != null && canManageMachine(machine);
  const security = useMachineSecurityObservation({ serverId: target.serverId, machineId: machine?.id ?? '',
    enabled: machine != null && page == null, reachable: props.online, installationId: machine?.installationId ?? null,
    canManage });
  if (!machine) return null;
  const machineName = target.machineSentenceName;
  const { administratorCheck: adminRun } = security;
  const adminQuestion = adminRun.operation ? readActionOperationTaskQuestion(adminRun.operation.snapshot) : null;
  const administratorCheck: MachineSecurityAdministratorCheckControl = {
    onCheck: () => { void adminRun.run(); },
    checking: adminRun.state.kind === 'checking',
    question: adminRun.operation && adminQuestion ? (
      <ActionOperationSudoQuestion key={adminQuestion.id} operation={adminRun.operation} presentation="rows"
        machineName={machineName} />
    ) : null,
    failure: adminRun.state.kind === 'failed' ? resolveActionExecutionErrorMessage(adminRun.state.failure,
      t('machineDetailPage.security.grade.checkAsAdministratorFailed')) : null,
  };
  const gradeView = security.status === 'unsupported'
    ? null
    : machineSecurityGradeView(security, { machineId: machine.id, canManage });
  const needsManage = !canManage;
  if (page === 'network') {
    return (
      <MachineSecurityNetworkPage
        serverId={target.serverId}
        machine={machine}
        machineName={machineName}
        online={props.online}
        refreshKey={refreshKey}
        needsManage={needsManage}
        back={back}
        onOpenAdminAccess={openAdminAccess}
        onOpenSetup={openSetup}
      />
    );
  }
  if (page === 'isolation') {
    return (
      <MachineSecurityIsolationPage
        serverId={target.serverId}
        machine={machine}
        machineName={machineName}
        online={props.online}
        refreshKey={refreshKey}
        back={back}
        {...(addFor ? { addFor } : {})}
        onAddHandled={clearAddIntent}
      />
    );
  }
  if (page === 'sharing') {
    return (
      <MachineSecuritySharingPage
        serverId={target.serverId}
        machine={machine}
        machineName={machineName}
        online={props.online}
        refreshKey={refreshKey}
        back={back}
      />
    );
  }
  return (
    <View testID="machine-security-tab">
      <MachineTabSubHead
        title={null}
        back={null}
        description={t('machineDetailPage.security.description', {
          machine: machineName,
        })}
      />
      <MachineSecuritySection
        serverId={target.serverId}
        machineId={machine.id}
        machineName={machineName}
        installationId={machine.installationId ?? null}
        online={props.online}
        refreshKey={refreshKey}
        metadataVersion={machine.metadataVersion}
        metadataReadable={machine.metadata != null}
        canManage={!needsManage}
        shared={machine.isShared === true}
        updates={security.updates}
        saidAbove={gradeView ? machineSecurityGradeSays(gradeView) : undefined}
        // Reveal once the grade above has landed, so the page does not grow above the revealed section afterwards.
        revealAdmin={revealAdmin && security.status !== 'reading'}
        onRevealHandled={clearRevealIntent}
        onOpenRunAs={openRunAs}
        onOpenSetup={openSetup}
        onOpenRepair={repair => {
          if (repair.actionId === MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1) open('network');
          else if (repair.actionId === MACHINE_AGENT_ISOLATION_ACTION_IDS[1]) open('isolation');
        }}
        renderGrade={gradeView ? (fix) => (
          <MachineSecurityGradeSummary view={gradeView} machineName={machineName} machineId={props.machineId} fix={fix} updates={security.updates.observation}
            administratorCheck={administratorCheck} firewallFix={readHappierFirewallFix(machine, managedEnrolled.machine)} />
        ) : undefined}
        reach={
          <>
            <MachineIsolationSummaryRow serverId={target.serverId} machine={machine} machineName={machineName}
              onOpen={() => open('isolation')} />
            <MachineHostedSandboxesSection serverId={target.serverId} machine={machine} />
            <MachineSecurityReach serverId={target.serverId} machine={machine} machineName={machineName}
              needsManage={needsManage} onOpen={open} />
          </>
        }
      />
      <MachineRolesSection serverId={target.serverId} machine={machine} machineName={machineName} online={props.online} />
      <MachineAccessClassSection accessClass={machine.accessClass} machineName={machineName} />
      <MachineAgentReachSection serverId={target.serverId} machineId={machine.id} machineName={machineName}
        shared={machine.isShared === true} canManage={!needsManage} onOpenIsolation={openAdminAccess} />
      <MachineMaintenanceSection serverId={target.serverId} machineId={machine.id} machineName={machineName}
        canManage={!needsManage} />
      <MachineApprovalProfileSection serverId={target.serverId} machineId={machine.id} machineName={machineName} />
      <MachineSecuritySetupRow serverId={target.serverId} machineId={machine.id} onOpen={openSetup} />
    </View>
  );
}

/**
 * Who can reach the Machine (P-M2, after administrator power): Network says what is open, from the facts its page
 * reads; Sharing says who shares it when the Machine record holds that.
 */
function MachineSecurityReach(props: Readonly<{
  serverId: string; machine: Machine; machineName: string; needsManage: boolean; onOpen: (page: SecurityPage) => void;
}>) {
  const row = useMachineNetworkRowFacts({ serverId: props.serverId, machineId: props.machine.id,
    machineName: props.machineName, enabled: true, needsManage: props.needsManage });
  return (
    <ItemGroup title={t('machineDetailPage.security.accessTitle')}
      description={t('machineDetailPage.security.accessDescription', { machine: props.machineName })}>
      <Item testID="machine-security-row-network" title={t('machineDetailPage.subPages.network')}
        subtitle={describeNetworkRowSummary(row)}
        icon={<Icon name="tree-structure" />} showChevron onPress={() => props.onOpen('network')} />
      <Item testID="machine-security-row-sharing" title={t('machineDetailPage.subPages.sharing')}
        subtitle={describeMachineSharingSummary(props.machine)}
        icon={<Icon name="users" />} showChevron onPress={() => props.onOpen('sharing')} />
    </ItemGroup>
  );
}

/** What the Machine is set up with, from its published observation; it opens the Setup tab (recipes left Security, D1). */
function MachineSecuritySetupRow(props: Readonly<{ serverId: string; machineId: string; onOpen: () => void }>) {
  const observation = useMachineField(props.machineId, 'daemonState', 'setup', { serverId: props.serverId });
  const summary = describeMachineSetupRowSummary(observation);
  return (
    <ItemGroup title={t('machineDetailPage.tabs.setup')}>
      <Item testID="machine-security-row-setup" title={summary.title} subtitle={summary.subtitle}
        icon={<Icon name="file-text" />} showChevron onPress={props.onOpen} />
    </ItemGroup>
  );
}

type PushedPageProps = Readonly<{
  serverId: string;
  machine: Machine;
  machineName: string;
  online: boolean | null;
  refreshKey: number;
  back: Readonly<{ label: string; onPress: () => void; testID: string }>;
}>;

/** Network leads with what its facts say (lab reachability: "shop-prod is open to the internet on 22, 80 and 443."). */
function MachineSecurityNetworkPage(
  props: PushedPageProps & Readonly<{ needsManage: boolean; onOpenAdminAccess: () => void; onOpenSetup: () => void }>,
) {
  // Share one Network observation tree between the page lead and MachineNetworkSection.
  const network = useMachineNetwork({
    serverId: props.serverId,
    machineId: props.machine.id,
    enabled: true,
    reachable: props.online,
    needsManage: props.needsManage,
  });
  const providerTitle = useMachineNetworkProviderTitle({
    serverId: props.serverId,
    machineId: props.machine.id,
    enabled: true,
    facts: network.facts,
  });
  const lead = React.useMemo(() => deriveMachineNetworkLead({
    facts: network.facts,
    providerTitle,
    machineName: props.machineName,
    needsManage: props.needsManage,
  }), [network.facts, props.machineName, props.needsManage, providerTitle]);
  return (
    <View testID="machine-security-network-page">
      <MachineTabSubHead
        testID="machine-sub-page-header-network"
        title={t('machineDetailPage.subPages.network')}
        back={props.back}
        description={
          lead
            ? null
            : t('machineDetailPage.network.description', {
                machine: props.machineName,
              })
        }
        lead={lead}
      />
      <MachineNetworkSection
        serverId={props.serverId}
        machineId={props.machine.id}
        machineName={props.machineName}
        online={props.online}
        refreshKey={props.refreshKey}
        needsManage={props.needsManage}
        network={network}
        providerTitle={providerTitle}
        onOpenSecurity={props.onOpenAdminAccess}
        onOpenSetup={props.onOpenSetup}
        ownerName={
          props.machine.isShared === true
            ? props.machine.access?.custodian.displayName?.trim() || null
            : null
        }
      />
    </View>
  );
}

/** Isolation (lab machine-sandboxes-1115 scene 1): the head leads with the policy said back, then where each kind of work runs. */
function MachineSecurityIsolationPage(props: PushedPageProps & Readonly<{
  addFor?: MachineIsolationWorkKind; onAddHandled: () => void;
}>) {
  const summary = useMachineIsolationSummary({ serverId: props.serverId, machine: props.machine, machineName: props.machineName });
  const [statement, ...detail] = summary ?? [];
  const { policy } = useMachineIsolationPolicy({ serverId: props.serverId, machine: props.machine });
  // Nothing set up yet: the lead goes on to say what a sandbox would change (lab scene 1 `unset`).
  const unset = policy !== null && Object.keys(policy.configuredSandboxes).length === 0;
  const availability = describeMachineIsolationAvailability(props.machine, props.online);
  const continuation = detail.length > 0 ? detail.join(' ') : unset ? t('machineDetailPage.isolation.leadInvite') : null;
  return (
    <View testID="machine-security-isolation-page">
      <MachineTabSubHead
        testID="machine-sub-page-header-isolation"
        title={t('machineDetailPage.isolation.title')}
        back={props.back}
        lead={statement ? { statement, detail: continuation } : null}
        // Offline: what it uses stays shown; one line says so, as of when it was last seen, with the one Retry (lab scene 1 `offline`).
        notice={availability.offline && availability.readOnlyReason ? <MachineIsolationOfflineLine testID="machine-isolation-offline"
          serverId={props.serverId} machine={props.machine} reason={availability.readOnlyReason} /> : null}
      />
      <MachineIsolationPage serverId={props.serverId} machine={props.machine} machineName={props.machineName} online={props.online}
        {...(props.addFor ? { addFor: props.addFor } : {})} onAddHandled={props.onAddHandled} />
    </View>
  );
}

/**
 * Sharing is its one section (lab m-share A): the head says what it does, the section repeats nothing. Someone the
 * Machine is shared with reads what they can do here, not what adding people does.
 */
function MachineSecuritySharingPage(props: PushedPageProps) {
  const scope = useActiveServerAccountScope();
  const { machine } = props;
  const inScope =
    scope !== null &&
    areServerProfileIdentifiersEquivalent(scope.serverId, props.serverId);
  return (
    <View testID="machine-security-sharing-page">
      <MachineTabSubHead
        testID="machine-sub-page-header-sharing"
        title={t('machineDetailPage.subPages.sharing')}
        back={props.back}
        description={t(
          machine.isShared
            ? 'machines.sharing.recipientDescription'
            : 'machines.sharing.description',
          { machine: props.machineName },
        )}
      />
      {inScope ? (
        <>
          <MachineSharingSection
            machineId={machine.id}
            machineName={props.machineName}
            scope={scope}
            shared={machine.isShared === true}
          />
          {/* Who else works here is read by the machine for its owner and managers only (D8). */}
          {canManageMachine(machine) ? (
            <MachineWorkSummaryReader
              machineId={machine.id}
              machineName={props.machineName}
              scope={scope}
              online={props.online}
              refreshKey={props.refreshKey}
            />
          ) : null}
        </>
      ) : null}
    </View>
  );
}
