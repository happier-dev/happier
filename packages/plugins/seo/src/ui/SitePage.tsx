/**
 * One site in Growth: its identity (mark, name, where its history lives, how fresh Search Console is), Crawl now,
 * and the Overview · Speed · Audit · Keywords · Growth tabs. The tab bodies are composed by the surface; the page owns only the frame.
 */
import type { ReactNode } from 'react';
import {
  Button,
  EmptyState,
  Icon,
  Menu,
  PageHeader,
  Stack,
  Tabs,
  type MenuItem,
  type PageHeaderMetaFact,
} from '@happier-dev/plugin-ui';
import { useState } from 'react';
import type { SeoSiteHeader } from './model.js';
import { SiteMark } from './parts.js';

export type SeoSiteTab = 'overview' | 'speed' | 'audit' | 'keywords' | 'growth' | 'learning';

export type SeoSitePageProps = Readonly<{
  header: SeoSiteHeader;
  tab: SeoSiteTab;
  onTabChange: (tab: SeoSiteTab) => void;
  onCrawlNow: () => unknown;
  crawling: boolean;
  /** The rare site actions behind "…" (Edit site, Sync Search Console, Remove site). */
  menu: readonly MenuItem[];
  onMenuSelect?: (id: string) => void;
  overview: ReactNode;
  /** Core Web Vitals from real users, Chrome users and lab runs. */
  speed?: ReactNode;
  audit: ReactNode;
  /** The Keyword Lists attached to this site, with this site's target pages. */
  keywords?: ReactNode;
  growth: ReactNode;
  learning?: ReactNode;
}>;

function headerFacts(header: SeoSiteHeader): PageHeaderMetaFact[] {
  return [
    ...(header.environment
      ? [{ key: 'environment', text: header.environment }]
      : []),
    header.machineOnline
      ? { key: 'machine', text: `History on ${header.machine}` }
      : {
          key: 'machine',
          text: `History on ${header.machine} · offline`,
          icon: 'unavailable' as const,
        },
    ...(header.searchThrough
      ? [
          {
            key: 'search',
            text: `Search Console through ${header.searchThrough}`,
          },
        ]
      : []),
  ];
}

export function SeoSitePage(props: SeoSitePageProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const { header } = props;
  return (
    <Stack gap="large" testID="seo-site-page">
      <PageHeader
        title={header.name}
        leading={<SiteMark name={header.name} />}
        meta={headerFacts(header)}
        actions={
          <>
            {header.machineOnline ? (
              <Button
                title="Crawl now"
                variant="secondary"
                icon={<Icon name="refresh" size="small" />}
                busy={props.crawling}
                onPress={props.onCrawlNow}
              />
            ) : null}
            {props.menu.length > 0 ? (
              <Menu
                open={menuOpen}
                onOpenChange={setMenuOpen}
                trigger="More site actions"
                triggerIcon="more"
                triggerAccessibilityLabel="More site actions"
                items={props.menu}
                onSelect={(id) => {
                  setMenuOpen(false);
                  props.onMenuSelect?.(id);
                }}
              />
            ) : null}
          </>
        }
      />
      <Tabs
        value={props.tab}
        onValueChange={(value) => props.onTabChange(value as SeoSiteTab)}
        ariaLabel={header.name}
        layout="content"
      >
        <Tabs.Item value="overview" title="Overview">
          {props.overview}
        </Tabs.Item>
        {props.speed !== undefined ? (
          <Tabs.Item value="speed" title="Speed">
            {props.speed}
          </Tabs.Item>
        ) : null}
        <Tabs.Item value="audit" title="Audit">
          {props.audit}
        </Tabs.Item>
        {props.keywords !== undefined ? (
          <Tabs.Item value="keywords" title="Keywords">
            {props.keywords}
          </Tabs.Item>
        ) : null}
        <Tabs.Item value="growth" title="Growth">
          {props.growth}
        </Tabs.Item>
        {props.learning !== undefined ? (
          <Tabs.Item value="learning" title="Learning">
            {props.learning}
          </Tabs.Item>
        ) : null}
      </Tabs>
    </Stack>
  );
}

/** No site yet: the first-run scene, what Growth does in one line, Add a site, and one quiet alternative. */
export function SeoFirstRun(
  props: Readonly<{ onAddSite: () => void; onConnectDeployments: () => void }>,
) {
  return (
    <EmptyState
      testID="seo-first-run"
      layout="page"
      scene="firstRun"
      title="See how search finds your site"
      description="Happier audits every page after each deploy and finds the searches you are close to winning."
      action={
        <Button
          title="Add a site"
          icon={<Icon name="add" size="small" />}
          onPress={props.onAddSite}
        />
      }
      secondaryAction={
        <Button
          title="Connect Deployments to crawl after every release"
          variant="plain"
          onPress={props.onConnectDeployments}
        />
      }
    />
  );
}
