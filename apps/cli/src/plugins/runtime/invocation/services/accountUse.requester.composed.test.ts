import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import axios from '@/api/client/credentialAxios';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createPluginStorageOwner } from '../../context/storage';
import { executeContributedAction } from '../actions/executeContributedAction';
import { createTargetActionHostBindingResolver } from '@/plugins/runtime/hostAccess/resolve';
import { createStablePluginEventsBroker } from './events';
import { createPluginInvocationServicesFactory } from './factory';
import { createPluginStorageBackedSettingsRecordStore, createStablePluginSettingsHost } from './settings';

/** What an Action does with each service, on the computer of the Account that owns the Session. */
type Use = (services: PluginInvocationContext['services']) => Promise<unknown>;
const uses: Record<string, Use> = {
  settings: services => services.settings.forScope({ kind: 'daemon' }).set('enabled', true),
  'growth move': services => services.growthPlacement!.move('site', 1, { kind: 'cloud' }),
  'growth erase': services => services.growthPlacement!.eraseSite('site'),
  'growth crawl': services => services.growthPlacement!.runSeoCrawl!('site', { baseUrl: 'https://site.example', maxPages: 1, displayName: 'Site' },
    { idempotencyKey: 'crawl' }),
  'growth speed': services => services.growthPlacement!.measureSpeed!('site', { vendor: 'crux', url: 'https://site.example', scope: 'origin', formFactor: 'ALL' }),
  'growth resubmission': services => services.growthPlacement!.retryIndexNow!('site', { automationId: 'automation', deploymentId: 'deploy' }),
};

const turnOf = (requester: 'guest' | 'owner' | 'after a guest', extra: Partial<ActionExecutorContext> = {}): ActionExecutorContext => {
  const cause: ActionRequestAttributionV1 = { requestRef: 'turn', persona: { serverId: 'home', sessionId: 'shared' }, origin: null,
    ...(requester === 'after a guest' ? { requester: null, fromAnotherPerson: true } : { requester: { serverId: 'home', accountId: requester } }) };
  return { surface: 'agent', authority: 'account_automation', defaultSessionId: 'shared',
    actionCaller: { kind: 'session', sessionId: 'shared', starterDepth: 0, turnDepth: 0 },
    runtimeAccountId: 'owner', serverId: 'home', serverIdentityId: 'home', actionRequestAttributionV1: cause, ...extra };
};

async function createDesk() {
  const reached: string[] = [];
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-use-'));
  onTestFinished(() => rm(happyHomeDir, { recursive: true, force: true }));
  const storage = createPluginStorageOwner({ pluginId: 'acme.desk', paths: resolvePluginStorePaths({ happyHomeDir }) });
  // The Home and the Account's own credential stores are the boundary.
  const post = vi.spyOn(axios, 'post').mockImplementation(async url => { reached.push(url);
    return { status: 200, data: url.endsWith('/speed') ? { status: 'up_to_date' } : url.endsWith('/indexnow/retry') ? { status: 'no_changes' }
      : { ok: true, revision: 2, placement: { kind: 'cloud' } } }; });
  const erase = vi.spyOn(axios, 'delete').mockImplementation(async () => { reached.push('growth erase'); return { status: 200, data: { ok: true } }; });
  onTestFinished(() => { post.mockRestore(); erase.mockRestore(); });
  const createServices = createPluginInvocationServicesFactory({ loggerSink: { write() {} },
    settings: createStablePluginSettingsHost({ broker: createStablePluginEventsBroker(),
      recordStore: createPluginStorageBackedSettingsRecordStore({ storageForPlugin: () => storage.daemon }),
      declarations: [{ pluginId: 'acme.desk', contribution: { id: 'preferences', version: 1, title: 'Preferences', target: { kind: 'plugin' },
        scope: 'daemon', fields: [{ id: 'enabled', title: 'Enabled', schema: { type: 'boolean' }, default: false }],
        presentation: { sections: [], subagentSections: [] } } }] }),
  });
  const run = async (approvalContext: ActionExecutorContext, use: Use) => {
    let used: unknown = 'not reached';
    const runtime = createExternalActionRuntime('global', 'acme.desk', undefined, undefined, undefined, undefined, {
      resolveHostBinding: createTargetActionHostBindingResolver(),
      createServices: (seed, binding) => createServices({ ...seed, growthPlacementAccount: {
        credentials: { token: 'owner', encryption: null }, serverHttpBaseUrl: 'https://home.example', isCurrent: async () => true } },
      binding),
    }, 'safe', undefined, { surfaces: ['agent', 'plugin'],
      run: async (_input, { services }) => {
        used = await use(services).then(() => 'answered', (error: unknown) => (error as { code?: string }).code ?? String(error));
        return null;
      } });
    const attempt = await executeContributedAction({ runtimeRegistry: runtime, actionId: 'acme.desk/inspect', input: {}, context: { surface: 'agent' }, approvalContext });
    if (!attempt.matched || !attempt.result.ok) throw new Error(JSON.stringify(attempt));
    return used;
  };
  return { reached, run };
}

describe('a plugin Action that declares no Account change', () => {
  it.each(Object.keys(uses))('allows %s only when the Account’s owner asked', async name => {
    const desk = await createDesk();
    for (const requester of ['guest', 'after a guest'] as const) expect(await desk.run(turnOf(requester), uses[name]!), requester).toBe('permission_denied');
    expect(desk.reached).toEqual([]);
    // The owner's crawl goes on to the Account's own sign-in, which this test Account doesn't have.
    expect(await desk.run(turnOf('owner'), uses[name]!)).toBe(name === 'growth crawl' ? 'seo_cloud_crawl_unavailable' : 'answered');
  });

  it('still reads its own settings for another person', async () => {
    const desk = await createDesk();
    expect(await desk.run(turnOf('guest'), services => services.settings.forScope({ kind: 'daemon' }).get('enabled'))).toBe('answered');
  });
});
