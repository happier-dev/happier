/**
 * Keywords: the Account-wide library (lists, what each is attached to, its terms with cluster, priority and source),
 * the site's attached lists with this site's target pages, and Search & add keywords with AI, whose result can be
 * undone exactly. Typed props only; the surfaces read and write through `seo/keywords/list|save`.
 */
import { SECTION_AIR, SECTION_INSET } from './parts.js';
import { useSeoWords } from './useSeoWords.js';
import * as React from 'react';
import {
  Badge,
  Button,
  Action,
  ContentInset,
  Item,
  ItemGroup,
  PageHeader,
  Row,
  Stack,
  Text,
  TextField,
  useExecutePluginAction,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  keywordSourceNames,
  aiAdditionLine,
  attachmentLine,
  priorityWord,
  type SeoKeywordList,
  type SeoKeywordTerm,
  type SeoLibraryRow,
  type SeoSiteKeywordRow,
} from './keywordModel.js';
import { DataForSeoAccountPicker } from './DataForSeoAccountPicker.js';
import type { SeoFailure } from './useSeoRead.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';

/** Paid research is the person's own DataForSEO account; its cost is said before anything runs. */
export type SeoPaidResearch =
  | Readonly<{ kind: 'ready'; estimate: string | null }>
  | Readonly<{ kind: 'checking' }>
  | Readonly<{ kind: 'missing' }>;

export type SeoAiAddProps = Readonly<{
  list: SeoKeywordList;
  research: SeoPaidResearch;
  prompt: string;
  onPromptChange: (value: string) => void;
  onSearch: () => void;
  /** What the last add inserted; null before an add finishes. */
  addition: Readonly<{ id: string; terms: readonly SeoKeywordTerm[] }> | null;
  onUndoSettled: (id: string, succeeded: boolean) => void;
  onResearchConnected: () => void;
}>;

export function SeoKeywordAiAdd(props: SeoAiAddProps) {
  const text = usePluginTranslation();
  const { research } = props;
  const [failure, setFailure] = React.useState<SeoFailure | null>(null);
  return (
    <ItemGroup
      title={text('plugins.seo.ui.searchAddKeywordsWithAi', 'Search & add keywords with AI')}
      description={text('plugins.seo.ui.yourAgentSearchesClustersAnd', 'Your agent searches, clusters and adds to {name}. You review each term before it stays.', { name: props.list.name })}
      testID="seo-keywords-ai"
    >
      <ContentInset>
        <Stack gap="medium" style={SECTION_AIR}>
          <TextField
            label={text('plugins.seo.ui.whatToLookFor', 'What to look for')}
            value={props.prompt}
            onChange={props.onPromptChange}
            placeholder={text('plugins.seo.ui.findLowDifficultyTermsFor', 'Find low-difficulty terms for /pricing')}
          />
          <Text
            variant="meta"
            tone="secondary"
            testID="seo-keywords-ai-cost"
            value={
              research.kind === 'ready'
                ? research.estimate
                  ? text('plugins.seo.ui.aboutASearchFromThe', 'About {price} a search from the selected DataForSEO account. Happier asks you before it runs.', { price: research.estimate })
                  : text('plugins.seo.ui.eachSearchUsesCreditsFrom', 'Each search uses credits from the selected DataForSEO account. Happier asks you before it runs.')
                : research.kind === 'checking'
                  ? text('plugins.seo.ui.checkingDataforseoAvailability', 'Checking DataForSEO availability…')
                  : text('plugins.seo.ui.searchConsoleAndBingTerms', 'Search Console and Bing terms are free. Volume and difficulty need your DataForSEO account.')
            }
          />
          <Row gap="small" align="center">
            {research.kind === 'missing' ? (
              <DataForSeoAccountPicker accountId="" disabled={false} onSelect={props.onResearchConnected} onFailure={setFailure} />
            ) : null}
            <Stack grow />
            <Button
              title={text('plugins.seo.ui.searchAdd', 'Search & add')}
              disabled={!props.prompt.trim()}
              onPress={props.onSearch}
              testID="seo-keywords-ai-search"
            />
          </Row>
          {failure ? <Action.Failure layout="centered" execution={failure} /> : null}
          {props.addition ? (
            <KeywordAddition key={props.addition.id} addition={props.addition} list={props.list} onSettled={props.onUndoSettled} />
          ) : null}
        </Stack>
      </ContentInset>
    </ItemGroup>
  );
}

