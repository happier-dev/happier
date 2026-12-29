import { projectAgentConnectedAccountPurposeDefaultsToSessionBindings } from '../../account/settings/connectedServicesSettings.js';
import { QualifiedConnectedAccountPurposeV1Schema, type QualifiedConnectedAccountPurposeV1 } from '../../connect/connectedAccountPurposeIdentity.js';
import { qualifiedPurposeKey } from '../../connect/connectedAccountPurposeBindings.js';
import { findConflictingConnectedAccountAlternative, withoutNamedConnectedAccountAlternatives } from '../../connect/connectedAccountPurposes.js';
import type { ConnectedServicesLaunchAuthIntentV1 } from '../../connect/connectedServicesLaunchAuthIntentV1.js';
import type { ConnectedServiceBindingsV2, TeamResourceConnectedServiceSelectionV2 } from '../../connect/connectedServiceBindings.js';
import { buildQualifiedPluginContributionKey } from '../../plugins/contributionIdentity.js';
import type { ManagedConnectedServiceDefaultV1 } from '../../teams/managedSessionDefaultsV1.js';
import type { ManagedDefaultDecision } from '../../teams/managedDefaults.js';
import { readTeamCredentialLaunchReadinessRefusal } from '../../teams/credentials/readTeamCredentialLaunchReadinessV1.js';
import { resolveTeamResourceConnectedServiceSelectionV1, type TeamCredentialErrorCodeV1,
  type TeamCredentialResourceCatalogEntryV1, type TeamCredentialResourceDiscoveryPageV1 } from '../../teams/credentials/resourceV1.js';
import type { SessionTeamCredentialBindingIntentV1 } from '../../teams/credentials/sessionBindingIntentV1.js';
import { readAgentSessionCloudLaunchV1 } from '../../runtime/agentSessionConfigurationV1.js';
import type { SessionSpawnNewSelectionV2 } from './sessionSpawnNewSelectionV2.js';
import type { SessionSetupBodyV1 } from './sessionSetupBodyV1.js';

export type SessionSetupConnectedAccountsV1 = NonNullable<SessionSetupBodyV1['connectedAccounts']> | null;
type Choices = SessionSetupConnectedAccountsV1 | undefined;
type Choice = NonNullable<Choices>[number]['choice'];
export type SessionStartConnectedAccountLayersV1 = Readonly<{ preset?: Choices; row?: Choices }>;

/** Native sign-in in the Preset settles every purpose before a Crew row can supply a fallback. */
export function readSessionStartConnectedAccountLayersV1(
  preset: Choices, row: Choices, overrides?: SessionStartConnectedServiceOverridesV1,
): SessionStartConnectedAccountLayersV1 | undefined {
  if (overrides?.connectedServices === null || overrides?.connectedServicesAuthIntent && overrides.connectedServicesAuthIntent.kind !== 'default') return undefined;
  if (preset === null) return { preset };
  return preset === undefined && row === undefined && !overrides?.useOwnAccountForPurpose ? undefined : { preset, row };
}
export type TeamRefusal = NonNullable<ReturnType<typeof readTeamCredentialLaunchReadinessRefusal>>
  | TeamCredentialErrorCodeV1 | 'resource_unavailable';
export type SessionStartConnectedServiceOverridesV1 = Pick<SessionSpawnNewSelectionV2, 'teamCredentialBindings' | 'configuration'>
  & Readonly<{ connectedServices?: ConnectedServiceBindingsV2 | null;
    useOwnAccountForPurpose?: QualifiedConnectedAccountPurposeV1;
    connectedServicesAuthIntent?: ConnectedServicesLaunchAuthIntentV1;
  }>;

/** Where a start runs its Agent, which decides the accounts it can use. */
export function readSessionStartSourceV1(start?: Pick<SessionSpawnNewSelectionV2, 'configuration'>): 'local' | 'cloud' {
  return readAgentSessionCloudLaunchV1(start?.configuration) ? 'cloud' : 'local';
}

const USE_OWN_ACCOUNT_RECOVERY = 'use_own_account_for_start';

export function readSessionStartOwnAccountRecoveryV1(details: unknown): QualifiedConnectedAccountPurposeV1 | undefined {
  if (typeof details !== 'object' || details === null || !('recovery' in details)
    || details.recovery !== USE_OWN_ACCOUNT_RECOVERY || !('purpose' in details)) return undefined;
  const parsed = QualifiedConnectedAccountPurposeV1Schema.safeParse(details.purpose);
  return parsed.success ? parsed.data : undefined;
}

