/**
 * Growth: where search already sees the site but it could win more (queries close to page one, pages seen but rarely
 * clicked, pages live but never shown), then the playbooks the agent runs against it. Records are Collections;
 * filters are the Collection's tokens; sources are filter chips over one catalog, as Design's registry browser does.
 */
import * as React from 'react';
import {
  Badge,
  Button,
  Collection,
  DataTable,
  Icon,
  Item,
  ItemGroup,
  Row,
  Stack,
  Tabs,
  Text,
  useCollectionConditionEditorLabels,
  useHappierCollection,
  usePluginTheme,
  type CollectionAnatomy,
  type CollectionFilter,
  type CollectionField,
} from '@happier-dev/plugin-ui';
import type {
  SeoGrowth,
  SeoGrowthFilters,
  SeoPageRow,
  SeoQueryRow,
} from './model.js';
import { HappierFilterChip } from '@happier-dev/plugin-ui/components';

export type SeoGrowthSubtab = 'opportunities' | 'queries' | 'pages' | 'crawled' | 'referrals';
export type SeoPlaybook = Readonly<{
  id: string;
  itemId: string;
  sourceId: string;
  version?: string;
  skillId: string | null;
  title: string;
  description: string;
  sourceTitle: string;
}>;
export type SeoPlaybooksProps = Readonly<{
  siteName: string;
  /** The shared marketing context file, once drafted. */
  context: Readonly<{ path: string; where: string }> | null;
  sources: readonly Readonly<{ id: string; title: string; count: number }>[];
  total: number;
  source: string | null;
  onSourceChange: (source: string | null) => void;
  search: string;
  onSearchChange: (value: string) => void;
  items: readonly SeoPlaybook[];
  loading: boolean;
  feedback?: React.ReactNode;
  installing: string | null;
  addingUrl: boolean;
  onRun: (item: SeoPlaybook) => void;
  onInstall: (item: SeoPlaybook) => void;
  onAddUrl: () => void;
  onEditContext: () => void;
}>;
export type SeoGrowthProps = Readonly<{
  tab: SeoGrowthSubtab;
  onTabChange: (tab: SeoGrowthSubtab) => void;
  search: string;
  onSearchChange: (value: string) => void;
  filters: SeoGrowthFilters;
  onFiltersChange: (filters: SeoGrowthFilters) => void;
  view: SeoGrowth | null;
  reportFeedback?: React.ReactNode;
  /** The plugin that supplies search volume and difficulty, when one is enabled ("DataForSEO"). */
  keywordSource: string | null;
  onReadKeyword?: (query: string) => void;
  keywordBusy?: boolean;
  keywordFeedback?: React.ReactNode;
  queries: readonly SeoQueryRow[];
  searchPages: readonly SeoPageRow[];
  crawledPages: readonly SeoPageRow[] | null;
  crawlPagesFeedback?: React.ReactNode;
  onOptimize: (row: SeoQueryRow) => void;
  onOpenPage: (id: string) => void;
  playbooks: SeoPlaybooksProps;
  /** Where visits come from (search, AI answers, social); the tab is left out when not supplied. */
  referrals?: React.ReactNode;
}>;

const IMPRESSIONS_FLOOR = 1_000;
const EASY_DIFFICULTY = 40;
const FIELD = {
  position: 'position',
  impressions: 'impressions',
  difficulty: 'difficulty',
} as const;

