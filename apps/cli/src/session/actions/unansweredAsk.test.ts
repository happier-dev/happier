import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { registerAccountHomeHttp } from './widgetApproval.testkit';

const actionId = 'machines.remove';
it.each([
  ['asks by default', {}, true],
  ['the person set to run without asking', { approvalWaivedSurfaces: { [actionId]: ['cli'] } }, false],
] as const)('starts nothing and leaves no request when nobody can answer an Action that %s', async (_name, actions, refused) => {
  await withConfiguredDaemonTestHome({ prefix: 'happier-unanswered-ask-' }, async () => {
    const home = 'http://unanswered-ask.test';
    const homeId = 'srv_unanswered-ask';
    const app = Fastify();
    const features = registerAccountHomeHttp(app, { accountId: 'me', serverId: homeId });
    const calls: string[] = [];
    app.addHook('onRequest', async request => { if (request.method !== 'GET') calls.push(`${request.method} ${request.url}`); });
    app.setNotFoundHandler(async (_request, reply) => reply.code(404).send({ error: 'not_found' }));
    const restore = installAxiosFastifyAdapter({ app, origin: home });
    try {
      const credentials = { token: `h.${Buffer.from(JSON.stringify({ sub: 'me', tokenEpoch: 1,
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.s`,
        encryption: null, credentialProvenance: 'stored_session' as const };
      const result = await runWithServerHttpBaseUrl(home, async () => createCliActionExecutorFromCredentials({
        credentials, serverId: configuration.activeServerId, serverIdentityId: homeId, serverApiUrl: home, readCredentials: async () => credentials, refuseUnansweredAsk: true,
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {}, ...actions } }) }),
      }).execute(actionId, { machineId: 'machine-1' }, { surface: 'cli', actionRequestId: 'c5a4921b-2e93-48a5-b597-0182968b9829' }));
      if (refused) {
        expect(result).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required',
          error: expect.stringContaining('--yes'), effectAttempted: false });
        expect(calls).toEqual([]);
      } else expect(result).not.toMatchObject({ errorCode: 'action_interactive_review_required' });
    } finally { restore(); await app.close(); }
  });
});
