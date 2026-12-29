import * as React from 'react';
import { getBuiltinWorkflowCatalogV1, type BuiltinWorkflowCatalogEntryV1 } from '@happier-dev/protocol/workflows/builtins/catalog';

import { BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION } from '@/agents/registry/generatedBundledPluginEntries';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { CrewCopyMark, crewCopyRosterNames } from '@/components/settings/crews/PortableCrewContents';
import { preparePortableCrewDraft } from '@/components/settings/crews/preparePortableCrewDraft';
import { useBundledCrewStarters } from '@/components/settings/crews/useCrewBrowse';
import { useOpenCrewDraft } from '@/components/settings/crews/useOpenCrewDraft';
import { PluginMark } from '@/components/settings/plugins/PluginMark';
import { WorkflowBuiltinMark } from '@/components/workflows/presentation/WorkflowBuiltinMark';
import { resolvePluginLocalizedText } from '@/sync/domains/plugins/ui/i18n';
import { readBundledPluginName } from '@/sync/domains/plugins/ui/installedPluginText';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t, tLoose, usePreferredLanguage } from '@/text';

import type { DirectoryRow } from './StoreKindPage';

const NO_ROWS: readonly DirectoryRow[] = [];
const CARD_MARK_PX = 22;

/** What somebody new tries first leads (PRESETS 12-29); anything the catalog adds later follows in its own order. */
const WORKFLOW_ORDER: readonly string[] = ['builtin:review-and-converge', 'builtin:open-a-pull-request',
  'builtin:review-pull-request', 'builtin:plan-with-a-panel', 'builtin:parallel-implementations',
  'builtin:repository-review', 'builtin:fresh-opinions', 'builtin:answer-and-review', 'builtin:debate'];
const CREW_ORDER: readonly string[] = ['happier.bot.templates/dev-crew', 'happier.bot.templates/bug-squad',
  'happier.bot.templates/research', 'happier.bot.templates/release-review'];

/**
 * The included plugins a person would look for by name. Most of what ships are plumbing (Agents, Providers, compute,
 * languages, hosting parts) and nothing in a plugin's manifest tells the two apart, so this list is kept by hand.
 */
const INCLUDED_PLUGINS: readonly string[] = ['happier.triage', 'happier.design', 'happier.channels', 'happier.social',
  'happier.seo', 'happier.analytics-views', 'happier.document-previews', 'happier.linear', 'happier.jira', 'happier.sentry',
  'happier.posthog', 'happier.klipy', 'happier.outbound-notify', 'happier.asciinema'];

function inOrder<Entry extends Readonly<{ id: string }>>(entries: readonly Entry[], order: readonly string[]): readonly Entry[] {
  const place = (entry: Entry) => { const at = order.indexOf(entry.id); return at < 0 ? order.length : at; };
  return [...entries].sort((left, right) => place(left) - place(right));
}

/** The page's search narrows a From Happier shelf by every word, in what its cards say. */
export function matchesStoreShelfQuery(query: string, ...said: readonly (string | null | undefined)[]): boolean {
  const text = said.filter(Boolean).join(' ').toLocaleLowerCase();
  return query.trim().toLocaleLowerCase().split(/\s+/).every(word => text.includes(word));
}

/** The workflows that ship with the App. One that only works inside a Session already open is not offered on its own. */
export function useBundledWorkflowRows(query: string, enabled: boolean): readonly DirectoryRow[] {
  const router = useRouter();
  const locale = usePreferredLanguage();
  return React.useMemo(() => {
    if (!enabled) return NO_ROWS;
    const entries: readonly BuiltinWorkflowCatalogEntryV1[] = getBuiltinWorkflowCatalogV1().filter(entry => !entry.requiresOriginSession);
    return inOrder(entries, WORKFLOW_ORDER).map((entry): DirectoryRow => ({
      key: entry.id, title: tLoose(entry.titleKey), description: tLoose(entry.descriptionKey), group: 'bundled', addable: false,
      mark: <WorkflowBuiltinMark icon={entry.icon} size={CARD_MARK_PX} />,
      open: () => router.push(createWorkflowDefinitionRoute(entry.id) as never),
      add: () => router.push({ pathname: '/workflows/[id]', params: { id: entry.id, intent: 'run' } } as never),
      addLabel: t('workflows.start.start'),
    })).filter(row => matchesStoreShelfQuery(query, row.title, row.description));
  }, [query, enabled, router, locale]);
}

/** The Crew starters Settings › Crews offers. A press opens one as an unsaved Crew; nothing is written until Create. A card has room for every member's mark, a list row for its slot. */
export function useBundledCrewRows(query: string, enabled: boolean, mark: 'stack' | 'slot' = 'stack'): readonly DirectoryRow[] {
  const starters = useBundledCrewStarters();
  const openDraft = useOpenCrewDraft();
  const scope = useAccountSettingsScope();
  return React.useMemo(() => !enabled ? NO_ROWS : inOrder(starters, CREW_ORDER).map((starter): DirectoryRow => {
    const makeOwn = async () => {
      if (scope) openDraft(await preparePortableCrewDraft(starter.copy, scope), scope);
    };
    return { key: starter.id, title: starter.title, description: starter.description, group: 'bundled', addable: false,
      mark: <CrewCopyMark copy={starter.copy} size={CARD_MARK_PX} presentation={mark} />,
      facts: { extra: [crewCopyRosterNames(starter.copy)] },
      open: makeOwn, add: makeOwn, addLabel: t('crews.makeMyOwn') };
  }).filter(row => matchesStoreShelfQuery(query, row.title, row.description, ...(row.facts?.extra ?? []).map(fact => typeof fact === 'string' ? fact : fact.text))),
  [query, enabled, mark, starters, openDraft, scope]);
}

/** Plugins that are already part of the App. `open` is the page's own way to a plugin's page. */
export function useIncludedPluginRows(query: string, enabled: boolean, open: (pluginId: string) => void): readonly DirectoryRow[] {
  const locale = usePreferredLanguage();
  return React.useMemo(() => !enabled ? NO_ROWS : INCLUDED_PLUGINS.flatMap((pluginId): DirectoryRow[] => {
    const title = readBundledPluginName(pluginId);
    if (!title) return [];
    return [{ key: `included|${pluginId}`, title, group: 'bundled', addable: false,
      description: resolvePluginLocalizedText({ projection: null, pluginId,
        value: BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION[pluginId]?.description }) || null,
      mark: <PluginMark title={title} pluginId={pluginId} />, open: () => open(pluginId) }];
  }).filter(row => matchesStoreShelfQuery(query, row.title, row.description)), [query, enabled, open, locale]);
}
