import { useRef, useState } from 'react';
import {
  Button, Action, ContentInset, FlowSheet, Item, ItemGroup, ModalCardFooterActions, Select, Stack, Text, TextField,
  useExecutePluginAction, usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  dataForSeoAccountRef, dataForSeoKeywordGapConfirmation, dataForSeoKeywordGapRef, dataForSeoKeywordResults,
} from '@happier-dev/seo-protocol/v1';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import { normalizeKeyword, type SeoKeywordList } from './keywordModel.js';
import { DataForSeoAccountPicker } from './DataForSeoAccountPicker.js';
import { useDataForSeoResearch } from './useDataForSeoResearch.js';
import { formatSeoNumber } from './seoIntlCache.js';
import type { SeoFailure } from './useSeoRead.js';
import { useSeoWords } from './useSeoWords.js';

function decodeKeywords(value: unknown) {
  const parsed = dataForSeoKeywordResults.safeParse(value);
  if (!parsed.success) return null;
  const distinct = new Map(parsed.data.keywords.map(row => [normalizeKeyword(row.keyword), row]));
  return [...distinct.values()];
}

export function KeywordGapSheet({ domain, lists, onClose, onSaved }: Readonly<{
  domain: string;
  lists: readonly SeoKeywordList[];
  onClose: () => void;
  onSaved: () => void;
}>) {
  const { text, locale } = useSeoWords();
  const translate = usePluginTranslation();
  const { body } = dataForSeoKeywordGapConfirmation;
  const research = useExecutePluginAction(dataForSeoKeywordGapRef);
  const save = useExecutePluginAction({ pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.keywordsSave });
  const [accountId, setAccountId] = useState<string | null>(null);
  const [competitor, setCompetitor] = useState('');
  const [location, setLocation] = useState('');
  const [language, setLanguage] = useState('');
  const [listId, setListId] = useState<string | null>(null);
  const [controlFailure, setControlFailure] = useState<SeoFailure | null>(null);
  const [added, setAdded] = useState<Readonly<Record<string, readonly string[]>>>({});
  const appendIds = useRef(new Map<string, string>());
  const selected = lists.find(list => list.id === listId) ?? lists[0];
  const researchPending = research.execution.status === 'pending';
  const busy = researchPending || save.execution.status === 'pending';
  const comparisonDomain = competitor.trim();
  const locationCode = Number(location);
  const languageCode = language.trim();
  const { result, run: runResearch } = useDataForSeoResearch(
    [accountId, domain, comparisonDomain, locationCode, languageCode],
    decodeKeywords,
    text('plugins.seo.ui.theKeywordResearchResultCould', 'The keyword research result could not be read.'),
  );
  const keywords = result?.status === 'success' ? result.data : null;
  const failure = controlFailure ?? (result?.status === 'failed' ? result.failure : null);
  const inList = selected
    ? new Set([...selected.terms.map(term => normalizeKeyword(term.keyword)), ...(added[selected.id] ?? [])])
    : new Set<string>();

  async function run() {
    if (!accountId) return;
    setControlFailure(null);
    await runResearch(() => research.execute({
      credentialRef: { service: dataForSeoAccountRef, accountId },
      domain, comparisonDomain, locationCode, languageCode,
    }));
  }

  async function add(keyword: string) {
    const normalized = normalizeKeyword(keyword);
    if (!selected || inList.has(normalized)) return;
    setControlFailure(null);
    const key = JSON.stringify([selected.id, normalized]);
    const id = appendIds.current.get(key) ?? globalThis.crypto.randomUUID();
    appendIds.current.set(key, id);
    const outcome = await save.execute({
      listId: selected.id, operation: { kind: 'append', id },
      terms: [{ id, keyword, priority: 1, source: 'dataforseo' }],
    });
    if (outcome.status === 'success') {
      setAdded(current => ({ ...current, [selected.id]: [...(current[selected.id] ?? []), normalized] }));
      onSaved();
    } else if (outcome.status === 'error' || outcome.status === 'outcomeUnknown') {
      setControlFailure(outcome);
    }
  }

  return (
    <FlowSheet open onOpenChange={open => { if (!open && !busy) onClose(); }} title={text('plugins.seo.ui.competitorKeywordGap', 'Competitor keyword gap')} subtitle={domain}
      footer={
        <ModalCardFooterActions cancel={{ onPress: onClose, disabled: busy }}>
          <Button title={text('plugins.seo.ui.runKeywordGap', 'Run keyword gap')} onPress={run} busy={researchPending}
            disabled={busy || !accountId || !comparisonDomain || !Number.isSafeInteger(locationCode) || locationCode < 1 || !languageCode} />
        </ModalCardFooterActions>
      }>
      <Stack gap="medium">
        <DataForSeoAccountPicker accountId={accountId} disabled={busy}
          onSelect={setAccountId} onFailure={setControlFailure} />
        <TextField label={text('plugins.seo.ui.competitorDomain', 'Competitor domain')} value={competitor} onChange={setCompetitor}
          autoCapitalize="none" autoCorrect={false} required />
        <TextField label={text('plugins.seo.ui.locationCode', 'Location code')} value={location} onChange={setLocation} placeholder="2840" keyboardType="numeric" required />
        <TextField label={text('plugins.seo.ui.languageCode', 'Language code')} value={language} onChange={setLanguage} placeholder="en"
          autoCapitalize="none" autoCorrect={false} required />
        <Text value={translate(body.key, body.fallback)} tone="secondary" />
        {failure ? <Action.Failure layout="centered" execution={failure} /> : null}
        {keywords?.length ? (
          <ItemGroup title={text('plugins.seo.ui.keywordOpportunities', 'Keyword opportunities')}>
            {lists.length > 1 || !selected ? (
              <ContentInset>
                <Stack gap="small">
                  {lists.length > 1 ? <Select label={text('plugins.seo.ui.addToKeywordList', 'Add to keyword list')} presentation="field"
                    options={lists.map(list => ({ value: list.id, label: list.name }))}
                    value={selected?.id ?? ''} disabled={busy} onChange={value => setListId(String(value))} /> : null}
                  {!selected ? <Text value={text('plugins.seo.ui.attachAKeywordListTo', 'Attach a keyword list to add these terms.')} tone="secondary" /> : null}
                </Stack>
              </ContentInset>
            ) : null}
            {keywords.map(({ keyword, searchVolume }) => (
              <Item key={keyword} title={keyword}
                subtitle={searchVolume === null ? undefined : text('plugins.seo.ui.monthlySearches', '{count} monthly searches', { count: formatSeoNumber(searchVolume, locale) })}
                accessory={selected ? (inList.has(normalizeKeyword(keyword))
                  ? <Text value={text('plugins.seo.ui.inList', 'In list')} tone="secondary" />
                  : <Button title={text('plugins.seo.ui.addTo', 'Add {keyword} to {name}', { keyword, name: selected.name })} disabled={busy} variant="plain" size="small"
                    onPress={() => add(keyword)} />) : undefined} />
            ))}
          </ItemGroup>
        ) : keywords ? <Text value={text('plugins.seo.ui.noKeywordOpportunitiesFound', 'No keyword opportunities found.')} tone="secondary" /> : null}
      </Stack>
    </FlowSheet>
  );
}