/** The query conditions as the Collection's filter: Position is the section's own definition, so it stays. */
function useQueryFilter(
  filters: SeoGrowthFilters,
  keywordMetrics: boolean,
  onChange: (next: SeoGrowthFilters) => void,
): CollectionFilter {
  const labels = useCollectionConditionEditorLabels();
  return React.useMemo(() => {
    const field = (id: string, label: string, value: string) => ({
      id,
      label,
      kind: 'set' as const,
      operators: ['is' as const],
      valueOptions: [{ value, label: value }],
    });
    const position = field(FIELD.position, 'Position', '4–20');
    const impressions = field(FIELD.impressions, 'Impressions', 'Over 1,000');
    const difficulty = field(
      FIELD.difficulty,
      'Difficulty',
      `Easy, under ${EASY_DIFFICULTY}`,
    );
    const row = (f: typeof position, on: boolean) =>
      on
        ? [
            {
              id: JSON.stringify([f.id, 'is']),
              fieldId: f.id,
              field: f,
              operator: 'is' as const,
              values: [f.valueOptions[0]!.value],
              available: true,
            },
          ]
        : [];
    return {
      model: {
        rows: [
          ...row(position, true),
          ...row(impressions, filters.minImpressions !== null),
          ...row(difficulty, keywordMetrics && filters.maxDifficulty !== null),
        ],
        availableFields: [
          position,
          impressions,
          ...(keywordMetrics ? [difficulty] : []),
        ],
      },
      labels,
      lockedFieldIds: new Set([FIELD.position]),
      onChange: (edit) => {
        if (edit.type === 'clear')
          return onChange({ minImpressions: null, maxDifficulty: null });
        const fieldId =
          edit.type === 'remove'
            ? (JSON.parse(edit.rowId)[0] as string)
            : edit.condition.fieldId;
        const on = edit.type !== 'remove';
        if (fieldId === FIELD.impressions)
          onChange({
            ...filters,
            minImpressions: on ? IMPRESSIONS_FLOOR : null,
          });
        if (fieldId === FIELD.difficulty)
          onChange({ ...filters, maxDifficulty: on ? EASY_DIFFICULTY : null });
      },
    };
  }, [filters, keywordMetrics, labels, onChange]);
}

function DifficultyChips(props: Readonly<{ row: SeoQueryRow }>) {
  const { row } = props;
  if (row.volume === null && row.difficulty === null) return null;
  return (
    <Row gap="xsmall" align="center">
      {row.volume ? <Badge value={row.volume} tone="secondary" /> : null}
      {row.difficulty !== null ? (
        <Badge
          value={`KD ${row.difficulty}`}
          tone={row.difficulty >= 60 ? 'warning' : 'secondary'}
        />
      ) : null}
    </Row>
  );
}

type GrowthWithReport = SeoGrowthProps & { view: SeoGrowth };

