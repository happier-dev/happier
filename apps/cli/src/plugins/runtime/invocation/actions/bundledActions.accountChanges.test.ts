import { readdirSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { PluginActionContributionV2Schema, type PluginActionContributionV2 } from '@happier-dev/protocol/plugins/actions/v2';
import type { PluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { ACTIONS_THAT_LEAVE_THE_ACCOUNT_ALONE as left } from './bundledActions.accountChanges.testkit';

const bundled = readdirSync(new URL('../../../../../assets/bundled-plugin-manifests/', import.meta.url))
  .filter(name => name.endsWith('.json')).map(name => name.slice(0, -'.json'.length));
const actions = new Map<string, PluginActionContributionV2>();
const effects: string[] = [];

beforeAll(async () => {
  for (const plugin of bundled) {
    const source = new URL(`../../../../../../../packages/plugins/${plugin}/src/manifest.ts`, import.meta.url).href;
    const { PLUGIN_MANIFEST: manifest } = await import(source) as { PLUGIN_MANIFEST: PluginManifest };
    const keepsAccountData = JSON.stringify(manifest.hostAccess ?? {}).includes('"storage.account"');
    for (const declared of manifest.contributes?.actions ?? []) {
      const action = PluginActionContributionV2Schema.parse(declared);
      actions.set(`${plugin} ${action.id}`, action);
      // Only its own plugin or the host reaches a `plugin`-only Action, through an Action that has answered; an App's own
      // Action acts for the person at that App. A write marked `safe` counts where the plugin can store Account data.
      if (action.execution.target !== 'client' && action.surfaces.some(surface => surface !== 'plugin')
        && (action.dangerLevel !== 'safe' || keepsAccountData && action.readOnly !== true)) effects.push(`${plugin} ${action.id}`);
    }
  }
}, 300_000);

describe('what our own plugins answer for another person in the Session', () => {
  it('gives every Action with an effect an answer', () => {
    const leftAlone = new Set(Object.values(left).flatMap(group => Object.entries(group)
      .flatMap(([plugin, ids]) => ids.split(' ').map(id => `${plugin} ${id}`))));
    expect(effects.filter(id => actions.get(id)?.changesAccount === undefined && !leftAlone.has(id)),
      'set `changesAccount: true` beside `dangerLevel` when it writes the Account, publishes in its name, deletes at a connected service or creates there on its bill; otherwise add it to the testkit').toEqual([]);
    expect([...leftAlone].filter(id => !effects.includes(id) || actions.get(id)?.changesAccount !== undefined), 'no longer left alone').toEqual([]);
  });

  it.each(Object.entries({
    seo: 'sites/save sites/move sites/remove keywords/save keywords/remove',
    telemetry: 'capture/clear events/delete-actor capture/configure capture/exceptions/issues/transition capture/regressions/settle-incidents',
    design: 'settings/update preview/publish',
    triage: 'marks/set-pinned-v1 marks/set-fix-pull-request-v1 tasks/set-origin-review-v1 tasks/set-origin-error-v1',
    channels: 'stream/notice-dismiss-v1 connection/poll-retry-v1 binding/session-projection-notice-dismiss-v1 ingress/retry-v1 delivery/resolve-v1',
    'database-workbench': 'queries/save queries/verify queries/deprecate',
    'machine-services': 'health/remove',
    // Goes out in the Account's own name.
    jira: 'issues/create issues/comment', linear: 'linear/create linear/comment',
    social: 'post-publish post-reply post-schedule post-scheduled-publish social-auto-plug-schedule evergreen-queue scheduled-update scheduled-cancel scheduled-reconcile',
    'scm-github': 'github/releases/draft-publish github/issue/delete github/pull-request/head-branch-delete github/pull-request/pending-review-delete',
    // Deletes at a service the Account connected, or creates there on its bill.
    'deployment-neon': 'projects-provision branches-create projects-delete branches-delete', 'deployment-supabase': 'projects-provision branches-create projects-delete branches-delete',
    'deployment-railway': 'postgresql-provision mysql-provision database-delete',
    'deploy-railway': 'service-create project-create environment-create project-delete environment-delete teardown domains-remove',
    'deploy-vercel': 'project-create teardown domains-remove', 'deploy-cloudflare': 'pages-create workers-create pages-teardown workers-teardown pages-domains-remove workers-domains-remove',
    'machine-docker-sandboxes': 'cloud-prepare-build cloud-acquire cloud-destroy cloud-prepare-destroy', 'machine-cua': 'byoc-acquire byoc-destroy',
    ...Object.fromEntries(['agent37', 'boat', 'daytona', 'digitalocean', 'e2b', 'fly', 'freestyle', 'hetzner', 'maritime', 'modal', 'railway', 'superserve', 'upstash-box', 'vercel']
      .map(machine => [`machine-${machine}`, `${machine === 'maritime' ? 'sandbox-acquire ' : ''}prepare-build acquire destroy prepare-destroy`])),
  }))('%s says these need the Session owner', (plugin, ids) => {
    expect(ids.split(' ').filter(id => actions.get(`${plugin} ${id}`)?.changesAccount !== true)).toEqual([]);
  });
});
