import * as React from 'react';
import { selectDeploymentEnvironmentIngressV1, type DeploymentDomainReadItemV1, type DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import type { DeploymentIngressV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { SessionMachineField } from '@/components/sessions/new/placement/SessionPlacementChips';
import { Item } from '@/components/ui/lists/Item';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { DEFAULT_CLOUDFLARE_TUNNEL_CONNECTORS_PER_MACHINE } from '@happier-dev/protocol/deployments/cloudflareTunnelConnectorsV1';
import { useMachineListForServer } from '@/sync/store/hooks';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useOfflineMachineDaemonStateDemand } from '@/hooks/machine/useOfflineMachineDaemonStateDemand';
import { t } from '@/text';
import type { DeploymentEnvironmentEditing } from './DeploymentEnvironmentSettingsPanel';
import { useDeploymentChangePress } from './deploymentActionOutcome';
import { DeployOutcomeBanner } from './DeploymentEnvironmentDetail';
import { hasActiveFleetTunnelAccounts, readFleetTunnelAccounts, suggestFleetEdgeMachineId } from './fleetIngressSuggestion';

const id = 'project-deployments.environment.settings.servers-build.ingress';
const noop = () => {};
const CLOUDFLARE_PROFILE_KEYS = { profile: ['id', 'connectedAccountsV4'], profileScope: true } as const;
/** A short count: one is the default, a few more keep the address up through a stopped connector. */
const CONNECTOR_CHOICES = [1, 2, 3, 4] as const;
type FleetIngressDraft = Readonly<{ serverId: string; accountId?: string; value: DeploymentIngressV1 | undefined;
  onChange: (value: DeploymentIngressV1) => void }>;


/** Author topology intent once; Domain preparation admits the real zone, edge and private network. */
type FleetIngressProps = Readonly<{
  detail: DeploymentEnvironmentReadDetailV1;
  editing: DeploymentEnvironmentEditing | null;
  draft?: FleetIngressDraft;
  domains?: readonly DeploymentDomainReadItemV1[] | undefined;
  machineName: (machineId: string) => string;
}>;

export function DeploymentFleetIngress(props: FleetIngressProps) {
  if (props.draft) return <FleetIngressChoice {...props} ingress={props.draft.value} />;
  if (props.detail.runtimeTargetLink?.targetKind !== 'ownServer') return null;
  const ingress = selectDeploymentEnvironmentIngressV1(props.detail.environment, props.detail.content?.ingress);
  // One Machine behind a Tunnel (the common case) has no ingress to choose, only how many connectors it runs.
  if (props.detail.runtimeTargetLink.machines.length < 2) {
    return props.editing && ingress?.kind === 'cloudflareTunnel'
      ? <TunnelConnectorsSetting detail={props.detail} editing={props.editing} machineName={props.machineName} ingress={ingress} /> : null;
  }
  if (props.editing) return <FleetIngressChoice {...props} editing={props.editing} ingress={ingress} />;
  return <Item testID={id} title={t('projects.deployments.settingsSections.fleetIngressTitle')}
    subtitle={ingress?.kind === 'cloudflareTunnel' ? t('projects.deployments.settingsSections.fleetIngressTunnelBody')
      : ingress?.kind === 'edgeCaddy' ? t('projects.deployments.settingsSections.fleetIngressEdgeBody')
        : t('projects.deployments.settingsSections.fleetIngressUnobserved')}
    detail={ingress?.kind === 'cloudflareTunnel' ? t('projects.deployments.settingsSections.fleetIngressTunnel')
      : ingress ? `${t('projects.deployments.settingsSections.fleetIngressEdge')} · ${props.machineName(ingress.edgeMachineId)}` : undefined}
    mode="info" />;
}

function FleetIngressChoice(props: FleetIngressProps & Readonly<{ ingress: DeploymentIngressV1 | undefined }>) {
  const serverId = props.draft?.serverId ?? props.editing!.serverId;
  const accountId = props.draft?.accountId ?? null;
  useOfflineMachineDaemonStateDemand(serverId);
  const machines = useMachineListForServer(serverId);
  const tunnelAccounts = React.useMemo(() => readFleetTunnelAccounts(props.detail, props.domains), [props.detail, props.domains]);
  const canSuggestTunnel = useStorage((state) => {
    if (state.profileScope && state.profileScope.serverId !== serverId) return false;
    const expectedAccountId = accountId ?? state.profileScope?.accountId ?? null;
    if (expectedAccountId === null || state.profile.id !== expectedAccountId) return false;
    return hasActiveFleetTunnelAccounts(tunnelAccounts, state.profile.connectedAccountsV4 ?? []);
  }, CLOUDFLARE_PROFILE_KEYS);
  const change = useDeploymentChangePress(props.editing?.review ?? null, props.editing?.onChanged ?? noop);
  const { ingress } = props;
  // An edge runs on a Machine with an installation; the tunnel needs none, so it leads the Machine picker.
  const edgeMachines = React.useMemo(() => (machines ?? []).filter(machine => machine.installationId), [machines]);
  const suggestedMachineId = React.useMemo(() => suggestFleetEdgeMachineId(machines ?? [],
    props.detail.runtimeTargetLink?.members?.filter(member => member.state === 'active').map(member => member.machineId) ?? []),
    [machines, props.detail.runtimeTargetLink]);
  const suggested = suggestedMachineId && edgeMachines.some(machine => machine.id === suggestedMachineId) ? suggestedMachineId : null;
  const suggestedIngress: DeploymentIngressV1 | null = React.useMemo(
    () => (canSuggestTunnel ? { kind: 'cloudflareTunnel' }
      : suggested ? { kind: 'edgeCaddy', edgeMachineId: suggested } : null),
    [canSuggestTunnel, suggested],
  );
  const onDraftChange = useEventCallback((value: DeploymentIngressV1) => {
    props.draft?.onChange(value);
  });
  const hasDraft = Boolean(props.draft);
  const draftValue = props.draft?.value;
  React.useEffect(() => {
    if (hasDraft && !draftValue && suggestedIngress) onDraftChange(suggestedIngress);
  }, [hasDraft, draftValue, suggestedIngress, onDraftChange]);
  const choose = (value: DeploymentIngressV1) => {
    if (change.running) return;
    if (props.draft) { props.draft.onChange(value); return; }
    if (props.editing) void change.press(() => props.editing!.actions.updateEnvironment(props.detail.environment, { ingress: value }));
  };
  // The field holds what is saved; an unsaved suggestion is its placeholder, so choosing it saves it.
  const edgeMachineId = ingress?.kind === 'edgeCaddy' ? ingress.edgeMachineId : null;
  const { controllerMachineId } = props.detail.environment;
  return <>
    <SessionMachineField testID={id} serverId={serverId} machines={edgeMachines} machineId={edgeMachineId}
      {...(edgeMachineId ? { machineName: props.machineName(edgeMachineId) } : {})}
      title={t('projects.deployments.settingsSections.fleetIngressTitle')}
      subtitle={ingress?.kind === 'cloudflareTunnel' ? t('projects.deployments.settingsSections.fleetIngressTunnelBody')
        : ingress?.kind === 'edgeCaddy' ? t('projects.deployments.settingsSections.fleetIngressEdgeBody')
          : t(suggestedIngress ? 'projects.deployments.settingsSections.fleetIngressSuggestedBody'
            : 'projects.deployments.settingsSections.fleetIngressUnobserved')}
      placeholder={!ingress && suggestedIngress
        ? suggestedIngress.kind === 'cloudflareTunnel'
          ? t('projects.deployments.settingsSections.fleetIngressTunnel')
          : `${t('projects.deployments.settingsSections.fleetIngressEdge')} · ${props.machineName(suggestedIngress.edgeMachineId)}`
        : t('projects.deployments.settingsSections.fleetIngressChoose')}
      defaultChoice={{
        title: t('projects.deployments.settingsSections.fleetIngressTunnel'),
        selected: ingress?.kind === 'cloudflareTunnel',
        onChoose: () => { if (ingress?.kind !== 'cloudflareTunnel') choose({ kind: 'cloudflareTunnel' }); },
      }}
      awayMachinesChoosable disabled={change.running}
      onSelectMachine={machine => choose({ kind: 'edgeCaddy', edgeMachineId: machine.id })} />
    {ingress?.kind === 'cloudflareTunnel'
      ? <TunnelConnectorsChoice ingress={ingress} disabled={change.running} onChoose={choose} /> : null}
    {change.outcome ? <DeployOutcomeBanner controller={change.banner}
      machine={controllerMachineId === null ? null : props.machineName(controllerMachineId)} copy="setting" /> : null}
  </>;
}

/**
 * Connectors per Machine (owner 2026-11-20): only for a Tunnel ingress, a short count with its consequence in words,
 * saved as the ingress itself. One component wherever the Tunnel is the Environment's ingress.
 */
function TunnelConnectorsChoice(props: Readonly<{
  ingress: Extract<DeploymentIngressV1, { kind: 'cloudflareTunnel' }>;
  disabled: boolean;
  onChoose: (value: DeploymentIngressV1) => void;
}>) {
  const count = props.ingress.connectorsPerMachine ?? DEFAULT_CLOUDFLARE_TUNNEL_CONNECTORS_PER_MACHINE;
  const counts: readonly number[] = CONNECTOR_CHOICES.some(choice => choice === count) ? CONNECTOR_CHOICES : [...CONNECTOR_CHOICES, count];
  return <SegmentedChoiceItem<string> testIDPrefix={`${id}.connectors`}
    title={t('projects.deployments.settingsSections.fleetIngressConnectors')}
    subtitle={t('projects.deployments.settingsSections.fleetIngressConnectorsBody')} subtitleLines={0}
    value={String(count)} disabled={props.disabled}
    options={counts.map(choice => ({ id: String(choice), label: String(choice) }))}
    onChange={next => { if (Number(next) !== count) props.onChoose({ kind: 'cloudflareTunnel', connectorsPerMachine: Number(next) }); }} />;
}

/** A single-Machine Tunnel: the connectors choice alone, saved through the same Environment update. */
function TunnelConnectorsSetting(props: Readonly<{
  detail: DeploymentEnvironmentReadDetailV1;
  editing: DeploymentEnvironmentEditing;
  machineName: (machineId: string) => string;
  ingress: Extract<DeploymentIngressV1, { kind: 'cloudflareTunnel' }>;
}>) {
  const change = useDeploymentChangePress(props.editing.review, props.editing.onChanged);
  const { controllerMachineId } = props.detail.environment;
  return <>
    <TunnelConnectorsChoice ingress={props.ingress} disabled={change.running} onChoose={value => {
      if (!change.running) void change.press(() => props.editing.actions.updateEnvironment(props.detail.environment, { ingress: value }));
    }} />
    {change.outcome ? <DeployOutcomeBanner controller={change.banner}
      machine={controllerMachineId === null ? null : props.machineName(controllerMachineId)} copy="setting" /> : null}
  </>;
}
