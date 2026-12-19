import { useRef, useState } from 'react';
import {
  Button, ErrorState, FlowSheet, Item, ItemGroup, Select, Stack, Text, TextField,
  isPluginActionConfirmationDeclined, useExecutePluginAction,
} from '@happier-dev/plugin-ui';
import {
  dataForSeoAccountRef, dataForSeoKeywordGapConfirmation, dataForSeoKeywordGapRef, dataForSeoKeywordResults,
} from '@happier-dev/seo-protocol/v1';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import { normalizeKeyword, type SeoKeywordList } from './keywordModel.js';
import { DataForSeoAccountPicker } from './DataForSeoAccountPicker.js';

type KeywordResults = ReturnType<typeof dataForSeoKeywordResults.parse>['keywords'];

export function KeywordGapSheet({ domain, lists, onClose, onSaved }: Readonly<{
  domain: string;
  lists: readonly SeoKeywordList[];
  onClose: () => void;
  onSaved: () => void;
}>) {
  const research = useExecutePluginAction(dataForSeoKeywordGapRef);
  const save = useExecutePluginAction({ pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.keywordsSave });
  const [accountId, setAccountId] = useState<string | null>(null);
  const [competitor, setCompetitor] = useState('');
  const [location, setLocation] = useState('');
  const [language, setLanguage] = useState('');
  const [listId, setListId] = useState<string | null>(null);
  const [result, setResult] = useState<{ queryKey: string; keywords: KeywordResults } | null>(null);
  const [failure, setFailure] = useState<{ code?: string; message: string } | null>(null);
  const [added, setAdded] = useState<Readonly<Record<string, readonly string[]>>>({});
  const appendIds = useRef(new Map<string, string>());
  const selected = lists.find(list => list.id === listId) ?? lists[0];
  const researchPending = research.execution.status === 'pending';
  const busy = researchPending || save.execution.status === 'pending';
  const comparisonDomain = competitor.trim();
  const locationCode = Number(location);
  const languageCode = language.trim();
  const queryKey = JSON.stringify([accountId, domain, comparisonDomain, locationCode, languageCode]);
  const keywords = result?.queryKey === queryKey ? result.keywords : null;
  const inList = selected
    ? new Set([...selected.terms.map(term => normalizeKeyword(term.keyword)), ...(added[selected.id] ?? [])])
    : new Set<string>();

  async function run() {
    if (!accountId) return;
    setFailure(null);
    setResult(null);
    const outcome = await research.execute({
      credentialRef: { service: dataForSeoAccountRef, accountId },
      domain, comparisonDomain, locationCode, languageCode,
    });
    if (outcome.status === 'success') {
      const parsed = dataForSeoKeywordResults.safeParse(outcome.result);
      if (parsed.success) {
        const distinct = new Map(parsed.data.keywords.map(row => [normalizeKeyword(row.keyword), row]));
        setResult({ queryKey, keywords: [...distinct.values()] });
      } else setFailure({ message: 'The keyword research result could not be read.' });
    } else if (outcome.status === 'outcomeUnknown' ||
      (outcome.status === 'error' && !isPluginActionConfirmationDeclined(outcome))) {
      setFailure(outcome);
    }
  }

  async function add(keyword: string) {
    const normalized = normalizeKeyword(keyword);
    if (!selected || inList.has(normalized)) return;
    setFailure(null);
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
      setFailure(outcome);
    }
  }

  return (
    <FlowSheet open onOpenChange={open => { if (!open && !busy) onClose(); }} title="Competitor keyword gap" subtitle={domain}>
      <Stack gap="medium">
        <DataForSeoAccountPicker accountId={accountId} disabled={busy}
          onSelect={setAccountId} onFailure={setFailure} />
        <TextField label="Competitor domain" value={competitor} onChange={setCompetitor}
          autoCapitalize="none" autoCorrect={false} required />
        <TextField label="Location code" value={location} onChange={setLocation} keyboardType="numeric" required />
        <TextField label="Language code" value={language} onChange={setLanguage}
          autoCapitalize="none" autoCorrect={false} required />
        <Text value={dataForSeoKeywordGapConfirmation.body} tone="secondary" />
        <Button title="Run keyword gap" onPress={run} busy={researchPending}
          disabled={busy || !accountId || !comparisonDomain || !Number.isSafeInteger(locationCode) || locationCode < 1 || !languageCode} />
        {failure ? <ErrorState title={failure.message} details={failure.code} /> : null}
        {keywords?.length ? (
          <ItemGroup title="Keyword opportunities">
            {lists.length > 1 ? <Select label="Add to keyword list" presentation="field"
              options={lists.map(list => ({ value: list.id, label: list.name }))}
              value={selected?.id ?? ''} disabled={busy} onChange={value => setListId(String(value))} /> : null}
            {!selected ? <Text value="Attach a keyword list to add these terms." tone="secondary" /> : null}
            {keywords.map(({ keyword, searchVolume }) => (
              <Item key={keyword} title={keyword}
                subtitle={searchVolume === null ? undefined : `${searchVolume} monthly searches`}
                accessory={selected ? (inList.has(normalizeKeyword(keyword))
                  ? <Text value="In list" tone="secondary" />
                  : <Button title={`Add ${keyword} to ${selected.name}`} disabled={busy} variant="plain" size="small"
                    onPress={() => add(keyword)} />) : undefined} />
            ))}
          </ItemGroup>
        ) : keywords ? <Text value="No keyword opportunities found." tone="secondary" /> : null}
      </Stack>
    </FlowSheet>
  );
}
