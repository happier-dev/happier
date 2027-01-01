import * as React from 'react';
import { isMachinePoolPresetMemberV1 } from '@happier-dev/protocol/machines/pools/v1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { resolveManagedConfigurationCost } from '@happier-dev/protocol/machines/managed/configurationPresentation';

import { OutcomeRow } from '@/components/sessions/new/placement/SessionIsolationOutcomeLine';
import { describeCloudComputerHours, describeCloudComputerRate, type CloudComputerFunding } from '@/components/settings/machines/managed/cloudComputerPresentation';
import { describeManagedPresetFacts } from '@/components/settings/machines/managed/managedConfigurationPresentation';
import type { WorkflowRunEndEffect } from '@/components/settings/machines/managed/managedRetentionPresentation';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { useCloudComputerOffer } from '@/components/settings/machines/managed/useCloudComputerOffer';
import { useMachinePreset, useMachinePresetConfiguration, useMachinePresets } from '@/components/settings/machines/managed/useMachinePresets';
import { useManagedProvisionerOptionsInput } from '@/components/settings/machines/managed/useManagedProvisionerOptionsInput';
import { useManagedProvisionerPresentation } from '@/components/settings/machines/managed/useManagedProvisionerPresentation';
import { useManagedProvisioners } from '@/components/settings/machines/managed/useManagedProvisioners';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { WorkflowPoolProject, WorkflowPresetPlacement } from '@/sync/domains/workflows/workflowProjectTarget';
import { useMachinePoolView } from '@/sync/engine/machines/useMachinePoolProjections';
import { hasOpenedManagedMachinePresetCreationV1, isOpenedManagedMachinePresetV1, type OpenedManagedMachinePresetCreationV1, type OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';

import { describeScheduledRunComputerLimit, describeWorkflowPoolNewComputers, describeWorkflowRunComputer } from './workflowRunComputer';

/** Reading a price asks for nothing: a preset that needs an approval to be read keeps its line without one. */
const NO_APPROVAL = () => {};

/**
 * Said before the press and where a trigger is saved: every Run placed on this preset makes its own computer, what that
 * costs and who pays. Nothing for a preset whose computers are chosen in the ordinary way. `scheduled` Runs alone have
 * their longest stay and most hours settled by the save. On a Pool it is about the new computers of its steps.
 */
export function WorkflowRunComputerLine(props: Readonly<{ testID: string; placement: WorkflowPresetPlacement | WorkflowPoolProject['sessionPlacement']; scheduled?: boolean }>): React.ReactElement | null {
  const { placement } = props;
  if (placement.kind === 'preset') return <PresetLine {...props} placement={placement} />;
  // A scheduled Run on a Pool only ever takes computers that are already there.
  return props.scheduled ? null : <PoolLine testID={props.testID} placement={placement} />;
}

/** On a Pool, what the steps may start besides it: how many new computers, who pays and at most how much. */
function PoolLine(props: Readonly<{ testID: string; placement: WorkflowPoolProject['sessionPlacement'] }>) {
  const serverId = resolveServerProfileScopeIdForIdentifier(props.placement.homeId);
  const view = useMachinePoolView(serverId, props.placement.poolId);
  const presetIds = view?.pool.members.filter(isMachinePoolPresetMemberV1).map(member => member.presetId) ?? [];
  const hasPresets = presetIds.length > 0;
  const serverIds = React.useMemo(() => hasPresets ? [serverId] : [], [hasPresets, serverId]);
  const presets = useMachinePresets(serverIds, NO_APPROVAL, { presetIds }).presetsByServerId[serverId];
  const { binding } = useServerCredentialAccountScopeBinding(serverId);
  const offer = useCloudComputerOffer(binding, { enabled: hasPresets });
  const text = binding && presets ? describeWorkflowPoolNewComputers({ view,
    presets: presets.filter(isOpenedManagedMachinePresetV1), accountId: binding.accountId, offer }) : null;
  return text === null ? null : <ComputerLine testID={props.testID} text={text} />;
}

function PresetLine(props: Readonly<{ testID: string; placement: WorkflowPresetPlacement; scheduled?: boolean }>): React.ReactElement | null {
  const serverId = resolveServerProfileScopeIdForIdentifier(props.placement.homeId);
  const { state: { value: preset } } = useMachinePreset(serverId, props.placement.presetId);
  const effect = preset?.workflowRunEndEffect;
  if (!preset || !effect) return null;
  if (preset.funding?.kind === 'home') return <HomePaidLine testID={props.testID} serverId={serverId} funding={preset.funding} effect={effect} scheduled={props.scheduled} />;
  return hasOpenedManagedMachinePresetCreationV1(preset)
    ? <ProviderPaidLine testID={props.testID} serverId={serverId} preset={preset} effect={effect} /> : null;
}

function ComputerLine(props: Readonly<{ testID: string; text: string }>) {
  return <OutcomeRow testID={props.testID} glyph="cloud" text={props.text} link={null} />;
}

function HomePaidLine(props: Readonly<{ testID: string; serverId: string; funding: CloudComputerFunding; effect: WorkflowRunEndEffect; scheduled?: boolean }>) {
  const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
  const offer = useCloudComputerOffer(binding);
  const rate = describeCloudComputerRate(props.funding.size);
  const limit = props.scheduled ? describeScheduledRunComputerLimit(offer.offer, props.funding) : null;
  return <><ComputerLine testID={props.testID} text={describeWorkflowRunComputer({ effect: props.effect, size: [cloudComputerSizeText(props.funding.size)],
    payer: { kind: 'home', facts: [...describeCloudComputerHours(props.funding, offer, false).flatMap(fact => fact.value ? [fact.value] : []),
      ...(rate ? [rate] : [])] } })} />
    {limit === null ? null : <OutcomeRow testID={`${props.testID}-limit`} glyph="clock" text={limit} link={null} />}</>;
}

function ProviderPaidLine(props: Readonly<{ testID: string; serverId: string; effect: WorkflowRunEndEffect;
  preset: OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1 }>) {
  const { preset, serverId } = props;
  const delegated = preset.teamAcquireDelegated === true;
  const controller = delegated ? undefined : preset.controller;
  const catalog = useManagedProvisioners(serverId, NO_APPROVAL, controller, { enabled: !delegated });
  const providerKey = buildQualifiedPluginContributionKey(preset.launch.provider);
  const provisioner = catalog.provisioners.find(row => buildQualifiedPluginContributionKey(row.contribution) === providerKey);
  const presentation = useManagedProvisionerPresentation({ serverId, controller, accountScope: catalog.binding?.scope, provisioner,
    provider: preset.launch.provider, schemaVersion: preset.launch.schemaVersion, purpose: 'receipt' });
  const optionsInput = useManagedProvisionerOptionsInput({ binding: catalog.binding, controller, provisioner: delegated ? undefined : provisioner });
  const configuration = useMachinePresetConfiguration({ binding: catalog.binding, resolution: catalog.resolution, client: catalog.client, homeId: catalog.homeId,
    preset, provisioner, optionsInput, onApprovalPending: NO_APPROVAL, catalogReading: catalog.reading, onOccurrenceStale: catalog.refresh });
  const facts = configuration.facts;
  const provider = presentation.title || null;
  const reading = !delegated && !configuration.unavailable && (catalog.loading || configuration.loading || !!provisioner && !facts);
  const cost = resolveManagedConfigurationCost({ prices: facts?.prices ?? preset.reviewedFacts?.prices,
    billing: facts?.billing ?? preset.reviewedFacts?.billing ?? presentation.billing, provider });
  return <ComputerLine testID={props.testID} text={describeWorkflowRunComputer({ effect: props.effect,
    size: describeManagedPresetFacts({ ...preset, providerTitle: provider ?? undefined, savedLaunchPresentation: presentation.savedLaunchPresentation,
      ...(facts ? { reviewedFacts: facts } : {}) }).size,
    payer: { kind: 'provider', provider, cost: cost.kind === 'unpriced' && reading ? null : cost } })} />;
}