type StartPurpose = ManagedConnectedServiceDefaultV1 & Readonly<{ exclusiveGroup?: string }>;
export type SessionStartConnectedServiceFactsV1 = Readonly<{
  purposes: readonly StartPurpose[];
  resources?: readonly TeamCredentialResourceCatalogEntryV1[];
  /** Discovery inferred Teams from these exact resource IDs, without explicit Team IDs. */
  resourceDiscovery?: Readonly<{
    resourceIds: readonly string[];
    failures: readonly TeamCredentialResourceDiscoveryPageV1['failures'][number][];
  }>;
}>;

function readSelectedResourceDiscoveryRefusal(
  discovery: SessionStartConnectedServiceFactsV1['resourceDiscovery'], resourceId: string | undefined,
  knownTeamResource: StartPurpose['teamResource'],
): TeamCredentialErrorCodeV1 | undefined {
  if (!discovery || !resourceId || !discovery.resourceIds.includes(resourceId)) return undefined;
  if (knownTeamResource?.selection.resourceId === resourceId) {
    return discovery.failures.find(({ teamId }) => teamId === knownTeamResource.teamId)?.error;
  }
  // With one resource and no requested Teams, the Home only qualifies that resource's Team.
  const [failure] = discovery.failures;
  return discovery.resourceIds.length === 1 && discovery.failures.length === 1 && failure?.teamId != null
    ? failure.error : undefined;
}

export function readSessionSetupConnectedResourceIdsV1(
  layers: SessionStartConnectedAccountLayersV1, purposes: readonly StartPurpose[],
  overrides?: SessionStartConnectedServiceOverridesV1,
): readonly string[] {
  const { purposes: eligible, choices: selected } = selectSetupAccounts(purposes, layers, overrides);
  const resources = new Set<string>();
  const ownKey = overrides?.useOwnAccountForPurpose && qualifiedPurposeKey(overrides.useOwnAccountForPurpose);
  for (const purpose of eligible) {
    const key = qualifiedPurposeKey(purpose.purpose);
    if (key === ownKey) continue;
    const choice = selected.get(key);
    const id = choice?.account === 'team' ? choice.resourceId
      : choice?.account === 'own' ? purpose.teamResource?.selection.resourceId : undefined;
    if (id) resources.add(id);
  }
  return [...resources];
}

/** The purposes a start still has to settle. A named account settles its alternatives too: this start's own first, then each setup in order. */
function openPurposes(purposes: readonly StartPurpose[], overrides?: SessionStartConnectedServiceOverridesV1, ...setups: readonly Choices[]) {
  if (overrides?.connectedServices === null) return [];
  const services = overrides?.connectedServices?.bindingsByServiceId;
  const teamSlots = new Set(overrides?.teamCredentialBindings?.flatMap(binding =>
    binding.slot.kind === 'connected_service_purpose' ? [qualifiedPurposeKey(binding.slot.purpose)] : []));
  const serviceKey = ({ service }: StartPurpose) => buildQualifiedPluginContributionKey(service);
  const authored = (entry: StartPurpose) => Boolean(services && Object.hasOwn(services, serviceKey(entry))) || teamSlots.has(qualifiedPurposeKey(entry.purpose));
  const ownKey = overrides?.useOwnAccountForPurpose && qualifiedPurposeKey(overrides.useOwnAccountForPurpose);
  let open = withoutNamedConnectedAccountAlternatives(purposes, entry => qualifiedPurposeKey(entry.purpose) === ownKey
    || authored(entry) && services?.[serviceKey(entry)]?.source !== 'native')
    .filter(entry => !authored(entry));
  for (const setup of setups) open = [...withoutNamedConnectedAccountAlternatives(open, namesAccount(setup))];
  return open;
}

/** `own` means the person's saved default, so it names no account by itself. */
function namesAccount(choices: Choices) {
  const named = new Set(choices?.flatMap(({ purpose, choice }) => choice.account === 'own' ? [] : [qualifiedPurposeKey(purpose)]));
  return (entry: StartPurpose) => named.has(qualifiedPurposeKey(entry.purpose));
}

export function usesRequesterSessionSetupConnectedAccountsV1(
  layers: SessionStartConnectedAccountLayersV1, purposes: readonly StartPurpose[],
  overrides?: SessionStartConnectedServiceOverridesV1,
): boolean {
  const { purposes: eligible, choices: selected } = selectSetupAccounts(purposes, layers, overrides);
  const ownKey = overrides?.useOwnAccountForPurpose && qualifiedPurposeKey(overrides.useOwnAccountForPurpose);
  return eligible.some(({ purpose }) => {
    const key = qualifiedPurposeKey(purpose);
    return key === ownKey || selected.get(key)?.account === 'own';
  });
}

