/**
 * The Account Keywords library reads lists through SEO Actions and attachments from the shared Site inventory.
 * Search & add with AI starts an agent Session that saves through `seo/keywords/save`. Undo uses the same Action.
 */
import * as React from 'react';
import {
  Button,
  ErrorState,
  FlowSheet,
  LoadingState,
  ModalCardFooterActions,
  Stack,
  TextField,
  useExecutePluginAction,
  usePluginHostApi,
  usePluginSurfaceActivity,
} from '@happier-dev/plugin-ui';
import type { Site } from '../sites.js';
import { keywordAdditionTermPrefix } from '../keywordAdditionIdentity.js';
import { dataForSeoKeywordIdeasRef } from '@happier-dev/seo-protocol/v1';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import { SeoKeywordLibrary, SeoSiteKeywords, type SeoPaidResearch } from './Keywords.js';
import { KeywordGapSheet } from './KeywordGapSheet.js';
import { BrokenBacklinksSheet } from './BrokenBacklinksSheet.js';
import {
  libraryRows,
  normalizeKeyword,
  siteKeywordRows,
  type SeoKeywordList,
} from './keywordModel.js';
import { useSeoSites } from './siteReads.js';
import { errorCode, errorMessage, useSeoRead } from './useSeoRead.js';

const action = (localId: string) => ({ pluginId: SEO_PLUGIN_ID, localId });
const growthView = { pluginId: SEO_PLUGIN_ID, localId: 'growth' };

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
  const { value: siteInventory, refresh: refreshSites } = useSeoSites();
  const wasActive = React.useRef(active);
  React.useEffect(() => {
    if (active && !wasActive.current && addition) retry();
    wasActive.current = active;
  }, [active, addition, retry]);
  const [discovery] = useSeoRead(
    signal => host.executeAction('action.spec.get', {
      id: `${dataForSeoKeywordIdeasRef.pluginId}/actions/${dataForSeoKeywordIdeasRef.localId}`,
      includeOutputSchema: false,
    }, { signal }),
    [host],
  );
  const research: SeoPaidResearch = discovery.kind === 'ready'
    ? { kind: 'ready', estimate: null }
    : discovery.kind === 'loading' ? { kind: 'checking' } : { kind: 'missing' };

  const siteError = siteInventory.value === undefined ? siteInventory.error : undefined;
  const failure = read.kind === 'failed' ? read : siteError
    ? { code: errorCode(siteError), message: errorMessage(siteError) }
    : null;
  if (failure) {
    return (
      <ErrorState
        title="Keyword lists could not be read"
        description={failure.message}
        details={failure.code}
        retryLabel="Retry"
        onRetry={() => {
          if (read.kind === 'failed') retry();
          if (siteError) void refreshSites();
        }}
      />
    );
  }
  if (read.kind !== 'ready' || siteInventory.value === undefined)
    return <LoadingState title="Reading keyword lists" rows={4} />;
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
          sessionName: 'New keyword list',
          prompt:
            'Use the seo-growth skill to create a reusable keyword list with seo_keywords_save from our Search Console queries.',
        })
      }
      onOpenSite={(siteId) =>
        void host.openSurface(growthView, { siteId }).catch(() => undefined)
      }
      onAttach={() =>
        void host.openNewSession({
          sessionName: `Attach ${selected?.name ?? 'a keyword list'}`,
          prompt: `Use the seo-growth skill to attach the keyword list "${selected?.name ?? ''}" to a site with seo_keywords_save, setting each term's target page for that site only.`,
        })
      }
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
                  sessionName: `Add keywords to ${selected.name}`,
                  prompt: `Use the seo-growth skill to research keywords for: ${prompt.trim()}. Propose them for review. Then call seo_keywords_save with listId ${selected.id}, operation ${JSON.stringify({ kind: 'append', id })}, and only the approved new terms. Any paid research asks first.`,
                });
              },
              added,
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
              onConnectResearch: () =>
                void host.openNewSession({
                  sessionName: 'Connect DataForSEO',
                  prompt:
                    'Help me connect my DataForSEO account to Happier for keyword volume and difficulty.',
                }),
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
  const [name, setName] = React.useState('');
  const [keywords, setKeywords] = React.useState('');
  const { execute, execution } = useExecutePluginAction(action(SEO_ACTION_IDS.keywordsSave));
  const terms = [...new Set(keywords.split(/\r?\n/u).map(keyword => keyword.trim()).filter(Boolean))];
  const pending = execution.status === 'pending';
  const failure = execution.status === 'error' || execution.status === 'outcomeUnknown' ? execution.message : undefined;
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
    <FlowSheet open title="New keyword list" onOpenChange={open => { if (!open && !pending) onCancel(); }}
      footer={
        <ModalCardFooterActions cancel={{ onPress: onCancel, disabled: pending }} note={failure} noteTone="danger">
          <Button title="Save list" onPress={submit} busy={pending} disabled={!canSave} />
        </ModalCardFooterActions>
      }>
      <Stack gap="medium">
        <TextField label="List name" value={name} onChange={setName} required />
        <TextField label="Keywords" placeholder="One keyword per line" value={keywords} onChange={setKeywords}
          multiline autoCapitalize="none" autoCorrect={false} required />
      </Stack>
    </FlowSheet>
  );
}

