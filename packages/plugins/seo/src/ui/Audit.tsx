/**
 * Audit: scan the issues on the left, inspect one on the right (on a phone the issue is pushed as its own page).
 * The list and detail are the shared Collection; search, the filter funnel and its tokens are the Collection's own.
 * Deploy diff is the same discipline over one deploy's changes.
 */
import { useSeoWords } from './useSeoWords.js';
import { pagesText } from './model.js';
import * as React from 'react';
import { Image } from 'react-native';
import {
  Badge,
  Banner,
  Button,
  Collection,
  Columns,
  Column,
  ContentInset,
  DataTable,
  DetailsPaneFooter,
  HAPPIER_PAGE_METRICS,
  Icon,
  IconButton,
  Item,
  ItemGroup,
  Row,
  Select,
  Stack,
  Text,
  useCollectionConditionEditorLabels,
  useHappierCollection,
  usePluginTheme,
  type CollectionAnatomy,
  type CollectionFilter,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  HappierSocialCardPreview,
  HappierSocialThreadPreview,
  type HappierSocialNetwork,
} from '@happier-dev/plugin-ui/components';
import type {
  SeoBanner,
  SeoBot,
  SeoChangeRow,
  SeoIssue,
  SeoSeverity,
  SeoTagRow,
} from './model.js';
import { filterHeader, severityWord, SeverityDot, SeverityGlyph, SuccessDot } from './parts.js';

export type SeoAuditMode = 'audit' | 'diff';
export type SeoPageAction = 'open' | 'preview' | 'fix';
export type SeoIssueDetail = Readonly<{
  /** The same post shared today (bare link) and with the card the pages should send; social-card issues only. */
  share: Readonly<{
    /** The social account that would share it, when the Social plugin names one. */
    author?: Readonly<{ name: string; handle: string }>;
    text: string;
    card: Readonly<{ domain: string; title?: string; description?: string; imageUrl?: string }>;
  }> | null;
  tags: readonly SeoTagRow[] | null;
  pages: readonly Readonly<{
    url: string;
    path: string;
    reason: string;
    impressions: string | null;
  }>[];
  /** robots.txt as each AI crawler reads it; AI search issues only. */
  bots: readonly SeoBot[] | null;
}>;
export type SeoDeployDiffProps = Readonly<{
  deploy: string;
  comparedWith: string | null;
  banners: readonly SeoBanner[];
  rows: readonly SeoChangeRow[];
  /** "3 critical, 2 warnings, 14 pages added."; null when the diff has no page detail to count. */
  summary: string | null;
  impact?:
    | readonly Readonly<{
        path: string;
        before: string;
        after: string;
        change: string;
      }>[]
    | null;
  impactWindow?: string;
  provenance: string;
  onInvestigate?: () => void;
  onRecrawl: () => void;
}>;
export type SeoAuditProps = Readonly<{
  mode: SeoAuditMode;
  onModeChange: (mode: SeoAuditMode) => void;
  crawledLine: string | null;
  projectName: string | null;
  issues: readonly SeoIssue[];
  /** What stands in place of the list when it has no issue: a clean crawl, no crawl yet, or a read in progress. */
  noIssues: React.ReactNode;
  openIssueId: string | null;
  onOpenIssue: (id: string | null) => void;
  search: string;
  onSearchChange: (value: string) => void;
  severity: readonly SeoSeverity[] | null;
  onSeverityChange: (severity: readonly SeoSeverity[] | null) => void;
  detail: (issue: SeoIssue) => SeoIssueDetail;
  onFix: (issue: SeoIssue, pages: readonly string[]) => void;
  onPageAction: (action: SeoPageAction, url: string) => void;
  diff: SeoDeployDiffProps;
}>;

const SEVERITIES: readonly SeoSeverity[] = ['Critical', 'Warning', 'Info'];
const SEVERITY_FIELD = 'severity';
/** The one Severity condition, bound to the Collection's filter model (funnel, menu and token line). */
function useSeverityFilter(
  severity: readonly SeoSeverity[] | null,
  onChange: (next: readonly SeoSeverity[] | null) => void,
): CollectionFilter {
  const text = usePluginTranslation();
  const labels = useCollectionConditionEditorLabels();
  return React.useMemo(() => {
    const field = {
      id: SEVERITY_FIELD,
      label: text('plugins.seo.ui.severity', 'Severity'),
      kind: 'set' as const,
      operators: ['is' as const],
      valueOptions: SEVERITIES.map((value) => ({ value, label: severityWord(value, text) })),
    };
    const rows = severity?.length
      ? [
          {
            id: JSON.stringify([SEVERITY_FIELD, 'is']),
            fieldId: SEVERITY_FIELD,
            field,
            operator: 'is' as const,
            values: severity,
            available: true,
          },
        ]
      : [];
    return {
      model: { rows, availableFields: [field] },
      labels,
      onChange: (edit) => {
        if (edit.type === 'clear' || edit.type === 'remove')
          return onChange(null);
        const values = edit.condition.values.filter(
          (value): value is SeoSeverity =>
            SEVERITIES.includes(value as SeoSeverity),
        );
        onChange(values.length ? values : null);
      },
    };
  }, [labels, onChange, severity, text]);
}

