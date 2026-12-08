import { createOutputBuilder, dim, errorFrame, fail, neutral, ok, sectionTitle } from '@happier-dev/cli-common/output';

import { printJsonEnvelope, wantsJson } from '@/cli/output/jsonEnvelope';
import { listDaemonPluginChanges, readDaemonPluginCatalog } from '@/plugins/daemon/controlClient';
import type { PluginPendingChangeEntry } from '@/plugins/daemon/changeContract';
import {
  projectPluginCatalogEntrySnapshot,
  type PluginCatalogEntryIntrospectionSnapshot,
} from '@/plugins/projection/introspection/catalogSnapshot';
import { readPluginDiagnosticDisplayMessage } from '@/plugins/projection/introspection/project';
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

function printHumanList(
  entries: readonly PluginCatalogEntryIntrospectionSnapshot[],
  pendingChanges: readonly PluginPendingChangeEntry[],
): void {
  const out = createOutputBuilder();
  if (entries.length === 0) {
    out.line(neutral('(no plugins installed)'));
  } else {
    for (const entry of entries) {
      const status = entry.enabled ? ok('enabled') : neutral('disabled');
      const source = dim(`(${entry.source.kind})`);
      out.line(`${entry.title} ${dim(entry.pluginId)} ${source} ${status}`);
      out.line(`  ${dim('Version:')} ${entry.version}`);
      out.line(`  ${dim('Manifest:')} ${entry.manifestPath}`);
      out.line(`  ${dim('Contributions:')} ${formatInstalledContributionSummary(entry)}`);
      if (entry.diagnostics.length > 0) {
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

function printHumanShow(entry: PluginCatalogEntryIntrospectionSnapshot): void {
  const out = createOutputBuilder();
  out.line(sectionTitle(entry.title));
  out.line(`${dim('Plugin ID:')} ${entry.pluginId}`);
  out.line(`${dim('Version:')} ${entry.version}`);
  out.line(`${dim('Source:')} ${entry.source.kind} ${entry.source.locator}`);
  out.line(`${dim('Install mode:')} ${entry.install.mode}`);
  out.line(`${dim('Enabled:')} ${entry.enabled ? 'yes' : 'no'}`);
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
  const json = wantsJson(args);
  if (json) {
    await printJsonEnvelope({
      ok: true,
      kind: 'plugins_list',
      data: {
        plugins: entries.map((entry) => projectPluginCatalogEntrySnapshot(entry)),
        pendingChanges: pendingChanges.changes,
      },
    });
    return;
  }

  printHumanList(entries.map((entry) => projectPluginCatalogEntrySnapshot(entry)), pendingChanges.changes);
}

export async function runPluginsShowCommand(args: readonly string[]): Promise<void> {
  const pluginId = String(args[1] ?? '').trim();
  if (!pluginId || pluginId === 'help' || pluginId === '--help' || pluginId === '-h') {
    await printUsage();
    return;
  }

  const catalog = await readDaemonPluginCatalog();
  if (catalog.kind === 'unavailable') {
    await printPluginCatalogUnavailable(args, 'plugins_show', catalog.code);
    return;
  }
  const entries = catalog.plugins;
  const entry = entries.find((candidate) => candidate.pluginId === pluginId);
  if (!entry) {
    throw new Error(`Unknown plugin id: ${pluginId}`);
  }

  if (wantsJson(args)) {
    await printJsonEnvelope({
      ok: true,
      kind: 'plugins_show',
      data: {
        plugin: projectPluginCatalogEntrySnapshot(entry),
      },
    });
    return;
  }

  printHumanShow(projectPluginCatalogEntrySnapshot(entry));
}

async function printPluginCatalogUnavailable(
  args: readonly string[],
  kind: 'plugins_list' | 'plugins_show',
  code: string,
): Promise<void> {
  const message = `The active daemon plugin catalog is unavailable (${code})`;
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
