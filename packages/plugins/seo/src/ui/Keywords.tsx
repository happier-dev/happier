/**
 * Keywords: the Account-wide library (lists, what each is attached to, its terms with cluster, priority and source),
 * the site's attached lists with this site's target pages, and Search & add keywords with AI, whose result can be
 * undone exactly. Typed props only; the surfaces read and write through `seo/keywords/list|save`.
 */
import * as React from 'react';
import {
  Badge,
  Button,
  Item,
  ItemGroup,
  PageHeader,
  Row,
  Stack,
  Text,
  TextField,
} from '@happier-dev/plugin-ui';
import {
  KEYWORD_SOURCE_NAMES,
  aiAdditionLine,
  attachmentLine,
  priorityWord,
  type SeoKeywordList,
  type SeoKeywordTerm,
  type SeoLibraryRow,
  type SeoSiteKeywordRow,
} from './keywordModel.js';
import { SOURCE_SETUP } from './sources.js';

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
  added: readonly SeoKeywordTerm[] | null;
  onUndo: () => void;
  undoing: boolean;
  onConnectResearch: () => void;
}>;

export function SeoKeywordAiAdd(props: SeoAiAddProps) {
  const { research } = props;
  return (
    <ItemGroup
      title="Search & add keywords with AI"
      description={`Your agent searches, clusters and adds to ${props.list.name}. You review each term before it stays.`}
      testID="seo-keywords-ai"
    >
      <TextField
        label="What to look for"
        value={props.prompt}
        onChange={props.onPromptChange}
        placeholder="Find low-difficulty terms for /pricing"
      />
      <Text
        variant="meta"
        tone="secondary"
        testID="seo-keywords-ai-cost"
        value={
          research.kind === 'ready'
            ? `${research.estimate ? `About ${research.estimate} a search` : 'Each search uses credits'} from the selected DataForSEO account. Happier asks you before it runs.`
            : research.kind === 'checking'
              ? 'Checking DataForSEO availability…'
              : 'Search Console and Bing terms are free. Volume and difficulty need your DataForSEO account.'
        }
      />
      <Row gap="small" align="center">
        {research.kind === 'missing' ? (
          <Button
            title={SOURCE_SETUP.dataforseo.action}
            variant="plain"
            size="small"
            onPress={props.onConnectResearch}
          />
        ) : null}
        <Stack grow />
        <Button
          title="Search & add"
          disabled={!props.prompt.trim()}
          onPress={props.onSearch}
          testID="seo-keywords-ai-search"
        />
      </Row>
      {props.added ? (
        <Row gap="medium" align="center" testID="seo-keywords-ai-result">
          <Stack grow gap="none">
            <Text variant="label" value={aiAdditionLine(props.added)} />
            <Text
              variant="meta"
              tone="secondary"
              value={`Saved to ${props.list.name} as Agent-sourced. Undo removes exactly these.`}
            />
          </Stack>
          <Button
            title="Undo"
            variant="secondary"
            size="small"
            busy={props.undoing}
            disabled={props.added.length === 0}
            onPress={props.onUndo}
          />
        </Row>
      ) : null}
    </ItemGroup>
  );
}

function TermRow(props: Readonly<{ term: SeoKeywordTerm }>) {
  const { term } = props;
  return (
    <Item
      title={term.keyword}
      subtitle={[term.cluster, priorityWord(term.priority), term.notes]
        .filter(Boolean)
        .join(' · ')}
      detail={KEYWORD_SOURCE_NAMES[term.source]}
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
  const selected =
    props.rows.find((row) => row.list.id === props.selectedId) ??
    props.rows[0] ??
    null;
  return (
    <Stack gap="large" testID="seo-keyword-library">
      <PageHeader
        title="Keywords"
        description="One library of the words your audience uses. Attach a list to a site; each site keeps its own target pages."
        actions={<Row gap="small" wrap>
          <Button title="New list" onPress={props.onNewList} />
          <Button title="Build a list with agent" variant="secondary" onPress={props.onCreateWithAgent} />
        </Row>}
      />
      {props.rows.length === 0 ? (
        <ItemGroup
          title="Lists"
          description="Start a list by hand, or let your agent build one from your Search Console queries."
        >
          <Text variant="meta" tone="secondary" value="No lists yet." />
        </ItemGroup>
      ) : (
        <ItemGroup title="Lists">
          {props.rows.map((row) => (
            <Item
              key={row.list.id}
              title={row.list.name}
              subtitle={
                row.attachments.length
                  ? row.attachments.map((entry) => entry.name).join(' · ')
                  : 'Not attached yet'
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
            title="Attached to"
            description="Each place reads the same words. Target pages are set per site, so two sites can aim one word at different pages."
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
              title="Attach to a site..."
              onPress={props.onAttach}
              showChevron
            />
          </ItemGroup>
          <ItemGroup
            title={`Keywords · ${selected.list.terms.length}`}
            description="Positions, clicks and target pages belong to each site, never to the list."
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
  /** Positions read from Search Console and Bing; a source that is not connected is a dash, never 0. */
  positions: Readonly<
    Record<string, Readonly<{ google: string; bing: string }>>
  >;
  /** Terms whose impressions split across several of this site's pages, with how many pages compete. */
  cannibalized: ReadonlyMap<string, number>;
  onAttach: () => void;
  onOpenLibrary: () => void;
  onInspect: (url: string) => void;
}>;

/** A site's attached lists: one row per word with this site's target page, positions and on-page evidence. */
export function SeoSiteKeywords(props: SeoSiteKeywordsProps) {
  const unassigned = props.rows.filter(
    (row) => row.target.kind === 'unassigned',
  ).length;
  return (
    <Stack gap="large" testID="seo-site-keywords">
      <Row gap="small" align="center">
        <Text
          variant="meta"
          tone="secondary"
          value={
            props.lists.length
              ? `Attached: ${props.lists.join(', ')}`
              : 'No list attached to this site yet.'
          }
        />
        <Stack grow />
        <Button
          title="Open in library"
          variant="plain"
          size="small"
          onPress={props.onOpenLibrary}
        />
        <Button
          title="Attach list"
          variant="secondary"
          size="small"
          onPress={props.onAttach}
        />
      </Row>
      <ItemGroup
        title="Target pages"
        description={`Assign one primary page per keyword cluster so your pages don't compete.${unassigned ? ` ${unassigned} unassigned.` : ''}`}
      >
        {props.rows.map((row) => {
          const position = props.positions[row.term.id];
          return (
            <Item
              key={`${row.list}:${row.term.id}`}
              title={row.term.keyword}
              subtitle={
                row.target.kind === 'page' ? row.target.path : 'Unassigned'
              }
              detail={`Google ${position?.google ?? '—'} · Bing ${position?.bing ?? '—'}`}
              {...(props.cannibalized.get(row.term.id)
                ? {
                    accessory: (
                      <Badge tone="warning">{`${props.cannibalized.get(row.term.id)} pages compete`}</Badge>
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
