import {
  buildSessionListFilterQueryHomes,
  resolveSessionListFilterOrdinaryPageAdapter,
  resolveSessionListViewContextDefaults,
} from '@/components/sessions/shell/search/sessionListViewFilters';

export function buildBotsRosterQueryHomes(mountedHomeServerIds: readonly string[]) {
  const { defaults } = resolveSessionListViewContextDefaults(
    { kind: 'global' },
    mountedHomeServerIds,
    'all',
  );
  const filters = { ...defaults, bot: 'bot' as const };
  return buildSessionListFilterQueryHomes(filters, {
    storage: 'active',
    includeInactive: true,
    mountedHomeServerIds,
  }).map(home => ({
    ...home,
    // Cold encrypted Bot identity is required before this roster can select the row.
    hydration: 'required' as const,
    ordinaryAdapter: resolveSessionListFilterOrdinaryPageAdapter(filters, home.query),
  }));
}