function choicesByPurpose(choices: Choices, purposes: readonly StartPurpose[]): Map<string, Choice | null> {
  if (choices === undefined) return new Map();
  return new Map<string, Choice | null>(choices === null ? purposes.map(entry => [qualifiedPurposeKey(entry.purpose), null] as const)
    : choices.map(({ purpose, choice }) => [qualifiedPurposeKey(purpose), choice] as const));
}

function selectSetupAccounts(
  declared: readonly StartPurpose[], layers?: SessionStartConnectedAccountLayersV1,
  overrides?: SessionStartConnectedServiceOverridesV1,
) {
  const { preset, row } = layers ?? {};
  const purposes = openPurposes(declared, overrides, preset, row);
  const choices = new Map([...choicesByPurpose(row, purposes), ...choicesByPurpose(preset, purposes)]);
  return { purposes, choices, presetPurposes: choicesByPurpose(preset, purposes) };
}

function resolveResourceSelection(
  resource: TeamCredentialResourceCatalogEntryV1,
  service: StartPurpose['service'],
  candidates: readonly TeamResourceConnectedServiceSelectionV2[],
): TeamResourceConnectedServiceSelectionV2 | null {
  for (const candidate of candidates) {
    const offered = resolveTeamResourceConnectedServiceSelectionV1({
      resource, teamId: resource.teamId, selection: candidate, services: [service],
    });
    if (offered) return offered;
  }
  return null;
}

/** A setup keeps how the account is delivered; which shared member that reaches is each recipient's own. */
export function resolveSessionSetupTeamConnectedServiceSelectionV1(
  resource: TeamCredentialResourceCatalogEntryV1,
  service: StartPurpose['service'],
  choice: Extract<Choice, { account: 'team' }>,
): TeamResourceConnectedServiceSelectionV2 | null {
  if (resource.teamId === null) return null;
  return resolveResourceSelection(resource, service, resource.connectedServiceSelections
    .filter(({ deliveryMode }) => choice.deliveryMode === undefined || choice.deliveryMode === deliveryMode));
}

