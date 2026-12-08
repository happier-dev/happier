import { expect, it } from 'vitest';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { PluginError } from '@happier-dev/plugin-sdk';
import { requestTriageNewSessionDraft } from './newSessionDraftCommand.js';

it('keeps a rejected New Session draft Code and Request ID and distinguishes cancellation', async () => {
  const version = () => ({ methods: ['selectActionInput'] });
  expect(await requestTriageNewSessionDraft({ version, selectActionInput: async () => { throw new PluginError({ code: 'selection_unavailable',
    diagnostics: [{ code: 'machine_offline', severity: 'error' }], details: { requestId: 'draft-17' } }); } }, { preference: {} }))
    .toEqual({ status: 'unavailable', failure: { codes: ['selection_unavailable', 'machine_offline'], requestId: 'draft-17' } });
  expect(await requestTriageNewSessionDraft({ version, selectActionInput: async () => { throw new PluginError({ code: 'cancelled' }); } }, { preference: {} }))
    .toEqual({ status: 'cancelled' });
});

it('opens the ordinary draft when the Account has no saved checkouts', async () => {
  const requests: Parameters<PluginUiHostApi['selectActionInput']>[0][] = [];
  const result = await requestTriageNewSessionDraft({
    version: () => ({ methods: ['selectActionInput'] }),
    selectActionInput: async request => {
      requests.push(request);
      if ('projectQuery' in request) throw new PluginError({ code: 'unavailable',
        diagnostics: [{ code: 'saved_projects_empty', severity: 'error' }] });
      return { kind: 'cancelled' };
    },
  }, { preference: {}, projectQuery: { kind: 'saved' } });
  expect(result).toEqual({ status: 'cancelled' });
  expect(requests).toEqual([
    { hostAction: { action: 'session.spawn_new', projection: 'sessionPlacement' }, projectQuery: { kind: 'saved' } },
    { hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' } },
  ]);
});
