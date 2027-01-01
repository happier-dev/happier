import { createServer } from 'node:http';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { connect } from './index.public.js';
import { HappierActionError } from './errors.js';

const bearer = `hap_v1_123e4567-e89b-42d3-a456-426614174000_${'A'.repeat(43)}`;

async function withLoopbackHome(
  handler: (actionId: string, body: ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse>) => unknown,
  run: (baseUrl: string) => Promise<void>,
) {
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    response.setHeader('content-type', 'application/json');
    if (path === '/v1/account/encryption/currentness') {
      response.end(JSON.stringify({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
      return;
    }
    if (request.method === 'POST' && path.startsWith('/v1/actions/')) {
      const actionId = decodeURIComponent(path.slice('/v1/actions/'.length));
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      const execution = handler(actionId, body);
      response.end(JSON.stringify({ v: 1, actionId, requestId: body.requestId, execution }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: `unexpected:${request.method}:${path}` }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback address');
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe('Happier SDK Deployments & Readiness surface parity', () => {
  it('exposes every published deployment and readiness Action on client.actions', async () => {
    const specs = listActionSpecs().filter(
      spec => spec.id.startsWith('deployments.') || spec.id.startsWith('projects.readiness.'),
    );
    expect(specs.some(spec => spec.id.startsWith('deployments.'))).toBe(true);
    expect(specs.some(spec => spec.id.startsWith('projects.readiness.'))).toBe(true);
    const client = connect({ endpoint: 'http://127.0.0.1:1', token: bearer });
    try {
      for (const spec of specs) {
        const methodPath = (spec.bindings?.sdkMethod ?? spec.id).split('.');
        let cursor: unknown = client.actions;
        for (const segment of methodPath) {
          expect(cursor && typeof cursor === 'object' && segment in cursor, `Missing SDK path ${methodPath.join('.')} for ${spec.id}`).toBe(true);
          cursor = Reflect.get(cursor as object, segment);
        }
        expect(typeof cursor, `Expected callable SDK method for ${spec.id}`).toBe('function');
      }
    } finally {
      await client.close();
    }
  });

  it('executes core Deployment & Readiness Actions through real loopback HTTP and parses typed results', async () => {
    const received: Array<{ actionId: string; target?: unknown; input: unknown }> = [];
    await withLoopbackHome((actionId, body) => {
      received.push({ actionId, target: body.target, input: body.input });
      if (actionId === 'projects.readiness.read') {
        return { ok: true, result: { serverId: 'home-1', projectId: 'proj-1', status: 'ready', facts: [] } };
      }
      if (actionId === 'deployments.targets.check') {
        return {
          ok: true,
          result: {
            kind: 'ready',
            provider: {
              credentialPrincipal: {
                kind: 'account',
                accountId: 'acc-1',
                purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: 'railway' }, purpose: 'deploy' },
                target: { kind: 'hosted', hostedCredential: { resourceId: 'res-1', resourceRevision: 1 } },
              },
              providerIdentity: {
                providerAccountId: 'prov-acc-1',
                providerResourceId: 'prov-res-1',
                providerEnvironment: 'production',
              },
              providerEnvironment: { kind: 'native', selection: {} },
            },
          },
        };
      }
      if (actionId === 'deployments.observation.get') {
        return { ok: true, result: { ok: false, error: 'deployment_unavailable' } };
      }
      if (actionId === 'deployments.logs.read') {
        return { ok: true, result: { ok: false, error: 'deployment_unavailable' } };
      }
      return { ok: true, result: { kind: 'approval_request_created', artifactId: `review-${actionId}`, actionId } };
    }, async baseUrl => {
      const client = connect({ endpoint: baseUrl, token: bearer });
      try {
        const readiness = await client.actions.projects.readiness.read(
          { serverId: 'home-1', machineId: 'controller-1', projectId: 'proj-1', environments: [] },
          { target: { kind: 'machine', machineId: 'controller-1' } },
        );
        expect(readiness).toEqual({ serverId: 'home-1', projectId: 'proj-1', status: 'ready', facts: [] });

        const check = await client.actions.deployments.targets.check({
          serverId: 'home-1',
          projectSourceId: 'source-1',
          target: { pluginId: 'happier.deploy.own-server', localId: 'own-server' },
          credentialRef: { service: { pluginId: 'happier.deploy.own-server', localId: 'own-server' }, accountId: 'account-1' },
          fields: {},
        });
        expect(check).toMatchObject({ kind: 'ready', provider: { providerIdentity: { providerResourceId: 'prov-res-1' } } });

        const logs = await client.actions.deployments.logs.read(
          { serverId: 'home-1', environmentId: 'env-1', deploymentId: 'dep-1', targetLinkId: 'link-1', kind: 'runtime' },
          { target: { kind: 'machine', machineId: 'controller-1' } },
        );
        expect(logs).toEqual({ ok: false, error: 'deployment_unavailable' });

        const observation = await client.actions.deployments.observation.get(
          { serverId: 'home-1', environmentId: 'env-1', targetLinkId: 'link-1' },
          { target: { kind: 'machine', machineId: 'controller-1' } },
        );
        expect(observation).toEqual({ ok: false, error: 'deployment_unavailable' });

        expect(await client.actions.deployments.deploy(
          { serverId: 'home-1', environmentId: 'env-1', targetLinkId: 'link-1', requestKey: 'req-deploy-1' },
          { target: { kind: 'machine', machineId: 'controller-1' } },
        )).toEqual({
          kind: 'approval_request_created',
          artifactId: 'review-deployments.deploy',
          actionId: 'deployments.deploy',
        });

        expect(await client.actions.deployments.teardown(
          { serverId: 'home-1', environmentId: 'env-1', reason: 'manual', requestKey: 'req-teardown-1' },
          { target: { kind: 'machine', machineId: 'controller-1' } },
        )).toEqual({
          kind: 'approval_request_created',
          artifactId: 'review-deployments.teardown',
          actionId: 'deployments.teardown',
        });

        expect(await client.actions.deployments.environments.create({
          mode: 'preview',
          serverId: 'home-1',
          projectSourceId: 'source-1',
          name: 'staging',
          requestKey: 'req-create-1',
          protection: 'nonProduction',
          purpose: 'standard',
          deployerMode: 'managers',
          controllerMachineId: 'controller-1',
          definition: { from: 'image', image: 'nginx:alpine', port: 80 },
        })).toEqual({
          kind: 'approval_request_created',
          artifactId: 'review-deployments.environments.create',
          actionId: 'deployments.environments.create',
        });

        expect(received.map(entry => entry.actionId)).toEqual([
          'projects.readiness.read',
          'deployments.targets.check',
          'deployments.logs.read',
          'deployments.observation.get',
          'deployments.deploy',
          'deployments.teardown',
          'deployments.environments.create',
        ]);
      } finally {
        await client.close();
      }
    });
  });

  it.each([
    ['deployment_in_progress', { activeDeploymentId: 'dep-active-1' }],
    ['deployment_access_denied', { requesterAccountId: 'other-account', reason: 'cross_person_refused' }],
    ['stale_revision', { expectedRevision: 1, actualRevision: 3 }],
  ] as const)('passes typed refusal %s through unchanged without generic masking', async (errorCode, details) => {
    await withLoopbackHome(() => ({
      ok: false,
      errorCode,
      error: `Refused: ${errorCode}`,
      details,
    }), async baseUrl => {
      const client = connect({ endpoint: baseUrl, token: bearer });
      try {
        const caught = await client.actions.deployments.deploy(
          { serverId: 'home-1', environmentId: 'env-1', targetLinkId: 'link-1', requestKey: `req-${errorCode}` },
          { target: { kind: 'machine', machineId: 'controller-1' }, requestId: `rid-${errorCode}` },
        ).catch(error => error);
        expect(caught).toBeInstanceOf(HappierActionError);
        expect(caught).toMatchObject({
          code: errorCode,
          message: `Refused: ${errorCode}`,
          details,
          requestId: `rid-${errorCode}`,
        });
      } finally {
        await client.close();
      }
    });
  });
});