function CloseToPageOne(props: GrowthWithReport) {
  const filter = useQueryFilter(
    props.filters,
    props.view.keywordMetrics,
    props.onFiltersChange,
  );
  const query = props.search.trim().toLowerCase();
  const items = React.useMemo(
    () =>
      props.view.closeToPageOne.filter(
        (row) => !query || row.query.toLowerCase().includes(query),
      ),
    [props.view.closeToPageOne, query],
  );
  const model = useHappierCollection({
    items,
    keyOf: (row) => row.id,
    openKey: null,
    onOpenChange: () => {},
  });
  const { onOptimize } = props;
  const anatomy = React.useMemo<CollectionAnatomy<SeoQueryRow>>(() => {
    const number = (
      key: 'position' | 'impressions' | 'clicks',
      title: string,
    ): CollectionField<SeoQueryRow> => ({
      key,
      title,
      minWidth: 88,
      priority: key === 'clicks' ? 1 : 2,
      align: 'end',
      render: (row) => <Text variant="body" value={row[key]} />,
    });
    return {
      glyph: () => null,
      title: (row) => row.query,
      fields: [
        number('position', 'Position'),
        number('impressions', 'Impressions'),
        number('clicks', 'Clicks'),
        ...(props.view.keywordMetrics
          ? [
              {
                key: 'volume',
                title: 'Search volume',
                minWidth: 140,
                priority: 0,
                render: (row: SeoQueryRow) => <DifficultyChips row={row} />,
              },
            ]
          : []),
      ],
      accessibilityLabel: (row) => `${row.query}, position ${row.position}`,
      columnTitles: { title: 'Query' },
    };
  }, [props.view.keywordMetrics]);
  const useRowActions = React.useCallback(
    (row: SeoQueryRow) => ({
      accessory: (
        <Row gap="small" wrap>
          {props.onReadKeyword && row.volume === null && row.difficulty === null ? (
            <Button title="Look up metrics" variant="plain" size="small"
              accessibilityLabel={`Look up keyword metrics for ${row.query}`}
              disabled={props.keywordBusy} onPress={() => props.onReadKeyword?.(row.query)} />
          ) : null}
          <Button
            title="Optimize with agent"
            variant="secondary"
            size="small"
            icon={<Icon name="generate" size="small" />}
            accessibilityLabel={`Optimize ${row.query} with agent`}
            onPress={() => onOptimize(row)}
          />
        </Row>
      ),
    }),
    [onOptimize, props.onReadKeyword, props.keywordBusy],
  );
  return (
    <Collection
      testID="seo-close-to-page-one"
      accessibilityLabel="Close to page one"
      model={model}
      anatomy={anatomy}
      presentation="table"
      detail="none"
      minListWidth={480}
      minDetailWidth={320}
      preferredListRatio={1}
      useRowActions={useRowActions}
      search={{
        label: `Search ${props.view.closeToPageOneTotal} queries`,
        placeholder: `Search ${props.view.closeToPageOneTotal} queries`,
        value: props.search,
        onValueChange: props.onSearchChange,
        conditions: filter,
      }}
      empty={<Text tone="secondary" value="No query matches these filters." />}
    />
  );
}

function PageList(
  props: Readonly<{
    title: string;
    description: string;
    rows: readonly SeoPageRow[];
    total?: number;
    onOpen: (id: string) => void;
  }>,
) {
  return (
    <ItemGroup
      title={props.title}
      description={props.description}
      {...(props.total !== undefined && props.total > props.rows.length
        ? {
            action: (
              <Text
                variant="meta"
                tone="secondary"
                value={`All ${props.total}`}
              />
            ),
          }
        : {})}
    >
      {props.rows.map((row) => (
        <Item
          key={row.id}
          title={row.path}
          identifier
          subtitle={row.detail}
          {...(row.fact
            ? {
                // The row's one measure trails the row (lab R3), never a third line under the path.
                accessory: (
                  <Text variant="meta" tone="secondary" value={row.fact} numberOfLines={1} />
                ),
              }
            : {})}
          showChevron
          onPress={() => props.onOpen(row.id)}
        />
      ))}
    </ItemGroup>
  );
}

function Opportunities(props: GrowthWithReport) {
  const { view } = props;
  return (
    <Stack gap="large">
      <Stack gap="small">
        <ItemGroup
          title="Close to page one"
          surface="none"
          description="Searches where you rank 4–20 and people already see you. A better title, intro or section usually moves these."
          {...(props.keywordSource
            ? {
                action: (
                  <Row gap="xsmall" align="center">
                    <Icon name="info" size="small" tone="secondary" />
                    <Text
                      variant="meta"
                      tone="secondary"
                      value={`Volume and difficulty from ${props.keywordSource}`}
                    />
                  </Row>
                ),
              }
            : {})}
        />
        <CloseToPageOne {...props} />
        {props.keywordFeedback}
      </Stack>
      <Row gap="large" align="flex-start" wrap>
        <Stack grow style={{ minWidth: 300, flexBasis: 0 }}>
          <PageList
            title="Seen but rarely clicked"
            onOpen={props.onOpenPage}
            rows={view.lowCtr}
            description={`Many impressions, CTR well under your ${view.siteCtr}. The title and snippet are the fix.`}
          />
        </Stack>
        <Stack grow style={{ minWidth: 300, flexBasis: 0 }}>
          <PageList
            title="Live but not found"
            onOpen={props.onOpenPage}
            rows={view.notFound}
            total={view.notFoundTotal}
            description="Indexable pages in your sitemap with no impressions in 28 days."
          />
        </Stack>
      </Row>
      <Playbooks {...props.playbooks} />
    </Stack>
  );
}

