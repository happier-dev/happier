import { createDeploymentVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { expect, it } from 'vitest';

import { runRailwayHostedDeployment } from './hostedDeployment.js';

it('writes an admitted Saved Secret through the hosted variables role', async () => {
  const name = 'API_TOKEN';
  const ref = 'happier:shared-secret:v1:token';
  const resourceRevision = 3;
  const fixtureValue = 'fixture-runtime-value';
  const coordinates = { projectId: 'native-project', environmentId: 'native-env', serviceId: 'native-service' };
  const response = (data: unknown) => ({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ data })) });
  let wroteValue = false;
  const http = createPluginHttpFixture({ async request(request) {
    const { query, variables } = JSON.parse(new TextDecoder().decode(request.body));
    if (query.includes('variableCollectionUpsert')) {
      wroteValue = variables.input.variables[name] === fixtureValue;
      return response({ variableCollectionUpsert: true });
    }
    return response({ environment: { id: coordinates.environmentId, projectId: coordinates.projectId, variables: {
      edges: wroteValue ? [{ node: { id: 'native-variable', name, serviceId: coordinates.serviceId, isSealed: true,
        updatedAt: '2026-11-20T10:00:00.000Z' } }] : [],
      pageInfo: { hasNextPage: false, endCursor: null },
    } } });
  } });
  const result = await runRailwayHostedDeployment('variables.sync', {
    v: 1, serverId: 'home', environmentId: 'environment', expectedRevision: 1,
    targetLinkId: 'link', expectedTargetLinkRevision: 1,
    credentialPrincipal: { kind: 'account', accountId: 'owner',
      purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: 'variables-sync' }, purpose: 'cloud-api' },
      target: { kind: 'hosted', hostedCredential: { resourceId: 'railway-credential', resourceRevision: 1 } } },
    providerIdentity: { providerAccountId: coordinates.projectId, providerResourceId: coordinates.serviceId,
      providerEnvironment: coordinates.environmentId },
    providerEnvironment: { kind: 'native', selection: coordinates },
    desiredRevision: 2, owned: [], remove: [], useOurs: [], keepTheirs: [],
    set: [createDeploymentVariableBindingV1({ phase: 'runtime', name, source: { kind: 'secret', ref, resourceRevision } })],
  }, { http, signal: new AbortController().signal, now: () => 42,
    secrets: { async readSavedSecret(requestedRef: string, options?: { resourceRevision?: number }) {
      expect(requestedRef).toBe(ref);
      expect(options?.resourceRevision).toBe(resourceRevision);
      return fixtureValue;
    } },
  });
  expect(result).toMatchObject({ failures: [], owned: [{ key: name, providerId: 'native-variable' }] });
  expect(wroteValue).toBe(true);
  expect(JSON.stringify(result).includes(fixtureValue)).toBe(false);
});
