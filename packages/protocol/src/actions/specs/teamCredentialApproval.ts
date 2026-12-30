import { formatGovernanceApprovalSummary, type ApprovalPresentationContext } from './definition.js';
import { TEAM_CREDENTIAL_ACTION_INPUT_SCHEMAS_V1, type TeamCredentialHomeActionIdV1 } from '../../teams/credentials/actionsV1.js';
import { TeamCredentialResourceDiscoveryPageV1Schema, TeamCredentialResourceEntitledPageV1Schema, type TeamCredentialResourceCatalogEntryV1, type TeamCredentialResourceAudienceInputV1 } from '../../teams/credentials/resourceV1.js';
import { TeamSummaryV1Schema, type TeamSummaryV1 } from '../../teams/projections.js';
import type { TeamRefInputV1 } from '../../teams/team.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../executor/types.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { normalizeConnectedServiceSelectionInput, resolveFanoutConnectedServicesSelections } from '../../connect/normalizeConnectedServiceSelectionInput.js';

export type TeamCredentialSourceRef = Readonly<{ resourceId: string; teamId?: string | null }>;
export type TeamCredentialSourceSelection = Readonly<{ serverId?: string; resources: readonly TeamCredentialSourceRef[] }>;

/** Public names captured by the recipient catalog owner, never credential or routing authority. */
export const TeamCredentialApprovalSourceSchema = lazyZodSchema(() => z.strictObject({
  teamId: z.nullable(z.string()), resourceId: z.string(), teamName: z.string(), accountName: z.string(),
}));
export type TeamCredentialApprovalSource = z.infer<typeof TeamCredentialApprovalSourceSchema>;

export function readTeamCredentialApprovalSources(preview: unknown): readonly TeamCredentialApprovalSource[] {
  const parsed = z.array(TeamCredentialApprovalSourceSchema).safeParse(readRecord(preview).teamCredentialSources);
  return parsed.success ? parsed.data : [];
}

/** The owning start spec calls this on its admitted Session/engine selections. */
export function selectTeamCredentialSourcesForApproval(input: unknown): TeamCredentialSourceSelection {
  const selection = readRecord(input);
  const refs = new Map<string, TeamCredentialSourceRef>();
  const add = (value: unknown) => {
    const ref = readRecord(value);
    if (typeof ref.resourceId === 'string') refs.set(ref.resourceId, { resourceId: ref.resourceId,
      ...(typeof ref.teamId === 'string' || ref.teamId === null ? { teamId: ref.teamId } : {}) });
  };
  add(selection.teamCredentialModel);
  if (Array.isArray(selection.teamCredentialBindings)) selection.teamCredentialBindings.forEach(add);
  const connected = (bindings: unknown) => {
    for (const binding of Object.values(readRecord(readRecord(bindings).bindingsByServiceId))) {
      if (readRecord(binding).source === 'team_resource' && !refs.has(String(readRecord(binding).resourceId))) add(binding);
    }
  };
  if (Array.isArray(selection.backendTargetKeys)) {
    const selected = resolveFanoutConnectedServicesSelections(selection, selection.backendTargetKeys);
    if (selected.ok) for (const target of selected.selections.values()) connected(target.bindings);
  } else {
    const selected = normalizeConnectedServiceSelectionInput(selection.connectedServices);
    if (selected.ok) connected(selected.bindings);
  }
  const serverId = readRecord(selection.executionTarget).serverId;
  return { ...(typeof serverId === 'string' ? { serverId } : {}), resources: [...refs.values()] };
}

export function appendTeamCredentialSourceSummary(summary: string, sources: readonly TeamCredentialApprovalSource[]): string {
  return sources.length ? `${summary}\n\n${sources.map(source => source.teamId === null ? `Uses a credential shared by ${source.teamName}.`
    : `Uses ${source.teamName}’s shared ${source.accountName}.`).join(' ')}` : summary;
}

/** Match only selected resources against public names captured on their exact Home. */
export function resolveCapturedTeamCredentialApprovalSources(params: Readonly<{
  selection: TeamCredentialSourceSelection | undefined;
  context: Pick<ActionExecutorContext, 'serverId' | 'teamCredentialPresentation'>;
}>): readonly TeamCredentialApprovalSource[] {
  const serverId = params.selection?.serverId ?? params.context.serverId;
  const presentation = params.context.teamCredentialPresentation;
  const known = presentation && presentation.serverId === serverId ? presentation.sources : [];
  return (params.selection?.resources ?? []).flatMap(ref => {
    const source = known.find(source => source.resourceId === ref.resourceId && (ref.teamId === undefined || source.teamId === ref.teamId));
    return source ? [source] : [];
  });
}