function SourceToken(props: Readonly<{ source: string }>) {
  return <Badge value={props.source} tone="secondary" />;
}

function SharePreview(
  props: Readonly<{
    share: NonNullable<SeoIssueDetail['share']>;
    pages: number;
  }>,
) {
  const text = usePluginTranslation();
  const theme = usePluginTheme();
  const [network, setNetwork] = React.useState<HappierSocialNetwork>('x');
  const { share } = props;
  const post = (form: 'bare' | 'rich') => (
    <HappierSocialThreadPreview
      theme={theme}
      {...(share.author ? { author: share.author } : {})}
      parts={[
        {
          text: share.text,
          card: (
            <HappierSocialCardPreview
              theme={theme}
              card={{
                ...share.card,
                ...(share.card.imageUrl ? { image: <Image source={{ uri: share.card.imageUrl }}
                  style={{ width: '100%', height: '100%' }} accessibilityLabel={text('plugins.seo.ui.pageShareImage', 'Page share image')} /> } : {}),
              }}
              form={form}
              network={network}
            />
          ),
        },
      ]}
    />
  );
  return (
    <ItemGroup
      title={text('plugins.seo.ui.howAShareLooks', 'How a share looks')}
      surface="none"
      description={share.author ? text('plugins.seo.ui.theSamePostFromLinking', 'The same post from {handle}, linking a page that sends no card.', { handle: share.author.handle }) : text('plugins.seo.ui.theSamePostLinkingA', 'The same post, linking a page that sends no card.')}
      action={
        <Select
          label={text('plugins.seo.ui.network', 'Network')}
          presentation="segmented"
          value={network}
          onChange={(value) => setNetwork(value as HappierSocialNetwork)}
          options={[
            { value: 'x', label: 'X' },
            { value: 'linkedin', label: 'LinkedIn' },
            { value: 'bluesky', label: 'Bluesky' },
          ]}
        />
      }
    >
      <Columns columns={2} minColumnWidth={260}>
        <Column>
          <Stack gap="small">
            <Row gap="xsmall" align="center">
              <SeverityDot severity="Warning" />
              <Text variant="meta" emphasis="semiBold" value={text('plugins.seo.ui.today', 'Today')} />
              <Text variant="meta" tone="secondary" value={text('plugins.seo.ui.aBareLink', 'A bare link')} />
            </Row>
            {post('bare')}
          </Stack>
        </Column>
        <Column>
          <Stack gap="small">
            <Row gap="xsmall" align="center">
              <SuccessDot />
              <Text
                variant="meta"
                emphasis="semiBold"
                value={text('plugins.seo.ui.withASocialCard', 'With a social card')}
              />
              <Text variant="meta" tone="secondary" value="1200 × 630" />
            </Row>
            {post('rich')}
          </Stack>
        </Column>
      </Columns>
    </ItemGroup>
  );
}

