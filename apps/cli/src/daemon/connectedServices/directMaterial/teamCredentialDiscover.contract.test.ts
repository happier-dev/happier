import { expect, it } from 'vitest';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import {
  TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1,
  TeamCredentialResourceDiscoverInputV1Schema,
  TeamCredentialResourceDiscoveryPageV1Schema,
  type TeamCredentialResourceCatalogEntryV1,
} from '@happier-dev/protocol/teams/credentials/resourceV1';
import { NO_TEAM_CAPABILITIES_V1 } from '@happier-dev/protocol/teams/capabilities';

import {
  readSessionTeamCredentialResourceCatalog,
  readSpawnConnectedServicesTeamResources,
} from '@/session/services/sessionTeamCredentialCatalog';

const application = {
  agentTargetKey: 'agent:happier.agent.codex/codex',
  implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
  endpointTemplateId: 'cliproxyapi-openai-responses',
  protocol: 'openai-responses',
} as const;
const generic = { resources: [], failures: [], nextCursor: null };
const teamShare = {
  id: 'team-credential', teamId: 'team', sourceOwnerDisplayName: null, displayName: null,
  resourceRevision: 7, readiness: { kind: 'available' }, recoveryAction: null,
  mayBroker: false, mayReceiveDirect: true, directMaterialState: 'current', sessionUsePolicy: 'personal_allowed',
  providerModels: [], connectedServiceSelections: [],
  sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
} satisfies TeamCredentialResourceCatalogEntryV1;
const accountShare = {
  ...teamShare, id: 'account-credential', teamId: null, sourceOwnerDisplayName: 'Credential owner',
} satisfies TeamCredentialResourceCatalogEntryV1;
const memberTeam = {
  id: 'team', name: 'Team', description: null, logo: null, archivedAt: null, recovery: null,
  viewerRole: 'member', capabilities: NO_TEAM_CAPABILITIES_V1, counts: null,
  admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } },
  policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
    defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null },
} as const;
const secondMemberTeam = { ...memberTeam, id: 'team-b' } as const;

it('binds one strict selected-set discover request for two applications and reads legacy replies', () => {
  const applications = [application, { ...application, endpointTemplateId: 'alternate' }];
  const input = { teamIds: [], resourceIds: [accountShare.id], includeAccountShares: true, applications } as const;
  expect(bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', input)).toMatchObject({
    path: TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1,
    body: input,
  });
  expect(TeamCredentialResourceDiscoveryPageV1Schema.parse(generic)).toEqual(generic);
  expect(TeamCredentialResourceDiscoveryPageV1Schema.parse({ ...generic, applicationPages: [
    { resources: [], nextCursor: null }, { resources: [], nextCursor: null },
  ] }).applicationPages).toHaveLength(2);
});

it('resolves the selected Account share in one discover request without a Team census', async () => {
  const reads: unknown[] = [];
  await expect(readSessionTeamCredentialResourceCatalog({
    applications: [application], resourceIds: [accountShare.id],
    homeDomainAction: async request => {
      reads.push(request.input);
      const input = TeamCredentialResourceDiscoverInputV1Schema.parse(request.input);
      return { ...generic, resources: input.includeAccountShares ? [teamShare, accountShare] : [teamShare] };
    },
  })).resolves.toEqual([accountShare]);
  expect(reads).toEqual([{ teamIds: [], resourceIds: [accountShare.id], includeAccountShares: true, application }]);
});

it('keeps an unspecified single-Team scope on discovery so Account shares remain visible', async () => {
  const reads: string[] = [];
  await expect(readSessionTeamCredentialResourceCatalog({
    applications: [application],
    homeDomainAction: async request => {
      reads.push(request.actionId);
      if (request.actionId === 'teams.list') return { items: [memberTeam], nextCursor: null };
      const input = TeamCredentialResourceDiscoverInputV1Schema.parse(request.input);
      expect(input).toMatchObject({ teamIds: ['team'], includeAccountShares: true, application });
      return { resources: [teamShare, accountShare], failures: [], nextCursor: null };
    },
  })).resolves.toEqual([teamShare, accountShare]);
  expect(reads).toEqual(['teams.list', 'teams.credentials.entitled.list']);
});

