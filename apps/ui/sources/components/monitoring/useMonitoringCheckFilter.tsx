import * as React from 'react';
import type { CollectionConditionBindings } from '@happier-dev/plugin-ui/components';
import { compileEntityListFilterV1, type EntityListFilterResultV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';

import type { ServiceCheckRow } from '@/components/projects/deployments/sharedServiceChecks';
import { defineSettingsCollectionAdapter, type SettingsCollectionFilter, type SettingsCollectionRowFacts } from '@/components/settings/shell/settingsCollectionAdapter';
import { useCollectionConditionHeader } from '@/components/ui/lists/collection/useCollectionConditionHeader';
import type { MetricCheckRow } from '@/components/workflows/checks/monitoringMetricChecks';
import { t } from '@/text';

const n = 'projects.deployments.monitoring.metric' as const;
type Field = 'kind' | 'project';
type Kind = 'address' | 'number';
const ADAPTER = defineSettingsCollectionAdapter<Field>(['kind', 'project']);
const EMPTY = Object.freeze({}) as SettingsCollectionFilter;
const NO_NAMES: ReadonlyMap<string, string> = new Map();
const KIND_LABEL = { address: `${n}.addresses`, number: `${n}.group` } as const satisfies Record<Kind, string>;

/**
 * Monitoring's filter: what a check looks at, and its Project where a check says one. It is the shared filter menu over
 * the rows the page already holds; a check of an address knows no Project, so the menu's count then says it is partial.
 */
export function useMonitoringCheckFilter(checks: readonly ServiceCheckRow[], metrics: readonly MetricCheckRow[],
  projectNames: ReadonlyMap<string, string> = NO_NAMES) {
  const [filters, setFilters] = React.useState<SettingsCollectionFilter>(EMPTY);
  const facts = React.useMemo<readonly SettingsCollectionRowFacts<Field>[]>(() => [
    ...checks.map((row) => ({ key: row.key, title: row.native.name, context: null, status: null, fields: { kind: ['address'], project: null } })),
    ...metrics.map((row) => ({ key: row.key, title: row.name ?? '', context: null, status: null,
      fields: { kind: ['number'], project: row.projectId === null ? null : [row.projectId] } })),
  ], [checks, metrics]);
  const projectIds = React.useMemo(() => [...new Set(metrics.flatMap((row) => row.projectId === null ? [] : [row.projectId]))], [metrics]);
  const bindings = React.useMemo((): CollectionConditionBindings => ({ fields: {
    kind: { label: t(`${n}.kind`), icon: 'pulse',
      valueOptions: (['address', 'number'] as const).map((value) => ({ value, label: t(KIND_LABEL[value]) })) },
    project: { label: t('sessionsList.library.project'), icon: 'folder', valueOptions: projectIds.flatMap((value) => {
      const label = projectNames.get(value);
      return label === undefined ? [] : [{ value, label }];
    }).sort((a, b) => a.label.localeCompare(b.label)) },
  } }), [projectIds, projectNames]);
  const projection = React.useMemo(() => {
    const match = compileEntityListFilterV1(ADAPTER.registry, filters);
    const keys = new Set<string>();
    let unknown = false;
    for (const row of facts) {
      const verdict = match(row);
      if (verdict === 'match') keys.add(row.key);
      else if (verdict === 'unavailable') unknown = true;
    }
    const result: EntityListFilterResultV1 = { matchedCount: keys.size, coverage: unknown ? 'partial' : 'complete' };
    return { keys, result };
  }, [facts, filters]);
  const readHeldFacts = React.useCallback(() => facts, [facts]);
  const addableFieldIds = React.useMemo(() => new Set<string>(projectIds.length > 0 ? ['kind', 'project'] : ['kind']), [projectIds]);
  const { filterButton, tokenRow, activeCount } = useCollectionConditionHeader({ testIDPrefix: 'monitoring', registry: ADAPTER.registry, bindings,
    filters, setFilters, baseFilter: EMPTY, result: projection.result, readHeldFacts, addableFieldIds });
  const clear = React.useCallback(() => setFilters(EMPTY), []);
  const active = activeCount > 0;
  const shownMetrics = React.useMemo(() => active ? metrics.filter((row) => projection.keys.has(row.key)) : metrics, [active, metrics, projection.keys]);
  const shownKeys = active ? projection.keys : null;
  return React.useMemo(() => ({ shownKeys, shownMetrics, filterButton, tokenRow, clear }),
    [clear, filterButton, shownKeys, shownMetrics, tokenRow]);
}
export type MonitoringCheckFilter = ReturnType<typeof useMonitoringCheckFilter>;
