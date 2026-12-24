/**
 * The compact Search section the Deployments Environment page shows for a linked site: three measures with their
 * 28-day lines, and the one critical line with its fix. The parent mounts it in the Environment page's slot.
 */
import {
  Button,
  Columns,
  Column,
  Icon,
  ItemGroup,
  Row,
  Stack,
  Text,
  usePluginTheme,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import type { SeoKpi } from './model.js';
import { SeoKpiFigure } from './Overview.js';
import { SeverityDot } from './parts.js';

export type EnvironmentSearchCardProps = Readonly<{
  /** Clicks, impressions and average position, as the Overview reads them. */
  kpis: readonly SeoKpi[];
  description: string;
  critical: Readonly<{
    count: number;
    since: string;
    lead: string;
    more: number;
  }> | null;
  onOpenInSeo: () => void;
  onFix: () => void;
}>;

export function EnvironmentSearchCard(props: EnvironmentSearchCardProps) {
  const text = usePluginTranslation();
  const theme = usePluginTheme();
  const { critical } = props;
  return (
    <ItemGroup
      title={text('plugins.seo.ui.search', 'Search')}
      description={props.description}
      testID="seo-environment-search"
      action={
        <Button
          title={text('plugins.seo.ui.openInSeo', 'Open in SEO')}
          variant="plain"
          size="small"
          onPress={props.onOpenInSeo}
        />
      }
    >
      <Stack gap="medium" style={{ padding: theme.spacing.medium }}>
        <Columns columns={3} minColumnWidth={140}>
          {props.kpis.map((kpi) => (
            <Column key={kpi.id}>
              <Stack gap="xsmall">
                <SeoKpiFigure kpi={kpi} label={kpi.label} plotted />
              </Stack>
            </Column>
          ))}
        </Columns>
        {critical ? (
          <Row gap="small" align="center" wrap>
            <SeverityDot severity="Critical" />
            <Text
              variant="body"
              tone="danger"
              value={text('plugins.seo.ui.critical', '{count} critical', { count: critical.count })}
            />
            <Text
              variant="body"
              tone="secondary"
              value={`${text('plugins.seo.ui.since', 'since {time}', { time: critical.since })} · ${critical.more
                ? text('plugins.seo.ui.andMore', '{issue}, and {count} more', { issue: critical.lead, count: critical.more }) : critical.lead}`}
            />
            <Stack grow />
            <Button
              title={text('plugins.seo.ui.fixWithAgent2', 'Fix with agent')}
              variant="secondary"
              size="small"
              icon={<Icon name="generate" size="small" />}
              onPress={props.onFix}
            />
          </Row>
        ) : null}
      </Stack>
    </ItemGroup>
  );
}