it('does not request Account shares for named multi-Team spawn resources', async () => {
  let requests = 0;
  await expect(readSpawnConnectedServicesTeamResources({
    teamIds: ['team-a', 'team-b'], application,
    homeDomainAction: async request => {
      requests += 1;
      const input = TeamCredentialResourceDiscoverInputV1Schema.parse(request.input);
      expect(input).toMatchObject({ teamIds: ['team-a', 'team-b'], application });
      expect(input.includeAccountShares).toBeUndefined();
      return { resources: [], failures: [], nextCursor: null };
    },
  })).resolves.toEqual([]);
  expect(requests).toBe(1);
});

it('keeps zero-Team spawn discovery empty without contacting Home', async () => {
  let requests = 0;
  await expect(readSpawnConnectedServicesTeamResources({
    teamIds: [], homeDomainAction: async () => {
      requests += 1;
      return { resources: [], failures: [], nextCursor: null };
    },
  })).resolves.toEqual([]);
  expect(requests).toBe(0);
});

it.each([undefined, ['team-a', 'team-b'] as const])('keeps a singular resourceId exact for %s Team scope', async teamIds => {
  let discoveryInput: unknown;
  await expect(readSessionTeamCredentialResourceCatalog({
    ...(teamIds ? { teamIds } : {}), applications: [application], resourceId: teamShare.id,
    homeDomainAction: async request => {
      if (request.actionId === 'teams.list') return { items: [memberTeam, secondMemberTeam], nextCursor: null };
      discoveryInput = request.input;
      return { resources: [], failures: [], nextCursor: null };
    },
  })).resolves.toEqual([]);
  expect(TeamCredentialResourceDiscoverInputV1Schema.parse(discoveryInput)).toMatchObject({
    resourceIds: [teamShare.id],
  });
});

it('retries the same selected Team batch when an older Home rejects the Account opt-in', async () => {
  const reads: unknown[] = [];
  await expect(readSessionTeamCredentialResourceCatalog({
    applications: [application], resourceIds: [teamShare.id],
    homeDomainAction: async request => {
      reads.push(request.input);
      const input = TeamCredentialResourceDiscoverInputV1Schema.parse(request.input);
      return input.includeAccountShares ? { error: 'invalid_resource_input' } : { ...generic, resources: [teamShare] };
    },
  })).resolves.toEqual([teamShare]);
  expect(reads).toEqual([
    { teamIds: [], resourceIds: [teamShare.id], includeAccountShares: true, application },
    { teamIds: [], resourceIds: [teamShare.id], application },
  ]);
});

it('carries an invalid selected discovery shape without falling back to a Team census', async () => {
  const reads: unknown[] = [];
  await expect(readSessionTeamCredentialResourceCatalog({
    applications: [application], resourceIds: [teamShare.id],
    homeDomainAction: async request => {
      reads.push(request.input);
      if (request.actionId === 'teams.list') return { items: [], nextCursor: null };
      return { error: 'invalid_resource_input' };
    },
  })).rejects.toMatchObject({ failureCause: { actionCause: { errorCode: 'invalid_resource_input' } } });
  expect(reads).toEqual([
    { teamIds: [], resourceIds: [teamShare.id], includeAccountShares: true, application },
    { teamIds: [], resourceIds: [teamShare.id], application },
  ]);
});

it('carries the selected Team qualification refusal without widening the read', async () => {
  const reads: unknown[] = [];
  await expect(readSessionTeamCredentialResourceCatalog({
    applications: [application], resourceIds: [teamShare.id],
    homeDomainAction: async request => {
      reads.push(request.input);
      return { ...generic, failures: [{ teamId: 'team', error: 'team_authentication_required' }] };
    },
  })).rejects.toMatchObject({ failureCause: { actionCause: { errorCode: 'team_authentication_required' } } });
  expect(reads).toHaveLength(1);
});
