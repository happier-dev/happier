/**
 * The Account Keywords library reads lists through SEO Actions and attachments from the shared Site inventory.
 * Search & add with AI starts an agent Session that saves through `seo/keywords/save`. Undo uses the same Action.
 */
import * as React from 'react';
import {
  Button,
  Action,
  ContentInset,
  ErrorState,
  FlowSheet,
  LoadingState,
  ModalCardFooterActions,
  Row,
  Stack,
  Text,
  TextField,
  useExecutePluginAction,
  usePluginHostApi,
  usePluginSurfaceActivity,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import type { Site } from '../sites.js';
import type { KeywordTracking } from '../keywordSearchEvidence.js';
import type { readPlacedSiteKeywordTracking } from '../searchPerformance.js';
import { keywordAdditionTermPrefix } from '../keywordAdditionIdentity.js';
import { keywordLists } from '../keywords.js';
import { useDataForSeoOffered } from './useDataForSeoResearch.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import { SeoKeywordLibrary, SeoSiteKeywords, type SeoPaidResearch } from './Keywords.js';
import { KeywordGapSheet } from './KeywordGapSheet.js';
import { BrokenBacklinksSheet } from './BrokenBacklinksSheet.js';
import { AiMentionsSheet } from './AiMentionsSheet.js';
import { useSeoAccountDataChanges } from './historyReads.js';
import {
  distinctLines,
  libraryRows,
  siteKeywordRows,
  type SeoKeywordList,
} from './keywordModel.js';
import { useSeoSites } from './siteReads.js';
import { SeoReadFailure } from './SeoReadFailure.js';
import { useSeoRead } from './useSeoRead.js';
import type { SeoAgentIntent } from './model.js';
import { SOURCE_NAMES } from './sources.js';
import { useSeoWords } from './useSeoWords.js';
import type { SeoWords } from './words.js';

const action = (localId: string) => ({ pluginId: SEO_PLUGIN_ID, localId });
const growthView = { pluginId: SEO_PLUGIN_ID, localId: 'growth' };
const keywordListChanges = { kind: 'collection', collectionId: keywordLists.id } as const;

type Page<T> = Readonly<{ items: readonly T[]; nextCursor: string | null }>;

async function readAll<T>(
  run: (
    input: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<unknown>,
  signal: AbortSignal,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const page = (await run(cursor ? { cursor } : {}, signal)) as Page<T>;
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

export function SeoKeywordLibrarySurface(
  props: Readonly<{ listId: string | null }>,
) {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const exec = React.useCallback(
    (localId: string) =>
      (input: Record<string, unknown>, signal: AbortSignal) =>
        host.executeAction(action(localId), input as never, {
          signal,
        }) as Promise<unknown>,
    [host],
  );
  const [selectedId, setSelectedId] = React.useState(props.listId);
  const [creating, setCreating] = React.useState(false);
  const [prompt, setPrompt] = React.useState('');
  const [addition, setAddition] = React.useState<{ listId: string; id: string } | null>(null);
  const [undoing, setUndoing] = React.useState(false);
  const [read, retry] = useSeoRead(
    (signal) => readAll<SeoKeywordList>(exec(SEO_ACTION_IDS.keywordsList), signal),
    [exec],
  );
  useSeoAccountDataChanges(keywordListChanges, retry);
  const { value: siteInventory, refresh: refreshSites } = useSeoSites();
  const wasActive = React.useRef(active);
  React.useEffect(() => {
    if (active && !wasActive.current && addition) retry();
    wasActive.current = active;
  }, [active, addition, retry]);
  const [discovery, retryDiscovery] = useDataForSeoOffered(host);
  const research: SeoPaidResearch = discovery.kind === 'ready'
    ? { kind: 'ready', estimate: null }
    : discovery.kind === 'loading' ? { kind: 'checking' } : { kind: 'missing' };

  const siteError = siteInventory.value === undefined ? siteInventory.error : undefined;
  if (read.kind === 'failed' || siteError) {
    const title = text('plugins.seo.ui.keywordListsCouldNotBe', 'Keyword lists could not be read');
    const onRetry = () => {
      if (read.kind === 'failed') retry();
      if (siteError) void refreshSites();
    };
    return read.kind === 'failed' ? <Action.Failure layout="centered" title={title} execution={read.failure} onRetry={onRetry} />
      : <SeoReadFailure title={title} error={siteError} onRetry={onRetry} />;
  }
  if (read.kind !== 'ready' || siteInventory.value === undefined)
    return <LoadingState title={text('plugins.seo.ui.readingKeywordLists', 'Reading keyword lists')} rows={4} />;
  const rows = libraryRows(read.value, siteInventory.value);
  const selected =
    rows.find((row) => row.list.id === selectedId)?.list ??
    rows[0]?.list ??
    null;
  const additionPrefix = addition && selected?.id === addition.listId
    ? keywordAdditionTermPrefix(addition.id)
    : null;
  const added = additionPrefix && selected
    ? selected.terms.filter(term => term.id.startsWith(additionPrefix))
    : null;

  const library = (
    <SeoKeywordLibrary
      rows={rows}
      selectedId={selected?.id ?? null}
      onSelect={(id) => {
        setSelectedId(id);
        setAddition(null);
      }}
      onNewList={() => setCreating(true)}
      onCreateWithAgent={() =>
        void host.openNewSession({
          sessionName: text('plugins.seo.ui.newKeywordList', 'New keyword list'),
          prompt:
            'Use the seo-growth skill to create a reusable keyword list with seo_keywords_save from our Search Console queries.',
          skills: ['seo-growth'],
        })
      }
      onOpenSite={(siteId) =>
        void host.openSurface(growthView, { siteId }).catch(() => undefined)
      }
      onAttach={() => {
        if (!selected) return;
        void host.openNewSession({
          sessionName: text('plugins.seo.ui.attach', 'Attach {name}', { name: selected.name }),
          prompt: `Use the seo-growth skill to attach the keyword list "${selected.name}" to a site with seo_keywords_save. Pass listId ${JSON.stringify(selected.id)}, siteId, and targets for that site.`,
          skills: ['seo-growth'],
        });
      }}
      aiAdd={
        selected
          ? {
              list: selected,
              research,
              prompt,
              onPromptChange: setPrompt,
              onSearch: () => {
                const id = globalThis.crypto.randomUUID();
                setAddition({ listId: selected.id, id });
                void host.openNewSession({
                  sessionName: text('plugins.seo.ui.addKeywordsTo', 'Add keywords to {name}', { name: selected.name }),
                  prompt: `Use the seo-growth skill to research keywords for: ${prompt.trim()}. Propose them for review. Then call seo_keywords_save with listId ${selected.id}, operation ${JSON.stringify({ kind: 'append', id })}, and only the approved new terms. Any paid research asks first.`,
                  skills: ['seo-growth'],
                });
              },
              added: added?.length ? added : null,
              undoing,
              onUndo: async () => {
                if (!addition || !added?.length) return;
                setUndoing(true);
                const outcome = await host
                  .executeAction(
                    action(SEO_ACTION_IDS.keywordsSave),
                    { listId: addition.listId, operation: { kind: 'undo', id: addition.id } } as never,
                  )
                  .then(
                    () => true,
                    () => false,
                  );
                setUndoing(false);
                if (outcome) setAddition(current => current === addition ? null : current);
                retry();
              },
              onResearchConnected: retryDiscovery,
            }
          : null
      }
    />
  );
  return (
    <>
      {library}
      {creating ? <NewKeywordList
        onCancel={() => setCreating(false)}
        onSave={(list) => {
          setSelectedId(list.id);
          setAddition(null);
          setCreating(false);
          retry();
        }}
      /> : null}
    </>
  );
}

function NewKeywordList({ onSave, onCancel }: Readonly<{ onSave: (list: SeoKeywordList) => void; onCancel: () => void }>) {
  const text = usePluginTranslation();
  const [name, setName] = React.useState('');
  const [keywords, setKeywords] = React.useState('');
  const { execute, execution } = useExecutePluginAction(action(SEO_ACTION_IDS.keywordsSave));
  const terms = distinctLines(keywords);
  const pending = execution.status === 'pending';
  const failure = execution.status === 'error' || execution.status === 'outcomeUnknown' ? execution : undefined;
  const canSave = Boolean(name.trim() && terms.length > 0);

  async function submit() {
    if (!canSave) return;
    const outcome = await execute({
      name: name.trim(),
      terms: terms.map(keyword => ({ id: globalThis.crypto.randomUUID(), keyword, priority: 2, source: 'manual' })),
    });
    if (outcome.status === 'success') onSave((outcome.result as { list: SeoKeywordList }).list);
  }

  return (
    <FlowSheet open title={text('plugins.seo.ui.newKeywordList', 'New keyword list')} onOpenChange={open => { if (!open && !pending) onCancel(); }}
      footer={
        <ModalCardFooterActions cancel={{ onPress: onCancel, disabled: pending }} {...(failure ? { failure } : {})}>
          <Button title={text('plugins.seo.ui.saveList', 'Save list')} onPress={submit} busy={pending} disabled={!canSave} />
        </ModalCardFooterActions>
      }>
      <Stack gap="medium">
        <TextField label={text('plugins.seo.ui.listName', 'List name')} value={name} onChange={setName} required />
        <TextField label={text('plugins.seo.ui.keywords', 'Keywords')} placeholder={text('plugins.seo.ui.oneKeywordPerLine', 'One keyword per line')} value={keywords} onChange={setKeywords}
          multiline autoCapitalize="none" autoCorrect={false} required />
      </Stack>
    </FlowSheet>
  );
}

type Tracking = Awaited<ReturnType<typeof readPlacedSiteKeywordTracking>>;
const formatChange = (value: number | null | undefined) => value == null ? ''
  : ` (${value > 0 ? '+' : ''}${Math.round(value * 10) / 10})`;

function keywordDetails(term: KeywordTracking['terms'][number], { text }: SeoWords) {
  const { current, delta } = term;
  if (!current) return term.coverage === 'pending' ? text('plugins.seo.ui.awaitingSearchData', 'Awaiting search data') : text('plugins.seo.ui.notObserved', 'Not observed');
  const metrics = [
    current.position === null ? null
      : `${text('plugins.seo.ui.position3', 'position {value}', { value: current.position.toFixed(1) })}${formatChange(delta?.position)}`,
    `${text('plugins.seo.ui.clicks2', '{count} clicks', { count: current.clicks })}${formatChange(delta?.clicks)}`,
    `${text('plugins.seo.ui.impressions2', '{count} impressions', { count: current.impressions })}${formatChange(delta?.impressions)}`,
  ].filter(Boolean).join(', ');
  return term.coverage === 'omitted' ? `${metrics} · ${text('plugins.seo.ui.priorPeriodNotObserved', 'Prior period not observed')}` : metrics;
}

function KeywordTrackingPeriods({ source, result }: Readonly<{ source: keyof Tracking; result: Tracking[keyof Tracking] }>) {
  const text = usePluginTranslation();
  if (!result) return null;
  const name = SOURCE_NAMES[source];
  if (result.status === 'unavailable') return <ErrorState title={text('plugins.seo.ui.keywordTrackingUnavailable', '{name} keyword tracking unavailable', { name })} details={result.code} />;
  const { periods, cannibalization } = result.evidence;
  return (
    <>
      {periods.current ? <Text tone="secondary" value={
        `${name}: ${periods.prior
          ? text('plugins.seo.ui.toVsTo', '{start} to {end} vs {priorStart} to {priorEnd}', { start: periods.current.startDate, end: periods.current.endDate,
              priorStart: periods.prior.startDate, priorEnd: periods.prior.endDate })
          : `${text('plugins.seo.ui.to', '{start} to {end}', { start: periods.current.startDate, end: periods.current.endDate })} · ${text('plugins.seo.ui.comparable28DayPeriodsUnavailable', 'Comparable 28-day periods unavailable')}`}`
      } /> : <Text tone="secondary" value={`${name}: ${text('plugins.seo.ui.awaitingSearchData', 'Awaiting search data')}`} />}
      {source === 'gsc' && cannibalization.status === 'unavailable'
        ? <Text tone="secondary" value={text('plugins.seo.ui.competingPagesUnavailableUntilAn', 'Competing pages unavailable until an Audit observes query and page data.')} /> : null}
    </>
  );
}

export function SeoSiteKeywordsSurface(
  props: Readonly<{
    site: Site;
    searchSyncedAt: number | null;
    onInspect: (url: string) => void;
    onAgent: (intent: SeoAgentIntent) => void;
  }>,
) {
  const words = useSeoWords();
  const { text } = words;
  const { site } = props;
  const host = usePluginHostApi();
  const [research, setResearch] = React.useState<'gap' | 'backlinks' | 'mentions' | null>(null);
  const [read, retry] = useSeoRead(
    (signal) =>
      host.executeAction(action(SEO_ACTION_IDS.keywordsList), { siteId: site.id, includeTracking: true } as never, {
        signal,
      }) as Promise<Page<SeoKeywordList> & { tracking?: Tracking }>,
    [host, site.id, site.gscProperty, site.bingProperty, site.keywordAttachments, props.searchSyncedAt],
  );
  useSeoAccountDataChanges(site.keywordAttachments?.length ? keywordListChanges : null, retry);
  if (read.kind === 'loading') return <LoadingState title={text('plugins.seo.ui.readingKeywords', 'Reading keywords')} rows={4} />;
  if (read.kind === 'failed') {
    return (
      <Action.Failure layout="centered" execution={read.failure}
        title={text('plugins.seo.ui.keywordsCouldNotBeRead', 'Keywords could not be read')}
        retryLabel={text('plugins.seo.ui.retry', 'Retry')}
        onRetry={retry}
      />
    );
  }
  const lists = read.value.items;
  const tracking = read.value.tracking;
  const google = tracking?.gsc?.status === 'ready' ? tracking.gsc.evidence.terms : [];
  const bing = tracking?.bing?.status === 'ready' ? tracking.bing.evidence.terms : [];
  const positions = new Map<string, { google?: string; bing?: string }>();
  const cannibalized = new Map<string, number>();
  for (const term of google) {
    positions.set(term.keyword, { google: keywordDetails(term, words) });
    if (term.competingPages) cannibalized.set(term.keyword, term.competingPages);
  }
  for (const term of bing) {
    positions.set(term.keyword, { ...positions.get(term.keyword), bing: keywordDetails(term, words) });
  }

  return (
    <Stack gap="medium">
      <ContentInset>
        <Row gap="small" wrap>
          <Button title={text('plugins.seo.ui.competitorKeywordGap', 'Competitor keyword gap')} variant="secondary" onPress={() => setResearch('gap')} />
          <Button title={text('plugins.seo.ui.brokenBacklinks', 'Broken backlinks')} variant="secondary" onPress={() => setResearch('backlinks')} />
          <Button title={text('plugins.seo.ui.aiMentions', 'AI mentions')} variant="secondary" onPress={() => setResearch('mentions')} />
        </Row>
      </ContentInset>
      {research === 'gap' ? <KeywordGapSheet key={site.id} domain={site.baseUrl} lists={lists}
        onClose={() => setResearch(null)} onSaved={retry} /> : null}
      {research === 'backlinks' ? <BrokenBacklinksSheet key={site.id} site={site}
        onClose={() => setResearch(null)} /> : null}
      {research === 'mentions' ? <AiMentionsSheet key={site.id} domain={site.baseUrl}
        onClose={() => setResearch(null)} /> : null}
      {tracking ? <>
        <KeywordTrackingPeriods source="gsc" result={tracking.gsc} />
        <KeywordTrackingPeriods source="bing" result={tracking.bing} />
      </> : null}
      <SeoSiteKeywords
        rows={siteKeywordRows(lists, site.baseUrl)}
        lists={lists.map((list) => list.name)}
        positions={positions}
        cannibalized={cannibalized}
        onAttach={() =>
          props.onAgent({
            skill: 'seo-growth',
            title: text('plugins.seo.ui.attachKeywordsTo', 'Attach keywords to {displayName}', { displayName: site.displayName }),
            prompt: `Use the seo-growth skill to attach an Account keyword list to ${site.displayName} with seo_keywords_save. Pass listId, siteId ${JSON.stringify(site.id)}, and targets for this site.`,
          })
        }
        onOpenLibrary={() =>
          void host.openSurface(growthView, { view: 'keywords' }).catch(() => undefined)
        }
        onInspect={props.onInspect}
      />
    </Stack>
  );
}
