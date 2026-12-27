import { createOutputBuilder, dim, errorFrame, fail, neutral, ok, sectionTitle } from '@happier-dev/cli-common/output';

import { printJsonEnvelope, wantsJson } from '@/cli/output/jsonEnvelope';
import { listDaemonPluginChanges, readDaemonPluginCatalog } from '@/plugins/daemon/controlClient';
import type { PluginPendingChangeEntry } from '@/plugins/daemon/changeContract';
import type { PluginCatalogEntry } from '@/plugins/projection/catalog/installed';
import type { PluginCatalogEntryIntrospectionSnapshot } from '@/plugins/projection/introspection/catalogSnapshot';
import { printPluginUsage as printUsage } from './plugins';

function readContributionIdentityDisplayValue(
  contribution: PluginCatalogEntryIntrospectionSnapshot['contributions']['contributions'][number]['contribution'],
): string {
  if (contribution.kind === 'localId') return contribution.localId;
  if (contribution.kind === 'locale') return contribution.locale;
  return contribution.domainId;
}

function formatInstalledContributionSummary(entry: PluginCatalogEntryIntrospectionSnapshot): string {
  const counts = new Map<string, number>();
  for (const contribution of entry.contributions.contributions) {
    const family = contribution.contribution.family;
    counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([family, count]) => `${count} ${family}`)
    .join(', ');
}

function formatOrganizationRule({ organizationPolicy }: PluginCatalogEntryIntrospectionSnapshot): string {
  return organizationPolicy ? ` (${organizationPolicy.rule} by ${organizationPolicy.organization})` : '';
}

async function printHumanList(
  entries: readonly PluginCatalogEntryIntrospectionSnapshot[],
  pendingChanges: readonly PluginPendingChangeEntry[],
): Promise<void> {
  const out = createOutputBuilder();
  if (entries.length === 0) {
    out.line(neutral('(no plugins installed)'));
  } else {
    const { readPluginDiagnosticDisplayMessage } = entries.some((entry) => entry.diagnostics.length > 0)
      ? await import('@/plugins/projection/introspection/project')
      : { readPluginDiagnosticDisplayMessage: null };
    for (const entry of entries) {
      const status = `${entry.enabled ? ok('enabled') : neutral('disabled')}${formatOrganizationRule(entry)}`;
      const source = dim(`(${entry.source.kind})`);
      out.line(`${entry.title} ${dim(entry.pluginId)} ${source} ${status}`);
      out.line(`  ${dim('Version:')} ${entry.version}`);
      out.line(`  ${dim('Manifest:')} ${entry.manifestPath}`);
      out.line(`  ${dim('Contributions:')} ${formatInstalledContributionSummary(entry)}`);
      if (entry.diagnostics.length > 0 && readPluginDiagnosticDisplayMessage) {
        out.line(`  ${fail('Diagnostics:')} ${entry.diagnostics.map(readPluginDiagnosticDisplayMessage).join('; ')}`);
      }
    }
  }
  if (pendingChanges.length > 0) {
    out.blank();
    out.line(sectionTitle('Pending changes'));
    for (const change of pendingChanges) {
      if (change.kind === 'applying') {
        out.line(`${change.pendingChangeId} ${neutral('applying')}`);
      } else if (change.reviewKind === 'projectTrust') {
        out.line(`${change.pendingChangeId} ${neutral('project trust')} ${dim(change.review.source.locator)}`);
      } else {
        out.line(`${change.pendingChangeId} ${neutral('install and trust')} ${change.review.displayName} ${dim(change.review.pluginId)}`);
      }
    }
  }
  console.log(out.render());
}