function KeywordAddition(props: Readonly<{
  addition: NonNullable<SeoAiAddProps['addition']>;
  list: SeoKeywordList;
  onSettled: SeoAiAddProps['onUndoSettled'];
}>) {
  const text = usePluginTranslation();
  const undo = useExecutePluginAction({ pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.keywordsSave });
  const { id, terms } = props.addition;
  const failure = undo.execution.status === 'error' || undo.execution.status === 'outcomeUnknown' ? undo.execution : null;
  return (
    <>
      <Row gap="medium" align="center" testID="seo-keywords-ai-result">
        <Stack grow gap="none">
          <Text variant="label" value={aiAdditionLine(terms)} />
          <Text
            variant="meta"
            tone="secondary"
            value={text('plugins.seo.ui.savedToAsAgentSourced', 'Saved to {name} as Agent-sourced. Undo removes exactly these.', { name: props.list.name })}
          />
        </Stack>
        <Button
          title={text('plugins.seo.ui.undo', 'Undo')}
          variant="secondary"
          size="small"
          busy={undo.execution.status === 'pending'}
          disabled={terms.length === 0}
          onPress={async () => {
            const result = await undo.execute({ listId: props.list.id, operation: { kind: 'undo', id } });
            if (result.status !== 'pending') props.onSettled(id, result.status === 'success');
          }}
        />
      </Row>
      {failure ? <Action.Failure execution={failure} /> : null}
    </>
  );
}

function TermRow(props: Readonly<{ term: SeoKeywordTerm }>) {
  const words = useSeoWords();
  const { text } = words;
  const { term } = props;
  return (
    <Item
      title={term.keyword}
      subtitle={[term.cluster, priorityWord(term.priority, words), term.notes]
        .filter(Boolean)
        .join(' · ')}
      detail={keywordSourceNames(text)[term.source]}
    />
  );
}

export type SeoKeywordLibraryProps = Readonly<{
  rows: readonly SeoLibraryRow[];
  selectedId: string | null;
  onSelect: (listId: string) => void;
  onNewList: () => void;
  onCreateWithAgent: () => void;
  onOpenSite: (siteId: string) => void;
  onAttach: () => void;
  aiAdd: SeoAiAddProps | null;
}>;

/** The Account library: every list, what it is attached to, and the selected list's words. */
export function SeoKeywordLibrary(props: SeoKeywordLibraryProps) {
  const text = usePluginTranslation();
  const selected =
    props.rows.find((row) => row.list.id === props.selectedId) ??
    props.rows[0] ??
    null;
  return (
    <Stack gap="large" testID="seo-keyword-library">
      <PageHeader
        title={text('plugins.seo.ui.keywords', 'Keywords')}
        description={text('plugins.seo.ui.oneLibraryOfTheWords', 'One library of the words your audience uses. Attach a list to a site; each site keeps its own target pages.')}
        actions={<Row gap="small" wrap>
          <Button title={text('plugins.seo.ui.newList', 'New list')} onPress={props.onNewList} />
          <Button title={text('plugins.seo.ui.buildAListWithAgent', 'Build a list with agent')} variant="secondary" onPress={props.onCreateWithAgent} />
        </Row>}
      />
      {props.rows.length === 0 ? (
        <ItemGroup
          title={text('plugins.seo.ui.lists', 'Lists')}
          description={text('plugins.seo.ui.startAListByHand', 'Start a list by hand, or let your agent build one from your Search Console queries.')}
        >
          <Stack style={SECTION_INSET}>
            <Text variant="meta" tone="secondary" value={text('plugins.seo.ui.noListsYet', 'No lists yet.')} />
          </Stack>
        </ItemGroup>
      ) : (
        <ItemGroup title={text('plugins.seo.ui.lists', 'Lists')}>
          {props.rows.map((row) => (
            <Item
              key={row.list.id}
              title={row.list.name}
              subtitle={
                row.attachments.length
                  ? row.attachments.map((entry) => entry.name).join(' · ')
                  : text('plugins.seo.ui.notAttachedYet', 'Not attached yet')
              }
              detail={String(row.list.terms.length)}
              selected={row.list.id === selected?.list.id}
              accessibilityRole="option"
              onPress={() => props.onSelect(row.list.id)}
            />
          ))}
        </ItemGroup>
      )}
      {selected ? (
        <Stack gap="large" testID="seo-keyword-list-detail">
          <ItemGroup
            title={text('plugins.seo.ui.attachedTo', 'Attached to')}
            description={text('plugins.seo.ui.eachPlaceReadsTheSame', 'Each place reads the same words. Target pages are set per site, so two sites can aim one word at different pages.')}
          >
            {selected.attachments.map((attachment) => (
              <Item
                key={attachment.id}
                title={attachment.name}
                subtitle={attachmentLine(attachment)}
                onPress={() => props.onOpenSite(attachment.id)}
                showChevron
              />
            ))}
            <Item
              title={text('plugins.seo.ui.attachToASite', 'Attach to a site...')}
              onPress={props.onAttach}
              showChevron
            />
          </ItemGroup>
          <ItemGroup
            title={text('plugins.seo.ui.keywords3', 'Keywords · {count}', { count: selected.list.terms.length })}
            description={text('plugins.seo.ui.positionsClicksAndTargetPages', 'Positions, clicks and target pages belong to each site, never to the list.')}
          >
            {selected.list.terms.map((term) => (
              <TermRow key={term.id} term={term} />
            ))}
          </ItemGroup>
          {props.aiAdd ? <SeoKeywordAiAdd {...props.aiAdd} /> : null}
        </Stack>
      ) : null}
    </Stack>
  );
}

