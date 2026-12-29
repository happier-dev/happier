import { readdirSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { PluginActionContributionV2Schema, type PluginActionContributionV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { pluginActionDeclarationReadsAccountContentForInput } from '@happier-dev/protocol/plugins/actions/readOnly';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { DEPLOYMENT_ROOT_ACTION_ROLES_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { PluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { ACTIONS_THAT_LEAVE_THE_ACCOUNT_ALONE as left } from './bundledActions.accountChanges.testkit';

const bundled = readdirSync(new URL('../../../../../assets/bundled-plugin-manifests/', import.meta.url))
  .filter(name => name.endsWith('.json')).map(name => name.slice(0, -'.json'.length));
const actions = new Map<string, PluginActionContributionV2>();
const effects: string[] = [];
const deploymentRoles: Array<Readonly<{ plugin: string; actions: Readonly<Record<string, unknown>> }>> = [];

beforeAll(async () => {
  for (const plugin of bundled) {
    const source = new URL(`../../../../../../../packages/plugins/${plugin}/src/manifest.ts`, import.meta.url).href;
    const { PLUGIN_MANIFEST: manifest } = await import(source) as { PLUGIN_MANIFEST: PluginManifest };
    const keepsAccountData = JSON.stringify(manifest.hostAccess ?? {}).includes('"storage.account"');
    for (const target of manifest.contributes?.deploymentTargets ?? []) if (target.role === 'runtime') deploymentRoles.push({ plugin, actions: { ...target.actions } });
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

  it('answers as the core deployment Action does where that one only runs this step', () => {
    const compared: string[] = [];
    const different: string[] = [];
    for (const [root, roles] of DEPLOYMENT_ROOT_ACTION_ROLES_V1) {
      const [role, ...others] = [...roles].filter(id => id !== 'observe');
      if (!role || others.length > 0) continue;
      const core = getActionSpec(root as ActionId).changesAccount;
      for (const { plugin, actions: declared } of deploymentRoles) {
        const id = role.split('.').reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], declared);
        const step = typeof id === 'string' ? actions.get(`${plugin} ${id}`) : undefined;
        // A step that only reads leaves the change to the core Action.
        if (!step || step.dangerLevel === 'safe') continue;
        compared.push(role);
        if ((step.changesAccount ?? false) !== core) different.push(`${root}: ${plugin} ${id}`);
      }
    }
    expect(different).toEqual([]);
    expect(compared).toEqual(expect.arrayContaining(['rollback', 'variables.sync', 'domains.add', 'domains.remove']));
  });

  it.each(Object.entries({
    seo: 'sites/save sites/move sites/remove keywords/save keywords/remove',
    // Saves a document in the Account.
    'seo-dataforseo': 'ai/google-overviews ai/visibility',
    telemetry: 'capture/clear events/delete-actor capture/configure capture/exceptions/issues/transition capture/regressions/settle-incidents',
    design: 'settings/update preview/publish work/copy-to-account assets/remove-background',
    triage: 'marks/set-pinned-v1 marks/set-fix-pull-request-v1 tasks/set-origin-review-v1 tasks/set-origin-error-v1',
    channels: 'stream/notice-dismiss-v1 connection/poll-retry-v1 binding/session-projection-notice-dismiss-v1 ingress/retry-v1 delivery/resolve-v1',
    'database-workbench': 'queries/save queries/verify queries/deprecate queries/delete',
    'machine-services': 'health/remove',
    // Goes out in the Account's own name.
    jira: 'issues/create issues/comment', linear: 'linear/create linear/comment',
    social: 'post-publish post-reply post-schedule post-scheduled-publish social-auto-plug-schedule evergreen-queue scheduled-update scheduled-cancel scheduled-reconcile drafts/save drafts/delete proposals/save',
    'scm-github': 'github/releases/draft-publish github/issue/delete github/pull-request/head-branch-delete github/pull-request/pending-review-delete',
    // Deletes at a service the Account connected, or creates there on its bill.
    'deployment-neon': 'projects-provision branches-create projects-delete branches-delete', 'deployment-supabase': 'projects-provision branches-create projects-delete branches-delete',
    'deployment-railway': 'postgresql-provision mysql-provision database-delete',
    'deploy-railway': 'service-create project-create environment-create project-delete environment-delete teardown domains-add domains-remove variables-sync',
    'deploy-vercel': 'project-create teardown domains-add domains-remove variables-sync', 'deploy-cloudflare': 'pages-create workers-create pages-teardown workers-teardown records-create'
      + ' pages-domains-add workers-domains-add pages-domains-remove workers-domains-remove pages-variables-sync workers-variables-sync',
    'machine-docker-sandboxes': 'cloud-prepare-build cloud-acquire cloud-power cloud-destroy cloud-prepare-destroy', 'machine-cua': 'byoc-acquire byoc-power byoc-destroy',
    ...Object.fromEntries(['agent37', 'boat', 'daytona', 'digitalocean', 'e2b', 'fly', 'freestyle', 'hetzner', 'maritime', 'modal', 'railway', 'superserve', 'upstash-box', 'vercel']
      .map(machine => [`machine-${machine}`, ['prepare-build acquire destroy prepare-destroy', machine === 'modal' ? '' : 'power', machine === 'maritime' ? 'sandbox-acquire sandbox-power' : '',
        ['boat', 'daytona', 'e2b'].includes(machine) ? 'renew' : '', ['digitalocean', 'hetzner'].includes(machine) ? 'snapshot' : ''].filter(Boolean).join(' ')])),
  }))('%s says these need the Session owner', (plugin, ids) => {
    expect(ids.split(' ').filter(id => actions.get(`${plugin} ${id}`)?.changesAccount !== true)).toEqual([]);
  });

  it.each(Object.entries({
    // The owner's posts: drafts, waiting or published.
    social: 'drafts/list scheduled-list replies/inbox proposals/read write-weekly-learnings',
    // Setting up a connection, and looking up places and people through the owner's own bot or mailbox.
    channels: 'connection/prepare-v1 connection/retest-v1 connection/pairing-read-v1 binding/resolve-v1 binding/automation-targets-list-v1',
    'channel-discord': 'notifications/setup automation/setup-channel-message-source-v1 discord/prepare-bot discord/inspect-connection discord/choose-channel discord/resolve-user',
    'channel-slack': 'notifications/setup automation/setup-channel-message-source-v1 slack/prepare-bot slack/inspect-connection slack/choose-channel slack/resolve-user',
    'channel-telegram': 'notifications/setup telegram/prepare-bot telegram/inspect-connection telegram/choose-chat telegram/setup-chat-event-source',
    'channel-email': 'notifications/setup channel/setup-v1 channel/connection-test-v1 channel/endpoint-resolve-v1 channel/principal-resolve-v1',
    // Everything a connected service holds for the owner.
    codex: 'cloud-environments', cursor: 'cloud-environments',
    'deploy-cloudflare': 'target-options-read workers-domain-zones-read cloudflare-named/selections-read',
    'deploy-railway': 'target-options-read', 'deploy-vercel': 'target-options-read', 'dns-route53': 'zones-read',
    'deployment-neon': 'projects-list-read provision-options-read', 'deployment-supabase': 'projects-list provision-options',
    'deployment-railway': 'postgresql-list postgresql-options mysql-list mysql-options',
    'machine-boat': 'options', 'machine-fly': 'options',
    // What the owner pinned, saved and set up, and the entries of every source they connected.
    triage: 'marks/list-pinned-v1 views/read-v1 sources/read-configured-v1 entries/list-v1 entries/search-v1 tasks/list-v1',
    // The names of the workspaces, teams and projects behind those sources.
    linear: 'linear/list-instances linear/list-scope-units linear/list-creation-places',
    jira: 'triage/list-instances triage/list-projects jira/list-creation-places',
    sentry: 'sentry/list-instances sentry/list-projects', posthog: 'posthog/list-instances posthog/list-scope-units',
  }))('%s says these answer with what the Account keeps outside the Session', (plugin, ids) => {
    expect(ids.split(' ').filter(id => actions.get(`${plugin} ${id}`)?.readsAccountContent !== true)).toEqual([]);
  });

  it.each(['sites/list', 'keywords/list'])('seo %s answers another person about a named website, not with the whole list', id => {
    const action = actions.get(`seo ${id}`);
    expect(action && [{}, { siteId: 'site' }].map(input => pluginActionDeclarationReadsAccountContentForInput(action, input))).toEqual([true, false]);
  });
});