export function resolveSessionSetupConnectedServicesV1(input: Readonly<{
  layers?: SessionStartConnectedAccountLayersV1;
  facts?: SessionStartConnectedServiceFactsV1;
  overrides?: SessionStartConnectedServiceOverridesV1;
}>) {
  const resolved: ManagedConnectedServiceDefaultV1[] = [];
  const refusals = new Map<string, TeamRefusal>();
  const revisions = new Map<string, TeamCredentialResourceCatalogEntryV1>();
  const { facts } = input;
  const { purposes, choices, presetPurposes } = selectSetupAccounts(facts?.purposes ?? [], input.layers, input.overrides);
  const own = input.overrides?.useOwnAccountForPurpose;
  const ownKey = own && qualifiedPurposeKey(own);
  let personalChoice: ManagedConnectedServiceDefaultV1 | undefined;
  // Only one setup can still name two alternatives here, and nothing says which of them it means.
  const namedByPreset = namesAccount(input.layers?.preset);
  const namedByRow = namesAccount(input.layers?.row);
  const conflict = findConflictingConnectedAccountAlternative(purposes, entry => namedByPreset(entry) || namedByRow(entry));
  const authIntent = input.overrides?.connectedServicesAuthIntent;
  for (const { exclusiveGroup: _group, ...purpose } of purposes) {
    const key = qualifiedPurposeKey(purpose.purpose);
    const native = { ...purpose, target: null, teamResource: null };
    if (key === ownKey) {
      if (purpose.target && (!authIntent || authIntent.kind === 'default')) {
        personalChoice = { ...native, target: purpose.target };
        resolved.push(personalChoice);
      }
      continue;
    }
    const choice = choices.get(key);
    if (choice === undefined) continue;
    if (choice === null) {
      resolved.push(native);
      continue;
    }
    if (choice.account === 'personal') {
      const service = choice.target.kind === 'account' ? choice.target.account.service : choice.target.service;
      if (buildQualifiedPluginContributionKey(service) !== buildQualifiedPluginContributionKey(purpose.service)) {
        refusals.set(key, 'resource_unavailable');
        resolved.push(native);
      } else {
        resolved.push({ ...native, target: choice.target });
      }
      continue;
    }
    const resourceId = choice.account === 'team' ? choice.resourceId : purpose.teamResource?.selection.resourceId;
    if (choice.account === 'own' && !resourceId) {
      resolved.push(purpose);
      continue;
    }
    const resource = facts?.resources?.find(item => item.id === resourceId);
    const selection = resource && (choice.account === 'team'
      ? resolveSessionSetupTeamConnectedServiceSelectionV1(resource, purpose.service, choice)
      : resolveResourceSelection(resource, purpose.service,
        purpose.teamResource ? [purpose.teamResource.selection] : resource.connectedServiceSelections));
    const refusal = resource && (selection || resource.connectedServiceSelections.length === 0)
      ? readTeamCredentialLaunchReadinessRefusal(resource, selection?.deliveryMode)
      : !resource ? readSelectedResourceDiscoveryRefusal(facts?.resourceDiscovery, resourceId, purpose.teamResource) : undefined;
    if (resource?.teamId != null && selection && !refusal) {
      revisions.set(key, resource);
      resolved.push({ ...native, teamResource: { teamId: resource.teamId, selection } });
    } else {
      refusals.set(key, refusal ?? 'resource_unavailable');
      resolved.push(native);
    }
  }
  const sourceFor = (binding: ManagedConnectedServiceDefaultV1) => {
    const key = qualifiedPurposeKey(binding.purpose);
    return key === ownKey ? 'request' : presetPurposes.has(key) ? 'preset' : 'crew-row';
  };
  return { bindings: resolved, sourceFor, complete(decisions: readonly ManagedDefaultDecision<ManagedConnectedServiceDefaultV1>[],
    composerPurposes: ReadonlySet<string>) {
    if (conflict) return { ok: false as const,
      refusal: { code: 'connected_account_selection_conflict' as const, purpose: conflict.purpose } };
    if (own && !personalChoice) return { ok: false as const,
      refusal: { code: 'connected_services_default_unavailable' as const, purpose: own } };
    const intents: SessionTeamCredentialBindingIntentV1[] = [];
    const chosen: ManagedConnectedServiceDefaultV1[] = [];
    for (const { value, source } of decisions) {
      if (!value) continue;
      const key = qualifiedPurposeKey(value.purpose);
      if (own && key === ownKey) {
        if (source !== 'request' || composerPurposes.has(key)) return { ok: false as const,
          refusal: { code: 'permission_denied' as const, purpose: own } };
        chosen.push(value);
        continue;
      }
      if (!choices.has(key) || composerPurposes.has(key)) continue;
      const fromSetup = source === 'preset' || source === 'crew-row';
      if (fromSetup) {
        const refusal = refusals.get(key);
        if (refusal) return { ok: false as const, refusal: { code: refusal, purpose: value.purpose,
          ...(choices.get(key)?.account === 'team' ? { recovery: USE_OWN_ACCOUNT_RECOVERY } : {}),
        } };
        const resource = revisions.get(key);
        if (resource && value.teamResource) intents.push({
          v: 1, slot: { kind: 'connected_service_purpose', purpose: value.purpose },
          teamId: resource.teamId, resourceId: resource.id, expectedResourceRevision: resource.resourceRevision,
          deliveryMode: value.teamResource.selection.deliveryMode,
        });
      }
      // A locked Team choice is materialized by the existing policy credential owner.
      if (fromSetup || !value.teamResource) chosen.push(value);
    }
    const projected = projectAgentConnectedAccountPurposeDefaultsToSessionBindings(chosen);
    const native: ConnectedServiceBindingsV2['bindingsByServiceId'] = {};
    for (const value of chosen) {
      const key = buildQualifiedPluginContributionKey(value.service);
      if (!value.target && !value.teamResource && !projected?.bindingsByServiceId[key]) native[key] = { source: 'native' };
    }
    const bindings = chosen.length ? { v: 2 as const, bindingsByServiceId: { ...native, ...projected?.bindingsByServiceId,
      ...input.overrides?.connectedServices?.bindingsByServiceId } } : undefined;
    return { ok: true as const, bindings, intents, activeServiceIds: new Set([
      ...purposes.map(purpose => buildQualifiedPluginContributionKey(purpose.service)),
      ...Object.keys(input.overrides?.connectedServices?.bindingsByServiceId ?? {}),
    ]) };
  } };
}

export type SessionStartConnectedServiceRefusalV1 = Extract<
  ReturnType<ReturnType<typeof resolveSessionSetupConnectedServicesV1>['complete']>,
  { ok: false }
>['refusal'];
