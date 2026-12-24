import { useDeferredValue, useState } from 'react';
import { Action, ErrorState, Text, useExecutePluginAction, usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';
import { REGISTRY_ITEMS_LIST_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import type { SeoPlaybook, SeoPlaybooksProps } from './Growth.js';
import { seoFailure, seoSentence, useSeoRead, type SeoFailure } from './useSeoRead.js';

const skillKey = (sourceId: string, itemId: string) => JSON.stringify([sourceId, itemId]);

export function useSeoPlaybooks(enabled: boolean): Omit<SeoPlaybooksProps, 'siteName' | 'context' | 'onRun' | 'onEditContext'> {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const [source, setSource] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search.trim());
  const [installing, setInstalling] = useState<string | null>(null);
  const [addingUrl, setAddingUrl] = useState(false);
  const [failure, setFailure] = useState<SeoFailure | null>(null);
  const install = useExecutePluginAction('skills.install');

  const [sourcesRead, retrySources] = useSeoRead(enabled
    ? (signal) => host.executeAction('registries.sources.list', { kind: 'skill' }, { signal }) : null,
  [host], true);
  const [catalogRead, retryCatalog] = useSeoRead(enabled
    ? (signal) => host.executeAction(REGISTRY_ITEMS_LIST_ACTION_ID_V1, { kind: 'skill', ...(query ? { query } : {}) }, { signal }) : null,
  [host, query], true);
  const [libraryRead, retryLibrary] = useSeoRead(enabled
    ? (signal) => host.executeAction('skills.list', {}, { signal }) : null,
  [host], true);

  const titles = new Map(sourcesRead.kind === 'ready' ? sourcesRead.value.sources.map(({ id, title }) => [id, title]) : []);
  const installed = new Map<string, string>();
  if (libraryRead.kind === 'ready') {
    for (const { skillId, provenance } of libraryRead.value.items) {
      if (provenance.kind !== 'registry') continue;
      const { sourceId, itemId } = provenance.registry;
      installed.set(skillKey(sourceId, itemId), skillId);
    }
  }
  const pages = catalogRead.kind === 'ready' ? catalogRead.value.pages : [];
  const counts = new Map(pages.map(page => [page.sourceId, page.total ?? page.items.length]));
  const sourceIds = new Set([...titles.keys(), ...counts.keys()]);
  const sources = [...sourceIds].map(id => ({ id, title: titles.get(id) ?? id, count: counts.get(id) ?? 0 }));
  const visible = source ? pages.filter(page => page.sourceId === source) : pages;
  const items = visible.flatMap(page => page.items.map(({ sourceId, itemId, version, title, description }): SeoPlaybook => ({
    id: skillKey(sourceId, itemId), sourceId, itemId, ...(version ? { version } : {}), title, description: description ?? '',
    sourceTitle: titles.get(sourceId) ?? sourceId, skillId: installed.get(skillKey(sourceId, itemId)) ?? null,
  })));
  const readFailure = ([sourcesRead, catalogRead, libraryRead]).find(read => read.kind === 'failed');
  const sourceFailure = visible.find(page => page.status.state !== 'ok');
  const retry = () => {
    if (sourcesRead.kind === 'failed') retrySources();
    if (catalogRead.kind === 'failed' || sourceFailure) retryCatalog();
    if (libraryRead.kind === 'failed') retryLibrary();
  };
  const feedback = readFailure?.kind === 'failed'
    ? <Action.Failure layout="centered" title={text('plugins.seo.ui.somePlaybooksCouldNotBe', 'Some playbooks could not be read')}
        execution={readFailure.failure} onRetry={retry} />
    : sourceFailure
    ? <ErrorState title={text('plugins.seo.ui.somePlaybooksCouldNotBe', 'Some playbooks could not be read')}
        details={sourceFailure.status.state} retryLabel={text('plugins.seo.ui.retry', 'Retry')} onRetry={retry} />
    : failure
      ? <Action.Failure layout="centered" execution={failure} />
      : visible.some(page => page.nextCursor !== null)
        ? <Text tone="secondary" value={text('plugins.seo.ui.narrowYourSearchToSee', 'Narrow your search to see more playbooks.')} />
        : undefined;

  async function onInstall(item: SeoPlaybook) {
    if (installing !== null) return;
    setInstalling(item.id);
    setFailure(null);
    try {
      const { sourceId, itemId } = item;
      const version = item.version ?? (await host.executeAction('registries.items.read', { kind: 'skill', sourceId, itemId })).item.summary.version;
      if (!version) throw new Error('The registry did not provide a version for this playbook.');
      const result = await install.execute({ source: { kind: 'registry', sourceId, itemId, version } });
      if (result.status === 'error' || result.status === 'outcomeUnknown') {
        setFailure(result);
      }
      if (result.status === 'success') {
        if ('skillIds' in result.result && result.result.skillIds.length) retryLibrary();
        if ('incomplete' in result.result && result.result.incomplete?.length) {
          setFailure(seoSentence('seo_playbook_setup_incomplete', text('plugins.seo.ui.thePlaybookWasAddedBut', 'The playbook was added, but its setup is incomplete.')));
        }
      }
    } catch (error) {
      setFailure(seoFailure(error, text));
    } finally {
      setInstalling(null);
    }
  }

  async function onAddUrl() {
    if (addingUrl) return;
    setAddingUrl(true);
    setFailure(null);
    try {
      await host.openNewSession({
        sessionName: text('plugins.seo.ui.addAPlaybookFromA', 'Add a playbook from a URL'),
        prompt: 'Ask me for the playbook URL. Preview the skills at that URL with skills.install in dry-run mode, then help me install the skill I choose.',
      });
    } catch (error) {
      setFailure(seoFailure(error, text));
    } finally {
      setAddingUrl(false);
    }
  }

  return {
    sources, items, source, onSourceChange: setSource, search, onSearchChange: setSearch,
    total: sources.reduce((sum, entry) => sum + entry.count, 0), feedback,
    loading: catalogRead.kind === 'loading' || libraryRead.kind === 'loading',
    installing, addingUrl, onInstall, onAddUrl,
  };
}