/** Read public source labels before admission. This never selects delivery or acquires material. */
export async function prepareTeamCredentialSources(params: Readonly<{ deps: Pick<ActionExecutorDeps, 'homeDomainAction' | 'privateLabelOpen'>;
  selection: TeamCredentialSourceSelection | undefined; context: ActionExecutorContext }>): Promise<readonly TeamCredentialApprovalSource[]> {
  const selection = params.selection;
  const refs = selection?.resources ?? [];
  if (!refs.length) return [];
  const serverId = selection?.serverId ?? params.context.serverId;
  const sources: TeamCredentialApprovalSource[] = [];
  const teams = new Map<string, TeamSummaryV1 | null>();
  const read = async (actionId: 'teams.get' | 'teams.credentials.entitled.list', input: unknown) => {
    params.context.signal?.throwIfAborted();
    return params.deps.homeDomainAction?.({ actionId, input,
      context: { ...params.context, ...(serverId ? { serverId } : {}) }, signal: params.context.signal });
  };
  const readTeam = async (teamId: string): Promise<TeamSummaryV1 | null> => {
    if (!teams.has(teamId)) {
      const team = TeamSummaryV1Schema.safeParse(await read('teams.get', { v: 1, teamId } satisfies TeamRefInputV1));
      teams.set(teamId, team.success && team.data.id === teamId ? team.data : null);
    }
    return teams.get(teamId) ?? null;
  };
  const selections = refs.map(ref => ({ ref, captured: resolveCapturedTeamCredentialApprovalSources({
    context: params.context, selection: { ...selection, resources: [ref] },
  })[0] }));
  const unqualifiedIds = [...new Set(selections.flatMap(({ ref, captured }) =>
    ref.teamId || captured ? [] : [ref.resourceId]))];
  const discovered = new Map<string, TeamCredentialResourceCatalogEntryV1>();
  if (params.deps.homeDomainAction && unqualifiedIds.length > 0) {
    try {
      let cursor: string | null = null;
      do {
        const page = TeamCredentialResourceDiscoveryPageV1Schema.safeParse(await read('teams.credentials.entitled.list', {
          teamIds: [], resourceIds: unqualifiedIds,
          ...(refs.some(ref => ref.teamId === null) ? { includeAccountShares: true } : {}), ...(cursor ? { cursor } : {}),
        }));
        if (!page.success) break;
        for (const resource of page.data.resources) {
          if (unqualifiedIds.includes(resource.id)) discovered.set(resource.id, resource);
        }
        cursor = page.data.nextCursor;
      } while (cursor && discovered.size < unqualifiedIds.length);
    } catch { params.context.signal?.throwIfAborted(); }
  }
  for (const { ref, captured } of selections) {
    if (captured) { sources.push(captured); continue; }
    if (!params.deps.homeDomainAction) continue;
    let selectedResource: TeamCredentialResourceCatalogEntryV1 | undefined;
    let selectedTeam: TeamSummaryV1 | null = null;
    try {
      if (ref.teamId) {
        const teamId = ref.teamId;
        selectedTeam = await readTeam(teamId);
        if (!selectedTeam?.name) continue;
        let cursor: string | null = null;
        do {
          const page = TeamCredentialResourceEntitledPageV1Schema.safeParse(await read('teams.credentials.entitled.list', {
            teamId, resourceId: ref.resourceId, ...(cursor ? { cursor } : {}),
          }));
          if (!page.success) break;
          selectedResource = page.data.resources.find(resource => resource.id === ref.resourceId && resource.teamId === teamId);
          cursor = page.data.nextCursor;
        } while (cursor && !selectedResource);
      } else {
        const resource = discovered.get(ref.resourceId);
        if (!resource || (ref.teamId !== undefined && ref.teamId !== resource.teamId)) continue;
        if (resource.teamId !== null) {
          selectedTeam = await readTeam(resource.teamId);
          // Unqualified references historically select from active member Teams.
          if (!selectedTeam?.name || selectedTeam.viewerRole === null || selectedTeam.archivedAt !== null) continue;
        }
        selectedResource = resource;
      }
    } catch {
      // Optional display context cannot add a credential authority or another admission failure.
      params.context.signal?.throwIfAborted();
    }
    // Scope retirement from the captured keyholder is not an optional HTTP display failure.
    if (selectedResource?.teamId === null && selectedResource.sourceOwnerDisplayName) {
      sources.push({ teamId: null, resourceId: selectedResource.id, teamName: selectedResource.sourceOwnerDisplayName, accountName: '' });
    } else if (selectedResource && selectedTeam) {
      const accountName = await params.deps.privateLabelOpen?.({
        binding: { entity: 'team_credential_resource', field: 'displayName', id: selectedResource.id },
        label: selectedResource.displayName, readPolicy: { kind: 'team-resource' },
        ...(params.context.signal ? { signal: params.context.signal } : {}),
      }, { ...params.context, ...(serverId ? { serverId } : {}) });
      if (accountName !== null && accountName !== undefined) sources.push({ teamId: selectedResource.teamId,
        resourceId: selectedResource.id, teamName: selectedTeam.name, accountName });
    }
  }
  return sources;
}

