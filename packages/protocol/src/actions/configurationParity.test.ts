import { describe, expect, it } from 'vitest';
import { ActionIdSchema, type ActionId } from './actionIds.js';
import { getActionSpec, listActionCliCommandDeclarations, listActionSpecs } from './actionSpecs.js';
import { createActionExecutor } from './actionExecutor.js';
import { listActionSpecsForCatalogSurface, serializeActionSpec } from './actionCatalog.js';
import { resolveActionSurfaceAvailability } from './actionSurfaceAvailability.js';

describe('client Action placement and CLI availability', () => {
  it('projects declared client CLI support without hiding Agent declarations', () => {
    const cliIds = new Set(listActionSpecsForCatalogSurface({ surface: 'cli' }).map((spec) => spec.id));
    const agentIds = new Set(listActionSpecsForCatalogSurface({ surface: 'agent' }).map((spec) => spec.id));
    const clientSpecs = listActionSpecs().filter((spec) => spec.executionPlacement === 'client');
    const commandIds = new Set(listActionCliCommandDeclarations().map(({ spec }) => spec.id));
    expect(clientSpecs.length).toBeGreaterThan(0);
    expect(clientSpecs.some(spec => spec.surfaces.cli && spec.cli !== undefined)).toBe(true);
    expect(clientSpecs.some(spec => !spec.surfaces.cli)).toBe(true);
    for (const spec of clientSpecs) {
      // Runtime Actions reach the CLI by id without a friendly command.
      const cliAvailable = spec.surfaces.cli;
      expect(serializeActionSpec(spec).surfaces.cli, spec.id).toBe(cliAvailable);
      expect(cliIds.has(spec.id), spec.id).toBe(cliAvailable);
      expect(commandIds.has(spec.id), spec.id).toBe(Boolean(spec.cli?.commands.length));
      expect(resolveActionSurfaceAvailability({ actionId: spec.id, surface: 'cli' }), spec.id).toMatchObject({
        available: cliAvailable, reason: cliAvailable ? 'available' : 'unsupported_surface',
      });
      if (spec.surfaces.agent) expect(agentIds.has(spec.id), spec.id).toBe(true);
    }
    expect(cliIds.has('machines.list')).toBe(true);
    expect(agentIds.has('settings.set')).toBe(true);
  });

  it('discovers Account settings on the CLI while retaining client placement for device-local inputs', async () => {
    const executor = createActionExecutor({});
    await expect(executor.execute('action.spec.get', { id: 'settings.set' }, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: true, result: { actionSpec: { surfaces: { cli: true } } } });
    await expect(executor.execute('settings.list', { pageId: 'delegation' }, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    await expect(executor.execute('settings.list', {}, { surface: 'agent' })).resolves.toMatchObject({
      ok: false, errorCode: 'unsupported_action',
    });
  });
});

describe('notification configuration and app update Action parity', () => {
  it('admits the UI operations through strict, discoverable client Action rows', async () => {
    for (const id of ['notifications.webhooks.list', 'notifications.webhooks.add', 'notifications.webhooks.update',
      'notifications.webhooks.remove', 'notifications.webhooks.signingSecret.set', 'notifications.webhooks.signingSecret.clear',
      'app.updates.get', 'app.updates.check', 'app.updates.update', 'app.updates.retry', 'app.updates.restart', 'app.updates.skip']) {
      expect(ActionIdSchema.safeParse(id).success, id).toBe(true);
      const spec = getActionSpec(id as ActionId);
      // The Account owns webhook configuration; update state belongs to this app.
      expect(spec.executionPlacement, id).toBe(id.startsWith('notifications.') ? 'account' : 'client');
      expect(spec.surfaces.agent, id).toBe(true);
      expect(spec.inputSchema.safeParse({ unrelated: true }).success, id).toBe(false);
    }
  });

  it('refuses an unavailable client owner rather than claiming a configured webhook or update', async () => {
    const executor = createActionExecutor({});
    for (const [id, input] of [['notifications.webhooks.add', { url: 'https://hooks.example.test/notify' }],
      ['app.updates.restart', {}]] as const) {
      await expect(executor.execute(id as ActionId, input, { surface: 'ui', authority: 'present_user',
        presentUserConfirmation: { actionId: id },
      })).resolves.toMatchObject({
        ok: false, errorCode: 'unsupported_action',
      });
    }
  });

  it('keeps webhook addresses and ids out of observers of the list', () => {
    const settings = { enabled: true, signingSecretConfigured: false, readyIncludeMessageText: false, requestIncludeMessageText: false,
      topics: { ready: true, permissionRequest: true, userActionRequest: true,
        connectedServiceAccountSwitch: true, connectedServiceQuotaBlocked: false, connectedServiceQuotaRecovered: true } };
    const project = getActionSpec('notifications.webhooks.list').projectObservationOutput;
    expect(project?.({ items: [{ channelId: 'webhook-https://hooks.example.test/notify', url: 'https://hooks.example.test/notify', ...settings }] }))
      .toEqual({ items: [settings] });
    expect(project?.({ items: [{ url: 'https://hooks.example.test/notify' }] })).toEqual({});
  });

  it('keeps signing material out of observers and durable approval custody', async () => {
    const spec = getActionSpec('notifications.webhooks.signingSecret.set' as ActionId);
    expect(spec.inputHints?.fields.find(field => field.path === 'secret')?.widget).toBe('secret');
    expect(spec.projectObservationInput?.({ channelId: 'hook', secret: 'test-only-secret' })).toEqual({ channelId: 'hook' });
    expect(spec.approvalInputCustody).toBe('live_only');
  });
});
