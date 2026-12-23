/**
 * Audit: scan the issues on the left, inspect one on the right (on a phone the issue is pushed as its own page).
 * The list and detail are the shared Collection; search, the filter funnel and its tokens are the Collection's own.
 * Deploy diff is the same discipline over one deploy's changes.
 */
import * as React from 'react';
import { Image } from 'react-native';
import {
  Badge,
  Banner,
  Button,
  Collection,
  Columns,
  Column,
  DataTable,
  DetailsPaneFooter,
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
import { SeverityDot, SeverityGlyph, SuccessDot } from './parts.js';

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
  onInvestigate: () => void;
  onRecrawl: () => void;
}>;
export type SeoAuditProps = Readonly<{
  mode: SeoAuditMode;
  onModeChange: (mode: SeoAuditMode) => void;
  crawledLine: string | null;
  projectName: string | null;
  issues: readonly SeoIssue[];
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
const GROUPS = [
  { key: 'Critical', title: 'Critical' },
  { key: 'Warning', title: 'Warnings' },
  { key: 'Info', title: 'Info' },
];
const SEVERITY_FIELD = 'severity';
const MODES = [
  { value: 'audit', label: 'Site audit' },
  { value: 'diff', label: 'Deploy diff' },
] as const;

/** The one Severity condition, bound to the Collection's filter model (funnel, menu and token line). */
function useSeverityFilter(
  severity: readonly SeoSeverity[] | null,
  onChange: (next: readonly SeoSeverity[] | null) => void,
): CollectionFilter {
  const labels = useCollectionConditionEditorLabels();
  return React.useMemo(() => {
    const field = {
      id: SEVERITY_FIELD,
      label: 'Severity',
      kind: 'set' as const,
      operators: ['is' as const],
      valueOptions: SEVERITIES.map((value) => ({ value, label: value })),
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
  }, [labels, onChange, severity]);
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
                  style={{ width: '100%', height: '100%' }} accessibilityLabel="Page share image" /> } : {}),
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
      title="How a share looks"
      surface="none"
      description={share.author ? `The same post from ${share.author.handle}, linking a page that sends no card.` : 'The same post, linking a page that sends no card.'}
      action={
        <Select
          label="Network"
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
              <Text variant="meta" emphasis="semiBold" value="Today" />
              <Text variant="meta" tone="secondary" value="A bare link" />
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
                value="With a social card"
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
  const { issue, detail } = props;
  return (
    <Stack gap="large" testID="seo-issue-detail">
      {issue.reason ? <Text variant="body" tone="secondary" value={issue.reason} /> : null}
      {detail.share ? (
        <SharePreview share={detail.share} pages={issue.pages.length} />
      ) : null}
      {detail.tags ? (
        <ItemGroup title="What the pages send" surface="none">
          <DataTable
            label="What the pages send"
            columns={[
              { label: 'Tag' },
              { label: 'State' },
              { label: 'Pages', priority: 'secondary' },
            ]}
            rows={detail.tags.map((row) => [row.tag, row.reading, row.count])}
          />
        </ItemGroup>
      ) : null}
      {detail.bots ? (
        <ItemGroup
          title="Crawlers in robots.txt"
          surface="none"
          description="Review which crawlers the site allows for search, retrieval and training."
        >
          <DataTable
            label="Crawlers in robots.txt"
            columns={[
              { label: 'Crawler' },
              { label: 'Used for' },
              { label: 'robots.txt' },
            ]}
            rows={detail.bots.map((bot) => [
              bot.agent,
              ({ search: 'AI search', ai_search: 'AI search', traditional_search: 'Traditional search',
                user_retrieval: 'User retrieval', training: 'Training' })[bot.purpose],
              bot.allowed ? 'Allowed' : 'Blocked',
            ])}
          />
        </ItemGroup>
      ) : null}
      <ItemGroup
        title={`Affected pages ${detail.pages.length}`}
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
                  accessibilityLabel={`Open ${page.path}`}
                  icon={<Icon name="external" size="small" />}
                  onPress={() => props.onPageAction('open', page.url)}
                />
                <IconButton
                  accessibilityLabel={`Preview the card of ${page.path}`}
                  icon={<Icon name="preview" size="small" />}
                  onPress={() => props.onPageAction('preview', page.url)}
                />
                <IconButton
                  accessibilityLabel={`Fix ${page.path} with agent`}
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
            title={`Fix ${issue.pages.length} ${issue.pages.length === 1 ? 'page' : 'pages'} with agent`}
            icon={<Icon name="generate" size="small" />}
            onPress={() => props.onFix(issue, issue.pages)}
          />
          {props.projectName ? (
            <Text
              variant="meta"
              tone="secondary"
              value={`Drafts one pull request in ${props.projectName}`}
            />
          ) : null}
        </Row>
      </DetailsPaneFooter>
    </Stack>
  );
}

function SiteAudit(props: SeoAuditProps) {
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
            ].some((text) => text.toLowerCase().includes(query))),
      ),
    [props.issues, props.severity, query],
  );
  const model = useHappierCollection({
    items,
    keyOf: (issue) => issue.id,
    openKey: props.openIssueId,
    onOpenChange: props.onOpenIssue,
    groups: { axis: GROUPS, groupOf: (issue) => issue.severity },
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
          value={`${issue.pages.length} ${issue.pages.length === 1 ? 'page' : 'pages'}`}
        />
      ),
      accessibilityLabel: (issue) =>
        `${issue.severity}: ${issue.title}, ${issue.pages.length} pages`,
      columnTitles: { title: 'Issue', titleMeta: 'Pages' },
    }),
    [],
  );
  const byId = (key: string) => props.issues.find((issue) => issue.id === key);
  return (
    <Collection
      testID="seo-audit"
      accessibilityLabel="Site audit"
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
              label: infoOpen ? 'Fold' : 'Show',
              onPress: () => setInfoOpen((open) => !open),
            }
          : null
      }
      search={{
        label: 'Search issues and pages',
        placeholder: 'Search issues and pages',
        value: props.search,
        onValueChange: props.onSearchChange,
        conditions: filter,
      }}
      empty={
        <Text
          tone="secondary"
          value={
            props.search || props.severity
              ? 'No issues match.'
              : 'No issues. Every page reads well.'
          }
        />
      }
      detailHeader={(key) => {
        const issue = byId(key);
        return {
          title: issue?.title ?? '',
          ...(issue
            ? {
                subtitle:
                  issue.severity === 'Warning' ? 'Warning' : issue.severity,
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
      columnTitles: { title: 'Change', titleMeta: 'Before and after' },
    }),
    [],
  );
  return (
    <Stack gap="large" testID="seo-deploy-diff">
      <Row gap="small" align="center" wrap>
        <Icon name="rocket" tone="secondary" />
        <Text variant="label" emphasis="semiBold" value={diff.deploy} />
        {diff.comparedWith ? (
          <>
            <Text variant="body" tone="secondary" value="compared with" />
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
            title="What changed"
            description={`${diff.summary} Page detail compared from both crawls.`}
            surface="none"
          />
          <Collection
            testID="seo-diff"
            accessibilityLabel="What changed"
            model={model}
            anatomy={anatomy}
            presentation="list"
            detail="none"
            minListWidth={320}
            minDetailWidth={320}
            preferredListRatio={1}
            search={{
              label: 'Search changed pages',
              placeholder: 'Search changed pages',
              value: props.search,
              onValueChange: props.onSearchChange,
              conditions: filter,
            }}
            empty={<Text tone="secondary" value="No changes match." />}
          />
        </Stack>
      ) : null}
      {diff.impact?.length ? (
        <ItemGroup
          title="Search impact"
          surface="none"
          description={`Impressions in the 7 days before and after this deploy, from Search Console final data.${diff.impactWindow ? ` ${diff.impactWindow}` : ''}`}
        >
          <DataTable
            label="Search impact"
            columns={[
              { label: 'Page' },
              { label: 'Before' },
              { label: 'After' },
              { label: 'Change' },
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
        <Button
          title="Investigate and draft fix PR"
          icon={<Icon name="generate" size="small" />}
          onPress={diff.onInvestigate}
        />
        <Button title="Re-crawl" variant="plain" onPress={diff.onRecrawl} />
      </Row>
      <Row gap="xsmall" align="center">
        <Icon name="info" size="small" tone="muted" />
        <Text variant="meta" tone="muted" value={diff.provenance} />
      </Row>
    </Stack>
  );
}

export function SeoAudit(props: SeoAuditProps) {
  return (
    <Stack gap="medium" grow testID="seo-audit-tab">
      <Row gap="small" align="center" wrap>
        <Select
          label="Audit view"
          presentation="segmented"
          options={MODES}
          value={props.mode}
          onChange={(value) => props.onModeChange(value as SeoAuditMode)}
        />
        <Stack grow />
        {props.crawledLine !== null ? <Text variant="meta" tone="secondary" value={props.crawledLine} /> : null}
      </Row>
      {props.mode === 'audit' ? (
        <SiteAudit {...props} />
      ) : (
        <DeployDiff {...props} />
      )}
    </Stack>
  );
}
