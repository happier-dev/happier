import { expect, it } from 'vitest';
import { ANALYTICS_DIRECT_SOURCE_KEY } from '@happier-dev/plugins-telemetry/capture-views';
import { buildProductConditionModel } from './productFilters';

it('does not offer the direct aggregate as a source filter', () => {
  const model = buildProductConditionModel({
    breakdowns: {
      pages: { top: { rows: [], total: null }, entry: { rows: [], total: null }, exit: { rows: [], total: null } },
      sources: { referrers: { rows: [{ key: ANALYTICS_DIRECT_SOURCE_KEY, value: 3, change: null, share: null }], total: null }, utmSource: { rows: [], total: null }, campaign: { rows: [], total: null } },
      events: { events: { rows: [], total: null }, properties: { rows: [], total: null } },
      devices: { kinds: [], browser: { rows: [], total: null }, os: { rows: [], total: null } },
    }, releases: [], surfaces: []
  }, []);
  expect(model.availableFields.find(field => field.id === 'source')?.valueOptions).toEqual([]);
});