export type SeoSiteKeywordsProps = Readonly<{
  rows: readonly SeoSiteKeywordRow[];
  lists: readonly string[];
  positions: ReadonlyMap<string, Readonly<{ google?: string; bing?: string }>>;
  /** Terms whose impressions split across several of this site's pages, with how many pages compete. */
  cannibalized: ReadonlyMap<string, number>;
  onAttach: () => void;
  onOpenLibrary: () => void;
  onInspect: (url: string) => void;
}>;

/** A site's attached lists: one row per word with this site's target page, positions and on-page evidence. */
export function SeoSiteKeywords(props: SeoSiteKeywordsProps) {
  const text = usePluginTranslation();
  const unassigned = props.rows.filter(
    (row) => row.target.kind === 'unassigned',
  ).length;
  return (
    <Stack gap="large" testID="seo-site-keywords">
      <ContentInset>
        <Row gap="small" align="center" wrap>
          <Text
            variant="meta"
            tone="secondary"
            value={
              props.lists.length
                ? text('plugins.seo.ui.attached', 'Attached: {lists}', { lists: props.lists.join(', ') })
                : text('plugins.seo.ui.noListAttachedToThis', 'No list attached to this site yet.')
            }
          />
          <Stack grow />
          <Button
            title={text('plugins.seo.ui.openInLibrary', 'Open in library')}
            variant="plain"
            size="small"
            onPress={props.onOpenLibrary}
          />
          <Button
            title={text('plugins.seo.ui.attachList', 'Attach list')}
            variant="secondary"
            size="small"
            onPress={props.onAttach}
          />
        </Row>
      </ContentInset>
      <ItemGroup
        title={text('plugins.seo.ui.targetPages', 'Target pages')}
        description={[text('plugins.seo.ui.assignOnePrimaryPagePer', "Assign one primary page per keyword cluster so your pages don't compete."),
          unassigned ? text('plugins.seo.ui.unassigned', '{count} unassigned.', { count: unassigned }) : null].filter(Boolean).join(' ')}
      >
        {props.rows.map((row) => {
          const position = props.positions.get(row.term.keyword);
          return (
            <Item
              key={`${row.list}:${row.term.id}`}
              title={row.term.keyword}
              subtitle={[
                row.target.kind === 'page' ? row.target.path : text('plugins.seo.ui.unassigned2', 'Unassigned'),
                position?.google ? `Google: ${position.google}` : null,
                position?.bing ? `Bing: ${position.bing}` : null,
              ].filter(Boolean).join('\n')}
              subtitleNumberOfLines={0}
              {...(props.cannibalized.get(row.term.keyword)
                ? {
                    accessory: (
                      <Badge tone="warning">{text('plugins.seo.ui.pagesCompete', '{count} pages compete', { count: props.cannibalized.get(row.term.keyword)! })}</Badge>
                    ),
                  }
                : {})}
              {...(row.term.targetUrl
                ? {
                    onPress: () => props.onInspect(row.term.targetUrl!),
                    showChevron: true,
                  }
                : {})}
            />
          );
        })}
      </ItemGroup>
    </Stack>
  );
}