function hasNativeAudience(input: Partial<TeamCredentialResourceAudienceInputV1>): boolean {
  return input.allMembersAllowedRoutes?.includes('vendor-native') === true
    || input.groupGrants?.some(grant => grant.allowedRoutes.includes('vendor-native')) === true
    || input.memberGrants?.some(grant => grant.allowedRoutes.includes('vendor-native')) === true;
}

/** Native export consent reaches the same Action admission on every surface.
 * Reversible metadata and existing broker/direct editor review keep their policy. */
function readTeamCredentialMutationDisclosure(actionId: TeamCredentialHomeActionIdV1, input: unknown): 'native' | 'none' | 'invalid' {
  switch (actionId) {
    case 'teams.credentials.create': {
      const parsed = TEAM_CREDENTIAL_ACTION_INPUT_SCHEMAS_V1[actionId].safeParse(input);
      if (!parsed.success) return 'invalid';
      return parsed.data.deliveryPolicy.preferredAllowedModes.includes('vendor-native')
        || hasNativeAudience(parsed.data) ? 'native' : 'none';
    }
    case 'teams.credentials.update': {
      const parsed = TEAM_CREDENTIAL_ACTION_INPUT_SCHEMAS_V1[actionId].safeParse(input);
      if (!parsed.success) return 'invalid';
      return parsed.data.deliveryPolicy?.preferredAllowedModes.includes('vendor-native') === true
        || parsed.data.replacement?.custodian?.deliveryPolicy.preferredAllowedModes.includes('vendor-native') === true
        || (parsed.data.replacement !== undefined && hasNativeAudience(parsed.data.replacement)) ? 'native' : 'none';
    }
    case 'teams.credentials.audience.set': {
      const parsed = TEAM_CREDENTIAL_ACTION_INPUT_SCHEMAS_V1[actionId].safeParse(input);
      if (!parsed.success) return 'invalid';
      return hasNativeAudience(parsed.data) ? 'native' : 'none';
    }
    default: return 'invalid';
  }
}

export function teamCredentialMutationRequiresUiConfirmation(actionId: TeamCredentialHomeActionIdV1, input: unknown): boolean {
  return readTeamCredentialMutationDisclosure(actionId, input) !== 'none';
}

export function teamCredentialNativeDisclosureApprovalSummary(actionId: TeamCredentialHomeActionIdV1, input: unknown, context?: ApprovalPresentationContext): string | null {
  if (readTeamCredentialMutationDisclosure(actionId, input) !== 'native') return null;
  return formatGovernanceApprovalSummary(context, { kind: 'nativeCredentialDelivery' }, () => 'Native delivery may disclose the selected credential key to the vendor’s control plane, separate from the provisioning token. The source custodian and vendor remain trusted. Installed requests bypass Happier’s per-request authorization, body/model policy and request, token or cost limits. Vendor matchers narrow key substitution; they do not inspect model JSON or deny unmatched requests. Configure budgets and key restrictions at the Gateway/vendor; coverage is not verified here. Installed rules may continue while the controller is offline, when changes and removal cannot be guaranteed. Upstream key rotation or revocation is the independent hard stop; previously disclosed bytes cannot be recalled. Attribution is observational, not authenticated member identity or chargeback. Members sharing an OS user can read and reuse each other’s placeholders; these are not private between members.');
}