function IssueDetailBody(
  props: Readonly<{
    issue: SeoIssue;
    detail: SeoIssueDetail;
    projectName: string | null;
    onFix: SeoAuditProps['onFix'];
    onPageAction: SeoAuditProps['onPageAction'];
  }>,
) {
  const text = usePluginTranslation();
  const { issue, detail } = props;
  return (
    <Stack gap="large" testID="seo-issue-detail" style={{ paddingBottom: HAPPIER_PAGE_METRICS.groupSeparatorGapPx }}>
      {issue.reason ? <Text variant="body" tone="secondary" value={issue.reason} /> : null}
      {detail.share ? (
        <SharePreview share={detail.share} pages={issue.pages.length} />
      ) : null}
      {detail.tags ? (
        <ItemGroup title={text('plugins.seo.ui.whatThePagesSend', 'What the pages send')} surface="none">
          <DataTable
            label={text('plugins.seo.ui.whatThePagesSend', 'What the pages send')}
            columns={[
              { label: text('plugins.seo.ui.tag', 'Tag') },
              { label: text('plugins.seo.ui.state', 'State') },
              { label: text('plugins.seo.ui.pages', 'Pages'), priority: 'secondary' },
            ]}
            rows={detail.tags.map((row) => [row.tag, row.reading, row.count])}
          />
        </ItemGroup>
      ) : null}
      {detail.bots ? (
        <ItemGroup
          title={text('plugins.seo.ui.crawlersInRobotsTxt', 'Crawlers in robots.txt')}
          surface="none"
          description={text('plugins.seo.ui.reviewWhichCrawlersTheSite', 'Review which crawlers the site allows for search, retrieval and training.')}
        >
          <DataTable
            label={text('plugins.seo.ui.crawlersInRobotsTxt', 'Crawlers in robots.txt')}
            columns={[
              { label: text('plugins.seo.ui.crawler', 'Crawler') },
              { label: text('plugins.seo.ui.usedFor', 'Used for') },
              { label: 'robots.txt' },
            ]}
            rows={detail.bots.map((bot) => [
              bot.agent,
              ({ search: text('plugins.seo.ui.aiSearch', 'AI search'), ai_search: text('plugins.seo.ui.aiSearch', 'AI search'), traditional_search: text('plugins.seo.ui.traditionalSearch', 'Traditional search'),
                user_retrieval: text('plugins.seo.ui.userRetrieval', 'User retrieval'), training: text('plugins.seo.ui.training', 'Training') })[bot.purpose],
              bot.allowed ? text('plugins.seo.ui.allowed', 'Allowed') : text('plugins.seo.ui.blocked', 'Blocked'),
            ])}
          />
        </ItemGroup>
      ) : null}
      <ItemGroup
        title={text('plugins.seo.ui.affectedPages', 'Affected pages {count}', { count: detail.pages.length })}
        testID="seo-affected-pages"
      >
        {detail.pages.map((page) => (
          <Item
            key={page.url}
            title={page.path}
            identifier
            subtitle={page.reason}
            {...(page.impressions ? { detail: page.impressions } : {})}
            accessoryOutsidePressable
            accessory={
              <Row gap="none">
                <IconButton
                  accessibilityLabel={text('plugins.seo.ui.open', 'Open {path}', { path: page.path })}
                  icon={<Icon name="external" size="small" />}
                  onPress={() => props.onPageAction('open', page.url)}
                />
                <IconButton
                  accessibilityLabel={text('plugins.seo.ui.previewTheCardOf', 'Preview the card of {path}', { path: page.path })}
                  icon={<Icon name="preview" size="small" />}
                  onPress={() => props.onPageAction('preview', page.url)}
                />
                <IconButton
                  accessibilityLabel={text('plugins.seo.ui.fixWithAgent', 'Fix {path} with agent', { path: page.path })}
                  icon={<Icon name="generate" size="small" />}
                  onPress={() => props.onPageAction('fix', page.url)}
                />
              </Row>
            }
          />
        ))}
      </ItemGroup>
      <DetailsPaneFooter>
        <Row gap="medium" align="center" wrap>
          <Button
            title={issue.pages.length === 1 ? text('plugins.seo.ui.fix1PageWithAgent', 'Fix 1 page with agent') : text('plugins.seo.ui.fixPagesWithAgent', 'Fix {count} pages with agent', { count: issue.pages.length })}
            icon={<Icon name="generate" size="small" />}
            onPress={() => props.onFix(issue, issue.pages)}
          />
          {props.projectName ? (
            <Text
              variant="meta"
              tone="secondary"
              value={text('plugins.seo.ui.draftsOnePullRequestIn', 'Drafts one pull request in {projectName}', { projectName: props.projectName })}
            />
          ) : null}
        </Row>
      </DetailsPaneFooter>
    </Stack>
  );
}