async function printHumanShow(entry: PluginCatalogEntryIntrospectionSnapshot): Promise<void> {
  const out = createOutputBuilder();
  out.line(sectionTitle(entry.title));
  out.line(`${dim('Plugin ID:')} ${entry.pluginId}`);
  out.line(`${dim('Version:')} ${entry.version}`);
  out.line(`${dim('Source:')} ${entry.source.kind} ${entry.source.locator}`);
  out.line(`${dim('Install mode:')} ${entry.install.mode}`);
  out.line(`${dim('Enabled:')} ${entry.enabled ? 'yes' : 'no'}${formatOrganizationRule(entry)}`);
  out.line(`${dim('Desired generation:')} ${entry.desiredGeneration ?? 'none'}`);
  out.line(`${dim('Applied generation:')} ${entry.appliedGeneration ?? 'none'}`);
  out.line(`${dim('Manifest:')} ${entry.manifestPath}`);
  out.line(`${dim('Contributions:')} ${formatInstalledContributionSummary(entry)}`);
  const families = new Map<string, string[]>();
  for (const contribution of entry.contributions.contributions) {
    const ids = families.get(contribution.contribution.family) ?? [];
    ids.push(readContributionIdentityDisplayValue(contribution.contribution));
    families.set(contribution.contribution.family, ids);
  }
  for (const [family, ids] of [...families.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    out.line(`  ${dim(`${family}:`)} ${ids.join(', ')}`);
  }
  if (entry.diagnostics.length > 0) {
    const { readPluginDiagnosticDisplayMessage } = await import('@/plugins/projection/introspection/project');
    out.blank();
    out.line(sectionTitle('Diagnostics'));
    for (const diagnostic of entry.diagnostics) {
      out.line(`${fail('•')} ${readPluginDiagnosticDisplayMessage(diagnostic)}`);
    }
  }
  console.log(out.render());
}

export async function runPluginsListCommand(args: readonly string[]): Promise<void> {
  const [catalog, pendingChanges] = await Promise.all([
    readDaemonPluginCatalog(),
    listDaemonPluginChanges(),
  ]);
  if (catalog.kind === 'unavailable') {
    await printPluginCatalogUnavailable(args, 'plugins_list', catalog.code);
    return;
  }
  if (pendingChanges.kind === 'unavailable') {
    await printPluginCatalogUnavailable(args, 'plugins_list', pendingChanges.code);
    return;
  }
  const entries = catalog.plugins;
  const projectedEntries = entries.length === 0
    ? []
    : await (async () => {
        const { projectPluginCatalogEntrySnapshot } = await import('@/plugins/projection/introspection/catalogSnapshot');
        return entries.map((entry) => projectPluginCatalogEntrySnapshot(entry));
      })();
  const json = wantsJson(args);
  if (json) {
    await printJsonEnvelope({
      ok: true,
      kind: 'plugins_list',
      data: {
        plugins: projectedEntries,
        pendingChanges: pendingChanges.changes,
      },
    });
    return;
  }

  await printHumanList(projectedEntries, pendingChanges.changes);
}

export async function runPluginsCatalogEntryCommand(
  args: readonly string[],
  subcommand: 'show' | 'actions',
): Promise<void> {
  const pluginId = String(args[1] ?? '').trim();
  if (!pluginId || pluginId === 'help' || pluginId === '--help' || pluginId === '-h') {
    await printUsage();
    return;
  }

  const catalog = await readDaemonPluginCatalog();
  if (catalog.kind === 'unavailable') {
    await printPluginCatalogUnavailable(args, `plugins_${subcommand}`, catalog.code);
    return;
  }
  const entries = catalog.plugins;
  const entry = entries.find((candidate) => candidate.pluginId === pluginId);
  if (!entry) {
    const message = `Unknown plugin id: ${pluginId}`;
    if (subcommand === 'show') throw new Error(message);
    await printPluginCatalogError(args, 'plugins_actions', 'plugin_not_found', message);
    return;
  }

  if (subcommand === 'actions') {
    await printPluginActions(args, entry);
    return;
  }

  const { projectPluginCatalogEntrySnapshot } = await import('@/plugins/projection/introspection/catalogSnapshot');
  const projected = projectPluginCatalogEntrySnapshot(entry);
  if (wantsJson(args)) {
    await printJsonEnvelope({
      ok: true,
      kind: 'plugins_show',
      data: {
        plugin: projected,
      },
    });
    return;
  }

  await printHumanShow(projected);
}

async function printPluginActions(args: readonly string[], entry: PluginCatalogEntry): Promise<void> {
  // The catalog doesn't open a bundled plugin that is not in use, so its Actions are unknown, not absent.
  if (!entry.manifest && !entry.enabled && entry.diagnostics.length === 0) {
    const { describeUnavailableAgentPlugin } = await import('@/plugins/projection/registry/builtIn/enablement');
    const code = entry.unavailableCode ?? 'plugin_disabled';
    await printPluginCatalogError(args, 'plugins_actions', code, describeUnavailableAgentPlugin({ ...entry, code },
      `${entry.title} is turned off, so its actions can’t be listed. Turn it on, then try again.`));
    return;
  }
  const actions = (entry.manifest?.contributes.actions ?? []).map((action) => ({
    actionId: action.id,
    kind: 'action' as const,
    title: typeof action.title === 'string' ? action.title : action.title.fallback,
    description: typeof action.description === 'string' ? action.description : null,
    surfaces: [...action.surfaces],
  })).sort((left, right) => left.actionId.localeCompare(right.actionId));
  if (wantsJson(args)) {
    await printJsonEnvelope({
      ok: true,
      kind: 'plugins_actions',
      data: { pluginId: entry.pluginId, actions, diagnostics: entry.diagnostics },
    });
    return;
  }

  const out = createOutputBuilder();
  out.line(sectionTitle(`${entry.title} actions`));
  if (actions.length === 0) {
    out.line(neutral('(no plugin actions or tools declared)'));
  }
  for (const action of actions) {
    out.line(`${action.actionId} ${dim(`(${action.kind})`)}`);
    out.line(`  ${dim('Title:')} ${action.title}`);
    out.line(`  ${dim('Surfaces:')} ${action.surfaces.join(', ') || '(none)'}`);
  }
  console.log(out.render());
}

type PluginCatalogCommandKind = 'plugins_list' | 'plugins_show' | 'plugins_actions';

async function printPluginCatalogUnavailable(
  args: readonly string[],
  kind: PluginCatalogCommandKind,
  code: string,
): Promise<void> {
  await printPluginCatalogError(args, kind, code, `The active daemon plugin catalog is unavailable (${code})`);
}

async function printPluginCatalogError(
  args: readonly string[],
  kind: PluginCatalogCommandKind,
  code: string,
  message: string,
): Promise<void> {
  if (wantsJson(args)) {
    await printJsonEnvelope({
      ok: false,
      kind,
      error: { code, message },
    }, { exitCode: 1 });
    return;
  }
  console.error(errorFrame('Error:', [message]));
  process.exitCode = 1;
}
