import fastify from 'fastify';
import { expect, it, onTestFinished } from 'vitest';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createCliActionHost } from './createCliActionExecutor';

// A signed deployment root may list the target and send its reviewed "Keep" child. Home admits no other managed read.
it('sends the reviewed Keep child of a signed deployment without another managed read', async () => {
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner', provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const paths: string[] = [];
  const app = fastify();
  app.post('/*', async (request, reply) => {
    paths.push(request.url);
    return reply.code(401).send({ code: 'permission_denied' });
  });
  const restore = installAxiosFastifyAdapter({ app, origin: 'http://home.test' });
  onTestFinished(async () => { restore(); await app.close(); });
  const credentials = { token, encryption: null };
  const home = { token, credentials, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'http://home.test' };
  const native: string[] = [];
  const host = createCliActionHost({ ...home, sessionId: '', mode: 'plain', ctx: null,
    accountServerActionDeps: createAccountServerActionDeps(home),
    managedMachineAction: async request => { native.push(request.actionId); return { ok: false, errorCode: 'reached_native', error: 'reached_native' }; },
  });
  const requesterHttpProjection = { accountId: 'owner', serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'http://home.test',
    isCurrent: async () => true, createRequestHeaders: async () => ({ 'x-signed': '1' }) };
  const result = await host.deps.managedMachineAction!({ actionId: 'machines.managed.retention.update', input: { homeId: 'home', managedId: 'guest',
    expectedIntentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }, context: {
    surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'owner', serverId: 'home',
    serverIdentityId: 'home', actionRequestId: 'deploy-child', bypassApprovals: true,
    externalActionTarget: { kind: 'machine', machineId: 'guest-machine' },
    externalActionExecutionAuthorization: { token: 'signed', binding: { actionId: 'deployments.environments.create', accountId: 'owner',
      serverIdentityId: 'home', machineId: 'guest-machine', target: { kind: 'machine', machineId: 'guest-machine' } }, requesterHttpProjection },
  } } as never).catch(error => ({ thrown: String(error), code: error?.code }));
  expect({ native, paths, result }, JSON.stringify(result)).toMatchObject({ native: ['machines.managed.retention.update'], paths: [] });
});