/** Match the straight quotes emitted by the keyword cannibalization owner. */
const CANNIBAL_KEYWORD = /"([^"]+)"/;

/**
 * A site's Keywords tab as mounted: the lists attached to this site (with this site's target pages) from
 * `seo/keywords/list`, Google positions from the Search Console report the page already read, Bing positions from
 * `seo/search/report` when a Bing property is set, and competing pages from the audit's cannibalization findings.
 */
export function SeoSiteKeywordsSurface(
  props: Readonly<{
    site: Site;
    report: Readonly<{ queries: readonly Readonly<{ key: string; position: number }>[] }> | null;
    findings: readonly Readonly<{ code: string; message: string; urls: readonly string[] }>[];
    onInspect: (url: string) => void;
    onAgent: (intent: Readonly<{ skill: string; title: string; prompt: string }>) => void;
  }>,
) {
  const { site } = props;
  const host = usePluginHostApi();
  const [research, setResearch] = React.useState<'gap' | 'backlinks' | null>(null);
  const [read, retry] = useSeoRead(
    (signal) =>
      host.executeAction(action(SEO_ACTION_IDS.keywordsList), { siteId: site.id } as never, {
        signal,
      }) as Promise<Page<SeoKeywordList>>,
    [host, site.id],
  );
  const [bingRead] = useSeoRead(
    site.bingProperty
      ? (signal) =>
          host.executeAction(
            action(SEO_ACTION_IDS.searchReport),
            { siteId: site.id, source: 'bing' } as never,
            { signal },
          ) as Promise<{
            dimensions: readonly { dimension: string; key: string; position: number | null; windowEnd: string | null }[];
          }>
      : null,
    [host, site.id, site.bingProperty],
  );
  if (read.kind === 'loading') return <LoadingState title="Reading keywords" rows={4} />;
  if (read.kind === 'failed') {
    return (
      <ErrorState
        title="Keywords could not be read"
        description={read.message}
        details={read.code}
        retryLabel="Retry"
        onRetry={retry}
      />
    );
  }
  const lists = read.value.items;
  const google = new Map(
    (props.report?.queries ?? []).map((row) => [normalizeKeyword(row.key), row.position]),
  );
  const bingRows =
    bingRead.kind === 'ready'
      ? bingRead.value.dimensions.filter((row) => row.dimension === 'query')
      : [];
  const latestBingWindow = bingRows.reduce<string>(
    (latest, row) => (row.windowEnd && row.windowEnd > latest ? row.windowEnd : latest),
    '',
  );
  const bing = new Map(
    bingRows
      .filter((row) => (row.windowEnd ?? '') === latestBingWindow)
      .map((row) => [normalizeKeyword(row.key), row.position]),
  );
  const competing = new Map(
    props.findings.flatMap((finding) => {
      const keyword =
        finding.code === 'gsc_keyword_cannibalization'
          ? CANNIBAL_KEYWORD.exec(finding.message)?.[1]
          : undefined;
      return keyword ? [[normalizeKeyword(keyword), finding.urls.length] as const] : [];
    }),
  );
  const terms = lists.flatMap((list) => list.terms);
  const positions = Object.fromEntries(
    terms.map((term) => {
      const key = normalizeKeyword(term.keyword);
      const googlePosition = google.get(key);
      const bingPosition = bing.get(key);
      return [
        term.id,
        {
          google: typeof googlePosition === 'number' ? googlePosition.toFixed(1) : '—',
          bing: typeof bingPosition === 'number' ? bingPosition.toFixed(1) : '—',
        },
      ];
    }),
  );
  const cannibalized = new Map(
    terms.flatMap((term) => {
      const count = competing.get(normalizeKeyword(term.keyword));
      return count ? [[term.id, count] as const] : [];
    }),
  );

  return (
    <Stack gap="medium">
      <Button title="Competitor keyword gap" variant="secondary" onPress={() => setResearch('gap')} />
      <Button title="Broken backlinks" variant="secondary" onPress={() => setResearch('backlinks')} />
      {research === 'gap' ? <KeywordGapSheet key={site.id} domain={site.baseUrl} lists={lists}
        onClose={() => setResearch(null)} onSaved={retry} /> : null}
      {research === 'backlinks' ? <BrokenBacklinksSheet key={site.id} site={site}
        onClose={() => setResearch(null)} /> : null}
      <SeoSiteKeywords
        rows={siteKeywordRows(lists, site.baseUrl)}
        lists={lists.map((list) => list.name)}
        positions={positions}
        cannibalized={cannibalized}
        onAttach={() =>
          props.onAgent({
            skill: 'seo-growth',
            title: `Attach keywords to ${site.displayName}`,
            prompt: `Use the seo-growth skill to attach a keyword list from the Account library to ${site.displayName} with seo_keywords_save, setting each term's target page for this site only.`,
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
