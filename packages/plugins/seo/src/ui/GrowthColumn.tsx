/**
 * The Growth column: the sites a person grows, each with its one quiet fact, the Account-wide Keywords library, and
 * the Social views the Social plugin supplies. Drawn by the shared column
 * owner, NavigationList.
 */
import type { ReactNode } from 'react';
import { IconButton, Icon, NavigationList, type IconName, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { SeoSiteRow } from './model.js';
import { SiteMark } from './parts.js';

export type SeoSocialColumnRow = Readonly<{
  id: string;
  title: string;
  icon?: IconName;
  mark?: ReactNode;
  /** The row's quiet fact ("3 need you", "Reconnect"). */
  detail?: string;
  /** Said as the row's attention state instead of a quiet fact ("Reconnect"). */
  attention?: string;
}>;

export type SeoGrowthColumnProps = Readonly<{
  sites: readonly SeoSiteRow[];
  selectedId: string | null;
  onSelect: (siteId: string) => void;
  onAddSite?: () => void;
  search: string;
  onSearchChange: (value: string) => void;
  /** The Account-wide Keywords library: its list names, opened without choosing a site. */
  keywords?: Readonly<{
    lists: readonly Readonly<{ id: string; name: string; terms: number }>[];
    /** The open list, null for All lists, undefined when the library is not open. */
    selectedId: string | null | undefined;
    onSelect: (listId: string | null) => void;
  }>;
  /** Rows the Social plugin supplies; null when Social is not installed. */
  social: Readonly<{
    rows: readonly SeoSocialColumnRow[];
    selectedId: string | null;
    onSelect: (id: string) => void;
  }> | null;
}>;

export function SeoGrowthColumn(props: SeoGrowthColumnProps) {
  const text = usePluginTranslation();
  const query = props.search.trim().toLowerCase();
  const sites = query
    ? props.sites.filter((site) => site.name.toLowerCase().includes(query))
    : props.sites;
  return (
    <NavigationList
      title={text('plugins.seo.ui.growth', 'Growth')}
      testID="seo-growth-column"
      headerAction={props.onAddSite ? (
        <IconButton
          accessibilityLabel={text('plugins.seo.ui.addASite', 'Add a site')}
          icon={<Icon name="add" />}
          onPress={props.onAddSite}
        />
      ) : undefined}
      search={{
        value: props.search,
        onValueChange: props.onSearchChange,
        label: text('plugins.seo.ui.searchSitesPagesQueries', 'Search sites, pages, queries'),
      }}
    >
      <NavigationList.Group
        title={text('plugins.seo.ui.sites', 'Sites')}
        first
        {...(props.sites.length === 0
          ? { empty: text('plugins.seo.ui.sitesYouAddAppearHere', 'Sites you add appear here with their health and search trend.') }
          : {})}
      >
        {sites.map((site) => (
          <NavigationList.Row
            key={site.id}
            title={site.name}
            mark={<SiteMark name={site.name} size="small" />}
            selected={site.id === props.selectedId}
            accessibilityLabel={site.state && site.state.tone !== 'danger' ? `${site.name}, ${site.state.text}` : site.name}
            onPress={() => props.onSelect(site.id)}
            {...(site.state?.tone === 'danger'
              ? {
                  status: {
                    kind: 'attention' as const,
                    label: site.state.text,
                  },
                }
              : site.state
                ? { detail: site.state.text }
                : {})}
          />
        ))}
      </NavigationList.Group>
      {props.keywords ? (
        <NavigationList.Group title={text('plugins.seo.ui.keywords', 'Keywords')}>
          <NavigationList.Row
            title={text('plugins.seo.ui.allLists', 'All lists')}
            icon="book"
            detail={String(props.keywords.lists.length)}
            selected={props.keywords.selectedId === null}
            accessibilityLabel={text('plugins.seo.ui.allKeywordLists', 'All keyword lists, {count}', { count: props.keywords.lists.length })}
            onPress={() => props.keywords!.onSelect(null)}
          />
          {props.keywords.lists.map((list) => (
            <NavigationList.Row
              key={list.id}
              title={list.name}
              icon="list"
              detail={String(list.terms)}
              selected={props.keywords!.selectedId === list.id}
              accessibilityLabel={list.terms === 1 ? text('plugins.seo.ui.1Keyword', '{name}, 1 keyword', { name: list.name })
                : text('plugins.seo.ui.keywords2', '{name}, {count} keywords', { name: list.name, count: list.terms })}
              onPress={() => props.keywords!.onSelect(list.id)}
            />
          ))}
        </NavigationList.Group>
      ) : null}
      {props.social ? (
        <NavigationList.Group title="Social">
          {props.social.rows.map((row) => (
            <NavigationList.Row
              key={row.id}
              title={row.title}
              selected={row.id === props.social!.selectedId}
              accessibilityLabel={[row.title, row.attention ? undefined : row.detail].filter(Boolean).join(', ')}
              onPress={() => props.social!.onSelect(row.id)}
              {...(row.icon ? { icon: row.icon } : {})}
              {...(row.mark ? { mark: row.mark } : {})}
              {...(row.detail ? { detail: row.detail } : {})}
              {...(row.attention
                ? {
                    status: {
                      kind: 'attention' as const,
                      label: row.attention,
                    },
                  }
                : {})}
            />
          ))}
        </NavigationList.Group>
      ) : null}
    </NavigationList>
  );
}
