import { describe, expect, it } from 'vitest';
import { definePlugin, DeploymentTargetPreparationBaseV1ProtocolSchema, type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import * as entry from './index.js';
import { accountExecution } from './data/actions.js';

const credentialRef = { service: { pluginId: 'happier.deploy.neon', localId: 'neon' }, accountId: 'connected' };
const preparation = DeploymentTargetPreparationBaseV1ProtocolSchema.parse({ v: 1, serverId: 'home', environmentId: 'environment', expectedRevision: 1,
  targetLinkId: 'data-link', expectedTargetLinkRevision: 1, credentialRef,
  credentialPrincipal: { kind: 'account', accountId: 'owner', purpose: { consumer: { pluginId: credentialRef.service.pluginId, localId: 'database' }, purpose: 'deploy-manage' }, target: { kind: 'account', account: credentialRef } },
  providerIdentity: { providerAccountId: 'org', providerResourceId: 'project', providerEnvironment: 'br-main' }, providerEnvironment: { kind: 'native', selection: { branchId: 'br-main' } } });
const target = { kind: 'managed_deployment' as const, environment: { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' },
  targetLinkId: 'data-link', contribution: { pluginId: credentialRef.service.pluginId, contributionId: 'database' },
  platformProjectId: 'project', branchId: 'br-main', database: 'orders#eu' };

// Neon v2 schema vector, recorded 2026-11-12.
// https://neon.com/api_spec/release/v2.json — no tenant captures or credentials.
const endpoint = { id: 'ep-main', project_id: 'project', branch_id: 'br-main', type: 'read_write',
  host: 'ep-main.eu-central-1.aws.neon.tech', disabled: false };

async function readEndpoint(endpoints: unknown[]) {
  const paths: string[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    paths.push(new URL(request.url).pathname);
    return { status: 200, body: new TextEncoder().encode(JSON.stringify({ endpoints })), headers: {} };
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  const runtime = kit.registration('deploymentTargets', 'database');
  const probe = definePlugin({ id: 'test.neon-endpoint', version: '0.0.0', actions: { probe: {
    title: 'Probe', execution: accountExecution, scopes: ['global'], surfaces: ['cli'], dangerLevel: 'safe', readOnly: true,
    async run(_input: JsonValue, context: PluginAccountActionContext) {
      if (!runtime?.readRoleEndpoint) throw new Error('Neon endpoint is missing');
      const { readSupersededConnectionString, ...selected } = await runtime.readRoleEndpoint({ preparation, target }, context);
      return { ...selected, pooled: await readSupersededConnectionString?.() ?? null };
    },
  } } });
  const runner = await createPluginTestkit({ manifest: probe.manifest, module: probe, services: { http } });
  try { return { endpoint: await runner.invokeAction('probe', {}), paths }; }
  finally { await runner.dispose(); await kit.dispose(); }
}

describe('Neon database address', () => {
  it('gives the linked branch its own direct address, and names the pooled one so a login saved with it is asked for again', async () => {
    const readReplica = { ...endpoint, id: 'ep-replica', type: 'read_only', host: 'ep-replica.eu-central-1.aws.neon.tech' };
    expect(await readEndpoint([readReplica, endpoint])).toEqual({
      endpoint: { connectionString: 'postgresql://ep-main.eu-central-1.aws.neon.tech/orders%23eu', trust: 'verified',
        pooled: 'postgresql://ep-main-pooler.eu-central-1.aws.neon.tech/orders%23eu' },
      paths: ['/api/v2/projects/project/branches/br-main/endpoints'],
    });
  });

  it.each([
    ['another branch', { ...endpoint, branch_id: 'br-other' }],
    ['a disabled compute', { ...endpoint, disabled: true }],
  ])('refuses %s instead of opening it', async (_case, offered) => {
    await expect(readEndpoint([offered])).rejects.toMatchObject({ code: 'database_connection_unavailable' });
  });
});
