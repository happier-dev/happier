import { expect, it } from 'vitest';
import { ANALYTICS_DIRECT_SOURCE_KEY } from '@happier-dev/plugins-telemetry/capture-views';
import { buildProductConditionModel } from './productFilters';

it('does not offer the direct aggregate as a source filter', () => {
  const model = buildProductConditionModel({
    breakdowns: {
      pages: { top: { rows: [], hasMore: false, total: null }, entry: { rows: [], hasMore: false, total: null }, exit: { rows: [], hasMore: false, total: null } },
      sources: { referrers: { rows: [{ key: ANALYTICS_DIRECT_SOURCE_KEY, value: 3, change: null, share: null }], hasMore: false, total: null }, utmSource: { rows: [], hasMore: false, total: null }, campaign: { rows: [], hasMore: false, total: null } },
      events: { events: { rows: [], hasMore: false, total: null }, properties: { rows: [], hasMore: false, total: null } },
      devices: { kinds: [], browser: { rows: [], hasMore: false, total: null }, os: { rows: [], hasMore: false, total: null } },
    }, releases: [], surfaces: []
  }, []);
  expect(model.availableFields.find(field => field.id === 'source')?.valueOptions).toEqual([]);
});