function SiteAudit(props: SeoAuditProps) {
  const words = useSeoWords();
  const { text } = words;
  const filter = useSeverityFilter(props.severity, props.onSeverityChange);
  const [infoOpen, setInfoOpen] = React.useState(false);
  const query = props.search.trim().toLowerCase();
  const items = React.useMemo(
    () =>
      props.issues.filter(
        (issue) =>
          (!props.severity || props.severity.includes(issue.severity)) &&
          (!query ||
            [
              issue.title,
              issue.reason ?? '',
              issue.source ?? '',
              ...issue.pages,
            ].some((value) => value.toLowerCase().includes(query))),
      ),
    [props.issues, props.severity, query],
  );
  const model = useHappierCollection({
    items,
    keyOf: (issue) => issue.id,
    openKey: props.openIssueId,
    onOpenChange: props.onOpenIssue,
    groups: { axis: [
        { key: 'Critical', title: severityWord('Critical', text) },
        { key: 'Warning', title: text('plugins.seo.ui.warnings', 'Warnings') },
        { key: 'Info', title: severityWord('Info', text) },
      ], groupOf: (issue) => issue.severity },
  });
  const anatomy = React.useMemo<CollectionAnatomy<SeoIssue>>(
    () => ({
      glyph: (issue) => <SeverityGlyph severity={issue.severity} />,
      title: (issue) => issue.title,
      byline: (issue) => (
        <Row gap="xsmall" align="center">
          {issue.source ? <SourceToken source={issue.source} /> : null}
          {issue.reason ? (
            <Text variant="meta" tone="secondary" numberOfLines={1} value={issue.reason} />
          ) : null}
        </Row>
      ),
      titleMeta: (issue) => (
        <Text
          variant="meta"
          tone="secondary"
          value={pagesText(issue.pages.length, words)}
        />
      ),
      accessibilityLabel: (issue) =>
        `${severityWord(issue.severity, text)}: ${issue.title}, ${pagesText(issue.pages.length, words)}`,
      columnTitles: { title: text('plugins.seo.ui.issue', 'Issue'), titleMeta: text('plugins.seo.ui.pages', 'Pages') },
    }),
    [text],
  );
  const byId = (key: string) => props.issues.find((issue) => issue.id === key);
  return (
    <Collection
      testID="seo-audit"
      accessibilityLabel={text('plugins.seo.ui.siteAudit', 'Site audit')}
      model={model}
      anatomy={anatomy}
      presentation="list"
      detail="auto"
      detailOpenIntent="explicit"
      minListWidth={320}
      minDetailWidth={420}
      preferredListRatio={0.36}
      collapsedGroups={infoOpen ? new Set<string>() : new Set(['Info'])}
      groupAction={(key) =>
        key === 'Info'
          ? {
              label: infoOpen ? text('plugins.seo.ui.fold', 'Fold') : text('plugins.seo.ui.show', 'Show'),
              onPress: () => setInfoOpen((open) => !open),
            }
          : null
      }
      header={filterHeader(filter)}
      headerInset
      search={{
        label: text('plugins.seo.ui.searchIssuesAndPages', 'Search issues and pages'),
        placeholder: text('plugins.seo.ui.searchIssuesAndPages', 'Search issues and pages'),
        value: props.search,
        onValueChange: props.onSearchChange,
        conditions: filter,
      }}
      empty={<ContentInset>{props.search || props.severity
        ? <Text tone="secondary" value={text('plugins.seo.ui.noIssuesMatch', 'No issues match.')} />
        : props.noIssues}</ContentInset>}
      detailHeader={(key) => {
        const issue = byId(key);
        return {
          title: issue?.title ?? '',
          ...(issue
            ? {
                subtitle: severityWord(issue.severity, text),
              }
            : {}),
        };
      }}
      renderDetail={(key) => {
        const issue = byId(key);
        return issue ? (
          <IssueDetailBody
            issue={issue}
            detail={props.detail(issue)}
            projectName={props.projectName}
            onFix={props.onFix}
            onPageAction={props.onPageAction}
          />
        ) : null;
      }}
    />
  );
}

