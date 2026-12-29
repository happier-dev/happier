import { expect, it } from 'vitest';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import {
  TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1,
  TeamCredentialResourceDiscoveryPageV1Schema,
} from '@happier-dev/protocol/teams/credentials/resourceV1';

import { readSessionTeamCredentialResourceCatalog } from '@/session/services/sessionTeamCredentialCatalog';

const application = {
  agentTargetKey: 'agent:happier.agent.codex/codex',
  implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
  endpointTemplateId: 'cliproxyapi-openai-responses',
  protocol: 'openai-responses',
} as const;
const generic = { resources: [], failures: [], nextCursor: null };

it('binds one strict selected-set discover request for two applications and reads legacy replies', () => {
  const applications = [application, { ...application, endpointTemplateId: 'alternate' }];
  expect(bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', {
    teamIds: [], resourceIds: ['chosen'], applications,
  })).toMatchObject({
    path: TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1,
    body: { teamIds: [], resourceIds: ['chosen'], applications },
  });
  expect(TeamCredentialResourceDiscoveryPageV1Schema.parse(generic)).toEqual(generic);
  expect(TeamCredentialResourceDiscoveryPageV1Schema.parse({ ...generic, applicationPages: [
    { resources: [], nextCursor: null }, { resources: [], nextCursor: null },
  ] }).applicationPages).toHaveLength(2);
});

it('resolves a launch selection with one admitted discover request and no Team census', async () => {
  const reads: unknown[] = [];
  await readSessionTeamCredentialResourceCatalog({
    applications: [application], resourceIds: ['chosen'],
    homeDomainAction: async request => {
      reads.push(request.input);
      if (request.actionId === 'teams.list') return { items: [], nextCursor: null };
      return generic;
    },
  });
  expect(reads).toEqual([{ teamIds: [], resourceIds: ['chosen'], application }]);
});

it('carries an invalid selected discovery shape without falling back to a Team census', async () => {
  const reads: unknown[] = [];
  await expect(readSessionTeamCredentialResourceCatalog({
    applications: [application], resourceIds: ['chosen'],
    homeDomainAction: async request => {
      reads.push(request.input);
      if (request.actionId === 'teams.list') return { items: [], nextCursor: null };
      return { error: 'invalid_resource_input' };
    },
  })).rejects.toMatchObject({ failureCause: { actionCause: { errorCode: 'invalid_resource_input' } } });
  expect(reads).toEqual([{ teamIds: [], resourceIds: ['chosen'], application }]);
});

it('carries the selected Team qualification refusal without widening the read', async () => {
  const reads: unknown[] = [];
  await expect(readSessionTeamCredentialResourceCatalog({
    applications: [application], resourceIds: ['chosen'],
    homeDomainAction: async request => {
      reads.push(request.input);
      return { ...generic, failures: [{ teamId: 'team', error: 'team_authentication_required' }] };
    },
  })).rejects.toMatchObject({ failureCause: { actionCause: { errorCode: 'team_authentication_required' } } });
  expect(reads).toHaveLength(1);
});