function SourceChip(
  props: Readonly<{
    title: string;
    count: number;
    selected: boolean;
    onPress: () => void;
  }>,
) {
  const theme = usePluginTheme();
  return (
    <HappierFilterChip
      gap={theme.spacing.xsmall}
      onPress={props.onPress}
      selected={props.selected}
      accessibilityLabel={`${props.title} ${props.count}`}
      style={{
        borderColor: theme.colors.divider,
        backgroundColor: props.selected ? theme.colors.control : 'transparent',
      }}
    >
      <Text
        variant="meta"
        tone="neutral"
        value={props.title}
      />
      <Text
        variant="meta"
        tone="secondary"
        value={String(props.count)}
      />
    </HappierFilterChip>
  );
}

function Playbooks(props: SeoPlaybooksProps) {
  const model = useHappierCollection({
    items: props.items,
    keyOf: (item) => item.id,
    openKey: null,
    onOpenChange: () => {},
  });
  const { onRun, onInstall } = props;
  const anatomy = React.useMemo<CollectionAnatomy<SeoPlaybook>>(
    () => ({
      glyph: () => <Icon name="book" tone="secondary" />,
      title: (item) => item.title,
      description: (item) => item.description,
      byline: (item) => (
        <Row gap="small" align="center">
          <Text variant="code" tone="muted" value={item.itemId} />
          <Text variant="meta" tone="secondary" value={item.sourceTitle} />
          {item.skillId ? (
            <Row gap="xsmall" align="center">
              <Icon name="check" size="small" tone="success" />
              <Text variant="meta" tone="secondary" value="Installed" />
            </Row>
          ) : null}
        </Row>
      ),
      action: (item) =>
        item.skillId ? (
          <Button
            title="Run with agent"
            variant="secondary"
            size="small"
            icon={<Icon name="generate" size="small" />}
            accessibilityLabel={`Run ${item.title} with agent`}
            onPress={() => onRun(item)}
          />
        ) : (
          <Button
            title="Install"
            variant="secondary"
            size="small"
            icon={<Icon name="add" size="small" />}
            accessibilityLabel={`Install ${item.title}`}
            busy={props.installing === item.id}
            disabled={props.loading || props.installing !== null}
            onPress={() => onInstall(item)}
          />
        ),
      accessibilityLabel: (item) =>
        `${item.title}, ${item.sourceTitle}${item.skillId ? ', installed' : ''}`,
      columnTitles: { title: 'Playbook' },
    }),
    [onInstall, onRun, props.installing, props.loading],
  );
  return (
    <Stack gap="small" testID="seo-playbooks">
      <ItemGroup
        title="Playbooks"
        surface="none"
        description={`Skills your agents run against ${props.siteName}, from the registries you trust. Each one reads your product context first.`}
      />
      <ItemGroup>
        {props.context ? (
          <Item
            title="Product context"
            subtitle={`${props.context.path} ${props.context.where}`}
            icon={<Icon name="file" tone="secondary" />}
            accessory={
              <Button
                title="Edit with agent"
                variant="secondary"
                size="small"
                icon={<Icon name="generate" size="small" />}
                onPress={props.onEditContext}
              />
            }
          />
        ) : (
          <Item
            title="Product context"
            subtitle="Draft .agents/product-marketing.md from your repository so every playbook starts from it."
            icon={<Icon name="file" tone="secondary" />}
            accessory={
              <Button
                title="Draft with agent"
                variant="secondary"
                size="small"
                icon={<Icon name="generate" size="small" />}
                onPress={props.onEditContext}
              />
            }
          />
        )}
      </ItemGroup>
      <Collection
        testID="seo-playbook-catalog"
        accessibilityLabel="Playbooks"
        model={model}
        anatomy={anatomy}
        loading={props.loading}
        presentation="list"
        detail="none"
        minListWidth={320}
        minDetailWidth={320}
        preferredListRatio={1}
        search={{
          label: `Search ${props.total} playbooks`,
          placeholder: `Search ${props.total} playbooks`,
          value: props.search,
          onValueChange: props.onSearchChange,
          width: 'fill',
        }}
        header={(slots) => (
          <Stack gap="small">
            <Row gap="small" align="center">
              <Stack grow>{slots.search}</Stack>
              <Button
                title="Add URL"
                variant="secondary"
                icon={<Icon name="link" size="small" />}
                busy={props.addingUrl}
                onPress={props.onAddUrl}
              />
            </Row>
            {props.feedback}
            <Row gap="xsmall" wrap>
              <SourceChip
                title="All"
                count={props.total}
                selected={props.source === null}
                onPress={() => props.onSourceChange(null)}
              />
              {props.sources.map((source) => (
                <SourceChip
                  key={source.id}
                  title={source.title}
                  count={source.count}
                  selected={props.source === source.id}
                  onPress={() => props.onSourceChange(source.id)}
                />
              ))}
            </Row>
          </Stack>
        )}
        empty={props.feedback ? null :
          <Text
            tone="secondary"
            value={
              props.search
                ? 'No playbooks match.'
                : 'No registry lists playbooks yet.'
            }
          />
        }
      />
    </Stack>
  );
}

