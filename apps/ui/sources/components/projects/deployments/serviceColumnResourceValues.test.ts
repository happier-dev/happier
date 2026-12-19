import { expect, it } from 'vitest';
import { admitPluginListFilterFieldV1, PluginServiceListFieldResourceResultV1Schema } from '@happier-dev/plugin-sdk/ui';
import { projectServiceColumnResourceValues } from './serviceColumnResourceValues';

it('addresses public service Resource values by Environment without broadcasting a scalar or inventing zero', () => {
  const admitted = admitPluginListFilterFieldV1({ pluginId: 'com.acme.requests', factKeys: new Set(), field: {
    id: 'requests', title: 'Requests', source: { resource: 'requests' }, value: { kind: 'number', unit: '{request}' },
  } });
  if (admitted.kind !== 'admitted') throw new Error('Expected public field admission');
  const values = projectServiceColumnResourceValues(admitted.field, [
    { environmentId: 'zero', value: 0 }, { environmentId: 'busy', value: 7 },
    { environmentId: 'invalid', value: '7' },
  ]);
  expect(values.get('zero')?.value).toBe(0);
  expect(values.get('busy')?.value).toBe(7);
  expect(values.has('missing')).toBe(false);
  expect(values.has('invalid')).toBe(false);
});

it('retains public producer coverage and trend beside zero or an unknown measurement', () => {
  const admitted = admitPluginListFilterFieldV1({ pluginId: 'com.acme.requests', factKeys: new Set(), field: {
    id: 'requests', title: 'Requests', source: { resource: 'requests' }, value: { kind: 'number', unit: '{request}' },
  } });
  if (admitted.kind !== 'admitted') throw new Error('Expected public field admission');
  const provenance = { basis: 'mixed_telemetry',
    producers: [{ serviceName: 'web' }, { serviceName: 'worker' }], window: { since: 1000, until: 4000 },
    completeness: 'partial', reasons: ['sampled_traffic'] };
  const trend = [{ at: 2500, value: null }, { at: 4000, value: 0 }];
  const result = PluginServiceListFieldResourceResultV1Schema.parse({ items: [
    { environmentId: 'zero', value: 0, provenance, trend },
    { environmentId: 'unknown', value: null, provenance: { ...provenance, completeness: 'unknown', reasons: ['no_traffic'] }, trend: [] },
  ] });
  const values = projectServiceColumnResourceValues(admitted.field, result.items);
  expect(values.get('zero')).toEqual({ value: 0, provenance, trend });
  expect(values.get('unknown')).toMatchObject({ value: null, provenance: { window: provenance.window, reasons: ['no_traffic'] } });
});

it('retains a scalar byline zero alongside independent keyed facts', () => {
  const admitted = admitPluginListFilterFieldV1({ pluginId: 'com.acme.requests', factKeys: new Set(), field: {
    id: 'requests', title: 'Requests', source: { resource: 'requests' }, value: { kind: 'number', unit: '{request}' },
    byline: true,
  } });
  if (admitted.kind !== 'admitted') throw new Error('Expected public field admission');
  const values = projectServiceColumnResourceValues(admitted.field, [
    { environmentId: 'measured', value: 0, facts: { errors: { value: 3 } } },
  ]);
  expect(values.get('measured')).toEqual({ value: 0 });
});

it('projects the declared Errors key without using the Requests scalar as a fallback', () => {
  const admitted = admitPluginListFilterFieldV1({ pluginId: 'com.acme.requests', factKeys: new Set(), field: {
    id: 'errors', title: 'Errors', source: { resource: 'requests', fact: 'error-rate' }, value: { kind: 'number', unit: '1' },
  } });
  if (admitted.kind !== 'admitted') throw new Error('Expected public keyed field admission');
  const result = PluginServiceListFieldResourceResultV1Schema.parse({ items: [
    { environmentId: 'zero', value: 12, trend: [{ at: 50, value: 12 }], facts: { 'error-rate': { value: 0 } } },
    { environmentId: 'unknown', value: 8, facts: { 'error-rate': { value: null } } },
    { environmentId: 'unreported', value: 42 },
  ] });
  const values = projectServiceColumnResourceValues(admitted.field, result.items);
  expect(values.get('zero')).toEqual({ value: 0 });
  expect(values.get('unknown')).toEqual({ value: null });
  expect(values.get('unreported')).toEqual({ value: null });
});

it.each([
  { id: 'http-p95', title: 'p95', unit: 'ms', value: 182 },
  { id: 'http-error-rate', title: 'Errors', unit: '1', value: 0.02 },
  { id: 'open-issues', title: 'Open issues', unit: '{issue}', value: 3 },
])('keeps $title columns on their own keyed value and provenance, including missing facts', ({ id, title, unit, value }) => {
  const admitted = admitPluginListFilterFieldV1({ pluginId: 'com.acme.telemetry', factKeys: new Set(), field: {
    id, title, source: { resource: 'metrics', fact: id }, value: { kind: 'number', unit }, byline: true,
    column: { title, width: 112, align: 'end', priority: 20, defaultHidden: true },
  } });
  if (admitted.kind !== 'admitted') throw new Error('Expected public field admission');
  const provenance = { basis: 'sampled_spans', producers: [{ serviceName: 'keyed-producer' }],
    window: { since: 100, until: 200 }, completeness: 'partial', reasons: ['sampled_traffic'] };
  const primary = { value: 4200, trend: [{ at: 200, value: 4200 }],
    provenance: { ...provenance, producers: [{ serviceName: 'requests-producer' }] } };
  const result = PluginServiceListFieldResourceResultV1Schema.parse({ items: [
    { environmentId: 'measured', ...primary, facts: { [id]: { value, provenance } } },
    { environmentId: 'zero', ...primary, facts: { [id]: { value: 0, provenance } } },
    { environmentId: 'unknown', ...primary, facts: { [id]: { value: null, provenance } } },
    { environmentId: 'absent-key', ...primary, facts: { another: { value: 99 } } },
    { environmentId: 'absent-facts', ...primary },
  ] });
  const values = projectServiceColumnResourceValues(admitted.field, result.items);
  expect(values.get('measured')).toEqual({ value, provenance });
  expect(values.get('zero')).toEqual({ value: 0, provenance });
  expect(values.get('unknown')).toEqual({ value: null, provenance });
  expect(values.get('absent-key')).toEqual({ value: null });
  expect(values.get('absent-facts')).toEqual({ value: null });
});

it('reads independent keyed trends from a single service Resource row', () => {
  const requestTrend = [{ at: 100, value: 15 }, { at: 200, value: 20 }];
  const errorTrend = [{ at: 100, value: null }, { at: 200, value: 3 }];
  const snapshot = PluginServiceListFieldResourceResultV1Schema.safeParse({ items: [{
    environmentId: 'production', value: 99, trend: [{ at: 200, value: 99 }],
    facts: { requests: { value: 20, trend: requestTrend }, errors: { value: 3, trend: errorTrend } },
  }] });
  expect(snapshot.success).toBe(true);
  if (!snapshot.success) return;
  for (const [id, value, trend] of [['requests', 20, requestTrend], ['errors', 3, errorTrend]] as const) {
    const admitted = admitPluginListFilterFieldV1({ pluginId: 'com.acme.telemetry', factKeys: new Set(), field: {
      id, title: id, source: { resource: 'traffic', fact: id }, value: { kind: 'number', unit: '{request}' },
    } });
    if (admitted.kind !== 'admitted') throw new Error('Expected public field admission');
    expect(projectServiceColumnResourceValues(admitted.field, snapshot.data.items).get('production')).toEqual({ value, trend });
  }
});
