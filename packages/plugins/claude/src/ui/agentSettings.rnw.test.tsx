// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PluginSettingsAdministrationSetActionInputV1Schema } from '@happier-dev/protocol/plugins/settingsAdministration';
import type { PluginAgentSettingsLaunchInputV1 } from '@happier-dev/protocol/plugins/ui';
import french from '../../assets/i18n/fr.json';
import { renderSurface } from './agentSettings.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: PluginUiTestkit[] = [];
afterEach(async () => { for (const fixture of mounted.splice(0)) await act(async () => fixture.dispose()); });

function input(): PluginAgentSettingsLaunchInputV1 {
  return {
    agentId: 'claude',
    account: { values: {}, revision: '7', ready: true, loading: false, writePending: false, error: false },
    machines: [],
  };
}

async function mount(launchInput = input(), options?: Readonly<{
  account?: PluginAgentSettingsLaunchInputV1['account'];
  translations?: Readonly<Record<string, string>>;
  approvalArtifactId?: string;
}>) {
  const writes: unknown[] = [];
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'claude-settings-fixture', mountNonce: 'claude-settings-mount' },
      authorPlugin: { id: 'happier.agent.claude', version: '0.0.0' },
      surface: renderSurface,
      surfaceContext: createSurfaceContextFixture(options?.translations ? { locale: 'fr', translations: options.translations } : {}),
      launchInput,
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      // The public host confirmation and Action transport are genuine external boundaries.
      handlers: {
        confirm: async () => { throw new Error('An Account minimum does not require shortening confirmation'); },
        executeAction: async ({ action, input: raw }) => {
          expect(action).toBe('plugins.settings.set');
          const request = PluginSettingsAdministrationSetActionInputV1Schema.parse(raw);
          writes.push(request);
          if (options?.approvalArtifactId) {
            return { kind: 'approval_request_created', artifactId: options.approvalArtifactId, actionId: action };
          }
          if (options?.account && request.expectedRevision !== options.account.revision) {
            throw new PluginError({ code: 'plugin_settings_revision_conflict', message: 'Revision conflict',
              details: { kind: 'settings_snapshot', scope: { kind: 'account' }, target: { kind: 'account' },
                revision: options.account.revision, values: options.account.values },
            });
          }
          return { ok: true, kind: 'plugins.settings.set', data: {
            scope: { kind: 'account' }, target: { kind: 'account' }, localId: request.localId,
            revision: '8', application: { kind: 'live' },
          } };
        },
      },
    });
  });
  mounted.push(fixture);
  return { fixture, writes };
}

async function pressButton(fixture: PluginUiTestkit, prefix: string) {
  const button = (await fixture.getAllByRole('button')).find(target => target.name?.startsWith(prefix));
  expect(button, `Expected visible button ${prefix}`).toBeDefined();
  await act(async () => fixture.press(button!));
}

async function chooseYear(fixture: PluginUiTestkit) {
  await pressButton(fixture, 'Minimum local history');
  const option = await fixture.getByRole('menuitemradio', { name: '1 year (365 days)' });
  await act(async () => fixture.press(option));
}

describe('Claude contributed Agent settings', () => {
  it('sets an Account minimum through the canonical Account Action with CAS', async () => {
    const harness = await mount();
    expect(harness.writes).toEqual([]);
    await chooseYear(harness.fixture);
    expect(harness.writes).toEqual([{
      pluginId: 'happier.agent.claude', scope: { kind: 'account' }, target: { kind: 'account' },
      localId: 'claudeSessionRetentionV1', value: { mode: 'days', days: 365 }, expectedRevision: '7',
    }]);
  });

  it('leaves the Account value intact while the host holds the write for approval', async () => {
    const { fixture, writes } = await mount(input(), { approvalArtifactId: 'approval-retention' });
    await chooseYear(fixture);

    expect(writes).toEqual([expect.objectContaining({ expectedRevision: '7', value: { mode: 'days', days: 365 } })]);
    const setting = (await fixture.getAllByRole('button')).find(target => target.name?.startsWith('Minimum local history'));
    expect(setting?.name).toContain('No Account minimum');
    expect(await fixture.queryByText('Could not save your Account minimum. Try again.')).toBeUndefined();
  });

  it('shows localized Account recovery when a newer retention value wins', async () => {
    const launchInput = input();
    const account = { ...launchInput.account, revision: '8',
      values: { claudeSessionRetentionV1: { mode: 'days', days: 36500 } } };
    const prefix = 'settingsAgents.plugins.claude.sessionRetention.';
    const { fixture, writes } = await mount(launchInput, { account, translations: french });
    await pressButton(fixture, french[`${prefix}policy`]);
    const custom = await fixture.getByRole('menuitemradio', { name: french[`${prefix}custom`] });
    await act(async () => fixture.press(custom));
    const daysLabel = french[`${prefix}customDays`];
    await fixture.getByRole('textbox', { label: daysLabel, value: '' });
    const field = document.querySelector(`input[aria-label="${daysLabel}"]`);
    if (!(field instanceof HTMLInputElement)) throw new Error('Retention days input missing');
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setValue) throw new Error('Browser input value setter missing');
    await act(async () => {
      setValue.call(field, '300');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await pressButton(fixture, french[`${prefix}confirmAction`]);
    await act(async () => fixture.updateLaunchInput({ ...launchInput, account }));

    expect(writes).toEqual([expect.objectContaining({ expectedRevision: '7', value: { mode: 'days', days: 300 } })]);
    const setting = (await fixture.getAllByRole('button')).find(target => target.name?.startsWith(french[`${prefix}policy`]));
    const conflict = await fixture.queryByText('La durée minimale de votre compte a changé. Vérifiez la valeur actuelle avant de réessayer.');
    expect({ conflictVisible: conflict !== undefined, setting: setting?.name }).toEqual({
      conflictVisible: true,
      setting: expect.stringContaining(french[`${prefix}century`]),
    });
  });

  it('keeps unanswered Machine status visible without asserting it is offline', async () => {
    const data = input();
    data.machines = [{ id: 'pending', displayName: 'Pending daemon', online: null,
      pid: null, startedAt: null, cliVersion: null, source: null, report: null }];
    const { fixture } = await mount(data);
    await pressButton(fixture, 'Machine status');
    expect(await fixture.getByText('Pending daemon')).toBeDefined();
    expect(await fixture.getByText('Waiting for machine')).toBeDefined();
  });

  it('distinguishes current application failure from retained failure in another daemon lifetime', async () => {
    const facts = { online: true, pid: 123, startedAt: 20, cliVersion: 'fixture',
      report: { status: 'error', reason: 'provider_settings_failed' } };
    const data = input();
    data.machines = [
      { ...facts, id: 'stale', displayName: 'Old daemon', source: { pid: 123, startedAt: 10, cliVersion: 'fixture' } },
      { ...facts, id: 'fresh', displayName: 'Current daemon', source: { pid: 123, startedAt: 20, cliVersion: 'fixture' } },
    ];
    const { fixture } = await mount(data);
    await pressButton(fixture, 'Machine status');
    expect(await fixture.getByText('Status unavailable')).toBeDefined();
    expect(await fixture.getByText('Could not apply')).toBeDefined();
    await pressButton(fixture, 'Current daemon');
    expect(await fixture.getByText('Could not update Claude settings. Check the machine and reconnect to retry.')).toBeDefined();
  });
});