function PagesTable(
  props: Readonly<{
    label: string;
    rows: readonly SeoPageRow[];
    columns: readonly [string, string];
  }>,
) {
  return (
    <DataTable
      label={props.label}
      columns={[
        { label: 'Page' },
        { label: props.columns[0] },
        { label: props.columns[1], priority: 'secondary' },
      ]}
      rows={props.rows.map((row) => [row.path, row.detail, row.fact])}
    />
  );
}

export function SeoGrowthTab(props: SeoGrowthProps) {
  return (
    <Tabs
      value={props.tab}
      onValueChange={(value) => props.onTabChange(value as SeoGrowthSubtab)}
      ariaLabel="Growth"
      layout="content"
    >
      <Tabs.Item value="opportunities" title="Opportunities">
        {props.view ? <Opportunities {...props} view={props.view} /> : props.reportFeedback}
      </Tabs.Item>
      <Tabs.Item value="queries" title="Queries">
        {props.reportFeedback ?? <DataTable
          label="Queries"
          columns={[
            { label: 'Query' },
            { label: 'Position' },
            { label: 'Impressions' },
            { label: 'Clicks', priority: 'secondary' },
            ...(props.keywordSource ? [{ label: 'Volume', priority: 'secondary' as const }, { label: 'Difficulty', priority: 'secondary' as const }] : []),
          ]}
          rows={props.queries.map((row) => [
            row.query,
            row.position,
            row.impressions,
            row.clicks,
            ...(props.keywordSource ? [row.volume ?? '—', row.difficulty ?? '—'] : []),
          ])}
        />}
      </Tabs.Item>
      <Tabs.Item value="pages" title="Search pages">
        {props.reportFeedback ?? <PagesTable
          label="Search pages"
          rows={props.searchPages}
          columns={['Impressions', 'CTR']}
        />}
      </Tabs.Item>
      <Tabs.Item value="crawled" title="Crawled pages">
        {props.crawledPages && <PagesTable
          label="Crawled pages"
          rows={props.crawledPages}
          columns={['Status', 'Title']}
        />}
        {props.crawlPagesFeedback}
      </Tabs.Item>
      {props.referrals !== undefined ? (
        <Tabs.Item value="referrals" title="Referrals">
          {props.referrals}
        </Tabs.Item>
      ) : null}
    </Tabs>
  );
}
