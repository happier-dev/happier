// @vitest-environment jsdom
import { act } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
  MAX_TRIAGE_CONFIGURATION_TOKEN_UTF8_BYTES_V1,
  TRIAGE_SOURCES_ADMINISTER_ACTION_REF_V1,
  TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1,
  TriageSourceAdministrationActionInputV1Schema,
} from '@happier-dev/triage-protocol/v1';
import { CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1, emptySavedAccounts } from '../../../../../triage-sources/src/settings/connectedAccounts.test-support.js';
import { encodeGitlabConfiguration, GITLAB_CONFIGURATION_RECORD_V1 } from '../../triage/configuration.js';
import { afterEach, describe, expect, it } from 'vitest';

import {
  GITLAB_CONNECTED_ACCOUNT_ID,
  GITLAB_CONNECTED_ACCOUNT_PURPOSE,
  GITLAB_PLUGIN_ID,
  GITLAB_TRIAGE_ACTION_IDS,
  GITLAB_TRIAGE_CONTRIBUTION_LOCAL_ID,
  GITLAB_TRIAGE_SOURCE_DESCRIPTOR_V1,
} from '../../triage/contribution.js';

import { GITLAB_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../hostingIdentity.js';
import { renderSurface } from './renderSettingsSurface.js';

/**
 * What GitLab contributes to the shared PRs & Issues settings page.
 *
 * The page's behaviour — every lifecycle arm, every failure sentence, and the
 * fact that a configuration survives a remount — is owned and proved once in
 * `@happier-dev/triage-sources`. Repeating those cases here would be six
 * copies of one contract again. What is genuinely per-source is the identity this
 * artifact hands the factory, and that is what these cases mount and read: a page
 * wired to another plugin's Action would list scopes the user cannot configure
 * here, and one wired to a sibling Action would enumerate the wrong thing.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const recorded: { action: unknown; input: unknown }[] = [];
const mounted: PluginUiTestkit[] = [];
const openedPurposes: unknown[] = [];

async function executeAction(
  { action, input }: Readonly<{ action: unknown; input: unknown }>,
): Promise<JsonValue> {
  recorded.push({ action, input });
  if (action === CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1) return emptySavedAccounts;
  const ref = action as Readonly<{ pluginId?: string; localId?: string }>;
  if (ref.localId === GITLAB_TRIAGE_ACTION_IDS.listInstances) {
    return { kind: 'complete', candidates: [], failures: [] };
  }
  return { kind: 'read', status: 'complete', instances: [] };
}

async function mountSettings(handler = executeAction): Promise<PluginUiTestkit> {
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-198', mountNonce: 'fixture-mount-198' },
      authorPlugin: { id: GITLAB_PLUGIN_ID, version: '0.0.0' },
      surface: renderSurface,
      surfaceContext: createSurfaceContextFixture({ translations: {
        'plugins.triage.sourceSettings.hostingSignIn': 'Choose repository access',
      } }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        executeAction: async ({ action, input }) => await handler({ action, input }),
        openConnectedAccounts: async ({ request }) => { openedPurposes.push(request); },
      },
    });
  });
  mounted.push(fixture);
  return fixture;
}

afterEach(async () => {
  recorded.splice(0);
  openedPurposes.splice(0);
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

describe('the mounted GitLab PRs & Issues settings page', () => {
  it('saves and reopens All after selecting too many projects to save individually', async () => {
    const units = Array.from({ length: 70 }, (_, index) => ({
      id: String(index + 1), label: `Project ${index + 1} ${'long label '.repeat(12)}here`,
    }));
    const selected = (count: number) => ({
      v: 1 as const, selection: { kind: 'selected' as const, unitIds: units.slice(0, count).map(unit => unit.id) },
      units: units.slice(0, count),
    });
    const firstTooLarge = units.findIndex((_, index) => encodeGitlabConfiguration(selected(index + 1)) === null);
    expect(firstTooLarge).toBeGreaterThan(0);
    const oversizedAll = units.findIndex((_, index) => new TextEncoder().encode(JSON.stringify({
      ...GITLAB_CONFIGURATION_RECORD_V1, units: units.slice(0, index + 1),
    })).length > MAX_TRIAGE_CONFIGURATION_TOKEN_UTF8_BYTES_V1);
    expect(oversizedAll).toBeGreaterThanOrEqual(firstTooLarge);
    const initial = selected(firstTooLarge);
    let configuration = encodeGitlabConfiguration(initial)!;
    const sourceInstanceId = '11111111-1111-4111-8111-111111111111';
    const candidate = {
      v: 1, localInstanceKey: 'https://gitlab.com', keyStability: 'locatorDerived',
      configuration: { v: 1, token: JSON.stringify(GITLAB_CONFIGURATION_RECORD_V1) },
      locator: { v: 1, displayLabel: 'GitLab.com', webUrl: 'https://gitlab.com' },
      binding: { purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE, account: {
        service: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_CONNECTED_ACCOUNT_ID }, accountId: 'account-1',
      } },
    };
    const handler: typeof executeAction = async ({ action, input }) => {
      const ref = action as Readonly<{ localId?: string }>;
      if (ref.localId === GITLAB_TRIAGE_ACTION_IDS.listInstances) {
        return { kind: 'complete', candidates: [candidate], failures: [] };
      }
      if (ref.localId === GITLAB_TRIAGE_ACTION_IDS.listScopeUnits) {
        return { kind: 'page', status: 'complete', selection: initial.selection, units };
      }
      if (ref.localId === TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1.localId) {
        return { kind: 'read', status: 'complete', instances: [{
          v: 1, lifecycle: 'active', configured: {
            v: 1, instance: { source: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_CONTRIBUTION_LOCAL_ID }, sourceInstanceId },
            binding: candidate.binding, localInstanceKey: candidate.localInstanceKey, locator: candidate.locator, configuration,
          },
        }] };
      }
      if (ref.localId === TRIAGE_SOURCES_ADMINISTER_ACTION_REF_V1.localId) {
        const administration = TriageSourceAdministrationActionInputV1Schema.parse(input);
        if (administration.kind !== 'reconfigure') throw new Error(`Unexpected ${administration.kind}`);
        configuration = administration.draft.configuration;
        return { kind: 'active', sourceInstanceId };
      }
      return executeAction({ action, input });
    };
    async function openEditor() {
      const page = await mountSettings(handler);
      await act(async () => { await page.press(await page.getByRole('button', { name: 'Update GitLab.com from the provider' })); });
      return page;
    }
    const page = await openEditor();
    await expect(page.queryByRole('button', { name: 'Save selection', state: { disabled: true } })).resolves.toBeUndefined();
    for (const unit of units.slice(firstTooLarge, oversizedAll + 1)) {
      await act(async () => { await page.press(await page.getByRole('checkbox', { name: unit.label })); });
    }
    await expect(page.getByRole('button', { name: 'Save selection', state: { disabled: true } })).resolves.toBeDefined();
    await act(async () => { await page.press(await page.getByRole('radio', { name: 'All' })); });
    await expect(page.queryByRole('button', { name: 'Save selection', state: { disabled: true } })).resolves.toBeUndefined();
    await act(async () => { await page.press(await page.getByRole('button', { name: 'Save selection' })); });
    expect(configuration).toEqual({ v: 1, token: JSON.stringify(GITLAB_CONFIGURATION_RECORD_V1) });
    await act(async () => { await page.dispose(); });
    mounted.splice(mounted.indexOf(page), 1);
    const reopened = await openEditor();
    await expect(reopened.getByRole('radio', { name: 'All', state: { checked: true } })).resolves.toBeDefined();
  });

  it('asks its own plugin what it can reach, and the target for the rest', async () => {
    await mountSettings();

    expect(recorded.map((entry) => entry.action)).toEqual([
      { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_ACTION_IDS.listInstances },
      { ...TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1 },
      CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1,
    ]);
    // Opening the settings page reads state without configuring anything.
    expect(recorded.map((entry) => entry.input)).toEqual([{ v: 1 }, {
      v: 1, source: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_CONTRIBUTION_LOCAL_ID },
    }, { service: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_CONNECTED_ACCOUNT_ID } }]);
  });

  it('offers repository hosting setup independently of source discovery', async () => {
    const page = await mountSettings();
    const service = { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_CONNECTED_ACCOUNT_ID };
    await act(async () => {
      await page.press(await page.getByRole('button', { name: 'Manage connected accounts' }));
    });
    expect(openedPurposes).toEqual([{ service, purpose: {
      consumer: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_ACTION_IDS.listInstances },
      purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE,
    } }]);

    const access = await page.queryByRole('button', { name: 'Choose repository access' });
    expect(access).toBeDefined();
    if (!access) return;
    await act(async () => { await page.press(access); });
    expect(openedPurposes.at(-1)).toEqual({ service, purpose: {
      consumer: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_SCM_HOSTING_PROVIDER_LOCAL_ID },
      purpose: 'authentication',
    } });
  });

  it('names this source the way its own descriptor spells it', async () => {
    const page = await mountSettings();

    const heading = `${GITLAB_TRIAGE_SOURCE_DESCRIPTOR_V1.displayName} in PRs & Issues`;
    await expect(page.getByText(heading)).resolves.toEqual({ content: heading });
  });
});