function DeployDiff(props: SeoAuditProps) {
  const text = usePluginTranslation();
  const { diff } = props;
  const filter = useSeverityFilter(props.severity, props.onSeverityChange);
  const query = props.search.trim().toLowerCase();
  const rows = React.useMemo(
    () =>
      diff.rows.filter(
        (row) =>
          (!props.severity || props.severity.includes(row.severity)) &&
          (!query || `${row.path} ${row.title}`.toLowerCase().includes(query)),
      ),
    [diff.rows, props.severity, query],
  );
  const model = useHappierCollection({
    items: rows,
    keyOf: (row) => row.id,
    openKey: null,
    onOpenChange: () => {},
  });
  const anatomy = React.useMemo<CollectionAnatomy<SeoChangeRow>>(
    () => ({
      glyph: (row) => <SeverityGlyph severity={row.severity} />,
      title: (row) => `${row.path} ${row.title}`,
      titleMeta: (row) =>
        row.after ? (
          <Row gap="xsmall" align="center">
            {row.before ? (
              <Text variant="code" tone="muted" value={row.before} />
            ) : null}
            <Text variant="meta" tone="muted" value="›" />
            <Text
              variant="code"
              tone={row.severity === 'Critical' ? 'danger' : 'neutral'}
              value={row.after}
            />
          </Row>
        ) : null,
      accessibilityLabel: (row) => `${row.severity}: ${row.path} ${row.title}`,
      columnTitles: { title: text('plugins.seo.ui.change', 'Change'), titleMeta: text('plugins.seo.ui.beforeAndAfter', 'Before and after') },
    }),
    [text],
  );
  return (
    <Stack gap="large" testID="seo-deploy-diff">
      <Row gap="small" align="center" wrap>
        <Icon name="rocket" tone="secondary" />
        <Text variant="label" emphasis="semiBold" value={diff.deploy} />
        {diff.comparedWith ? (
          <>
            <Text variant="body" tone="secondary" value={text('plugins.seo.ui.comparedWith', 'compared with')} />
            <Text variant="label" value={diff.comparedWith} />
          </>
        ) : null}
      </Row>
      {diff.banners.map((banner) => (
        <Banner
          key={banner.id}
          tone={banner.tone}
          presentation="strip"
          title={banner.title}
          description={banner.description}
        />
      ))}
      {diff.summary !== null ? (
        <Stack gap="small">
          <ItemGroup
            title={text('plugins.seo.ui.whatChanged', 'What changed')}
            description={`${diff.summary} ${text('plugins.seo.ui.pageDetailComparedFromBoth', 'Page detail compared from both crawls.')}`}
            surface="none"
          />
          <Collection
            testID="seo-diff"
            accessibilityLabel={text('plugins.seo.ui.whatChanged', 'What changed')}
            model={model}
            anatomy={anatomy}
            presentation="list"
            detail="none"
            minListWidth={320}
            minDetailWidth={320}
            preferredListRatio={1}
            header={filterHeader(filter)}
            headerInset
            search={{
              label: text('plugins.seo.ui.searchChangedPages', 'Search changed pages'),
              placeholder: text('plugins.seo.ui.searchChangedPages', 'Search changed pages'),
              value: props.search,
              onValueChange: props.onSearchChange,
              conditions: filter,
            }}
            empty={<ContentInset><Text tone="secondary" value={text('plugins.seo.ui.noChangesMatch', 'No changes match.')} /></ContentInset>}
          />
        </Stack>
      ) : null}
      {diff.impact?.length ? (
        <ItemGroup
          title={text('plugins.seo.ui.searchImpact', 'Search impact')}
          surface="none"
          description={[text('plugins.seo.ui.impressionsInThe7Days', 'Impressions in the 7 days before and after this deploy, from Search Console final data.'), diff.impactWindow].filter(Boolean).join(' ')}
        >
          <DataTable
            label={text('plugins.seo.ui.searchImpact', 'Search impact')}
            columns={[
              { label: text('plugins.seo.ui.page', 'Page') },
              { label: text('plugins.seo.ui.before', 'Before') },
              { label: text('plugins.seo.ui.after', 'After') },
              { label: text('plugins.seo.ui.change', 'Change') },
            ]}
            rows={diff.impact.map((row) => [
              row.path,
              row.before,
              row.after,
              row.change,
            ])}
          />
        </ItemGroup>
      ) : null}
      <Row gap="medium" align="center">
        {diff.onInvestigate ? (
          <Button
            title={text('plugins.seo.ui.investigateAndDraftFixPr', 'Investigate and draft fix PR')}
            icon={<Icon name="generate" size="small" />}
            onPress={diff.onInvestigate}
          />
        ) : null}
        <Button title={text('plugins.seo.ui.recrawl', 'Re-crawl')} variant="plain" onPress={diff.onRecrawl} />
      </Row>
      <Row gap="xsmall" align="center">
        <Icon name="info" size="small" tone="muted" />
        <Text variant="meta" tone="muted" value={diff.provenance} />
      </Row>
    </Stack>
  );
}

export function SeoAudit(props: SeoAuditProps) {
  const text = usePluginTranslation();
  return (
    <Stack gap="medium" grow testID="seo-audit-tab">
      <ContentInset><Row gap="small" align="center" wrap>
        <Select
          label={text('plugins.seo.ui.auditView', 'Audit view')}
          presentation="segmented"
          options={[
            { value: 'audit', label: text('plugins.seo.ui.siteAudit', 'Site audit') },
            { value: 'diff', label: text('plugins.seo.ui.deployDiff', 'Deploy diff') },
          ]}
          value={props.mode}
          onChange={(value) => props.onModeChange(value as SeoAuditMode)}
        />
        <Stack grow />
        {props.crawledLine !== null ? <Text variant="meta" tone="secondary" value={props.crawledLine} /> : null}
      </Row></ContentInset>
      {props.mode === 'audit' ? (
        <SiteAudit {...props} />
      ) : (
        <DeployDiff {...props} />
      )}
    </Stack>
  );
}
