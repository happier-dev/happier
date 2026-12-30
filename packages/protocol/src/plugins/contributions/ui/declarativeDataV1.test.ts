import { describe, expect, it } from 'vitest';
import { PluginDeclarativeDocumentV1Schema } from './declarativeDocumentAuthoringV1.js';
import { SessionSurfaceDeclarativeDocumentV1Schema } from '../../../sessions/board/declarative/authoring.js';
import { excludePluginDeclarativeDataFieldsV1, freezePluginDeclarativeDataNodeV1, pluginDeclarativeDocumentShowsTextV1 } from './declarativeDataV1.js';
import { normalizePluginDeclarativeDocumentV1 } from './declarativeDocument.js';
import { PluginDeclarativeProjectedNodeV1Schema } from './declarativeProjectedModelV1.js';
import { PluginTranscriptPresentationNodeV1Schema } from './transcriptPresentation.js';
import { projectWidgetSnapshotPreviewV1 } from '../../../sessions/board/declarative/snapshot.js';

const metricDocument = {
  version: 1,
  root: {
    kind: 'metric', label: 'Checks',
    data: { kind: 'resource', resource: { pluginId: 'com.acme.checks', localId: 'summary' },
      inputSchema: { type: 'object', properties: { sessionId: { type: 'string' } }, required: ['sessionId'], additionalProperties: false },
      input: { sessionId: 'session-b' },
      outputSchema: { type: 'object', properties: { count: { type: 'number' }, privateToken: { type: 'string' } }, required: ['count'], additionalProperties: false } },
    value: { path: ['count'], type: 'number' },
  },
};

describe('declarative typed data admission', () => {
  it('admits stacked neutral rows and freezes only x, series and value for Session replay', () => {
    const root = { kind: 'chart', label: 'Orders', style: 'area', rows: ['samples'],
      x: { path: ['day'], type: 'string' }, series: { path: ['channel'], type: 'string' }, value: { path: ['amount'], type: 'number' },
      data: { kind: 'resource', resource: { pluginId: 'com.acme.orders', localId: 'orders' },
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        outputSchema: { type: 'object', properties: { samples: { type: 'array', items: { type: 'object', properties: {
          day: { type: 'string' }, channel: { type: 'string' }, amount: { type: 'number' }, token: { type: 'string' },
        }, required: ['day', 'channel', 'amount'], additionalProperties: false } } }, required: ['samples'], additionalProperties: false } },
    };
    const document = PluginDeclarativeDocumentV1Schema.safeParse({ version: 1, root });
    expect(document.success).toBe(true);
    if (!document.success || document.data.root.kind !== 'chart') throw new Error('Expected chart');
    const frozen = freezePluginDeclarativeDataNodeV1(document.data.root, { samples: [
      { day: 'Mon', channel: 'Online', amount: 0.00004, token: 'secret' },
      { day: 'Mon', channel: 'Shop', amount: 7, token: 'secret' },
    ] });
    expect(frozen.data).toEqual({ kind: 'value', value: [
      { x: 'Mon', series: 'Online', value: 0.00004 }, { x: 'Mon', series: 'Shop', value: 7 },
    ] });
    expect(SessionSurfaceDeclarativeDocumentV1Schema.safeParse({ version: 1, root: frozen }).success).toBe(true);
    const normalized = normalizePluginDeclarativeDocumentV1({
      pluginId: 'com.acme.orders', occurrenceId: 'mounted-orders', actions: [],
      document: { version: 1, root: frozen },
    });
    expect(PluginDeclarativeProjectedNodeV1Schema.parse(normalized.root)).toEqual(normalized.root);
    for (const change of [
      { style: 'pie' }, { options: { hidden: true } }, { y: { path: ['token'], type: 'number' } },
      { series: { path: ['missing'], type: 'string' } }, { value: { path: ['token'], type: 'number' } },
      { series: { path: ['channel'], type: 'number' } }, { url: 'https://example.com' }, { expression: 'amount * 2' },
    ]) expect(PluginDeclarativeDocumentV1Schema.safeParse({ version: 1, root: { ...root, ...change } }).success).toBe(false);
    expect(() => freezePluginDeclarativeDataNodeV1(document.data.root, { samples: [
      { day: 'Mon', channel: 'Online', amount: 1 }, { day: 'Mon', channel: 'Online', amount: 2 },
    ] })).toThrow('declarative_data_chart_duplicate');
  });
  it('admits and freezes metric comparisons without carrying undisplayed output', () => {
    const root = { ...metricDocument.root,
      comparison: { value: { path: ['change'], type: 'string' }, label: 'vs last week', meaning: 'good' },
      data: { ...metricDocument.root.data, outputSchema: { type: 'object', properties: {
        count: { type: 'number' }, change: { type: 'string' }, token: { type: 'string' },
      }, required: ['count', 'change'], additionalProperties: false } },
    };
    const parsed = PluginDeclarativeDocumentV1Schema.safeParse({ version: 1, root });
    expect(parsed.success).toBe(true);
    if (!parsed.success || parsed.data.root.kind !== 'metric') throw new Error('Expected metric');
    const frozen = freezePluginDeclarativeDataNodeV1(parsed.data.root, { count: 7, change: '+18%', token: 'private' });
    expect(frozen.data).toEqual({ kind: 'value', value: { value: 7, comparison: '+18%' } });
    expect(SessionSurfaceDeclarativeDocumentV1Schema.safeParse({ version: 1, root: frozen }).success).toBe(true);
    expect(PluginDeclarativeDocumentV1Schema.safeParse({ version: 1, root: { ...root,
      comparison: { ...root.comparison, value: { path: ['token'], type: 'number' } },
    } }).success).toBe(false);
  });

  it('admits and freezes typed CI marks and rejects marks with nonboolean fields', () => {
    const root = { kind: 'rows', data: { kind: 'value', value: [{ name: 'Unit', passed: true, token: 'private' }] }, rows: [],
      columns: [{ label: 'Check', field: { path: ['name'], type: 'string' } }],
      mark: { field: { path: ['passed'], type: 'boolean' }, whenTrue: { label: 'Passed', meaning: 'good' },
        whenFalse: { label: 'Failed', meaning: 'bad' } },
    };
    const parsed = PluginDeclarativeDocumentV1Schema.safeParse({ version: 1, root });
    expect(parsed.success).toBe(true);
    if (!parsed.success || parsed.data.root.kind !== 'rows') throw new Error('Expected rows');
    const frozen = freezePluginDeclarativeDataNodeV1(parsed.data.root, undefined);
    expect(frozen.data).toEqual({ kind: 'value', value: [{ c0: 'Unit', mark: true }] });
    expect(SessionSurfaceDeclarativeDocumentV1Schema.safeParse({ version: 1, root: frozen }).success).toBe(true);
    expect(PluginDeclarativeDocumentV1Schema.safeParse({ version: 1, root: { ...root,
      mark: { ...root.mark, field: { path: ['name'], type: 'string' } },
    } }).success).toBe(false);
  });
  it('admits a typed Resource metric and rejects invalid input or mismatched field paths', () => {
    expect(PluginDeclarativeDocumentV1Schema.safeParse(metricDocument).success).toBe(true);
    for (const root of [
      { ...metricDocument.root, value: { path: ['missing'], type: 'number' } },
      { ...metricDocument.root, value: { path: ['count'], type: 'string' } },
      { ...metricDocument.root, data: { ...metricDocument.root.data, input: { sessionId: 42 } } },
      { ...metricDocument.root, data: { ...metricDocument.root.data, url: 'https://example.com' } },
    ]) expect(PluginDeclarativeDocumentV1Schema.safeParse({ version: 1, root }).success).toBe(false);
    expect(SessionSurfaceDeclarativeDocumentV1Schema.safeParse(metricDocument).success).toBe(false);
  });

  it('admits literal data for shared inert metric content', () => {
    expect(SessionSurfaceDeclarativeDocumentV1Schema.safeParse({ version: 1, root: {
      kind: 'metric', label: 'Checks', data: { kind: 'value', value: 7 }, value: { path: [], type: 'number' },
    } }).success).toBe(true);
  });
  it('freezes only the displayed projection, rejects changed output and never copies credentials', () => {
    const document = PluginDeclarativeDocumentV1Schema.parse(metricDocument);
    if (document.root.kind !== 'metric') throw new Error('Expected metric');
    const frozen = freezePluginDeclarativeDataNodeV1(document.root, { count: 7, privateToken: 'secret' });
    expect(frozen).toEqual({ kind: 'metric', label: 'Checks', data: { kind: 'value', value: 7 }, value: { path: [], type: 'number' } });
    expect(() => freezePluginDeclarativeDataNodeV1(document.root, { count: 'seven', privateToken: 'secret' })).toThrow();
  });

  it('admits one-series chart and typed rows and copies only their displayed scalar fields', () => {
    const data = { ...metricDocument.root.data, outputSchema: { type: 'object', properties: {
      samples: { type: 'array', items: { type: 'object', properties: { day: { type: 'string' }, count: { type: 'number' },
        credential: { type: 'string' } }, required: ['day', 'count'], additionalProperties: false } },
    }, required: ['samples'], additionalProperties: false } };
    const output = { samples: [{ day: 'Mon', count: 3, credential: 'private' }] };
    for (const kind of ['table', 'rows'] as const) {
      const document = PluginDeclarativeDocumentV1Schema.parse({ version: 1, root: { kind, data, rows: ['samples'],
        columns: [{ label: 'Day', field: { path: ['day'], type: 'string' } }, { label: 'Checks', field: { path: ['count'], type: 'number' } }] } });
      if (document.root.kind !== kind) throw new Error('Expected row data');
      expect(freezePluginDeclarativeDataNodeV1(document.root, output).data).toEqual({ kind: 'value', value: [{ c0: 'Mon', c1: 3 }] });
    }
    const chart = { kind: 'chart', label: 'Checks', style: 'bar', data, rows: ['samples'],
      x: { path: ['day'], type: 'string' }, y: { path: ['count'], type: 'number' } };
    const document = PluginDeclarativeDocumentV1Schema.parse({ version: 1, root: chart });
    if (document.root.kind !== 'chart') throw new Error('Expected chart');
    expect(freezePluginDeclarativeDataNodeV1(document.root, output).data).toEqual({ kind: 'value', value: [{ x: 'Mon', y: 3 }] });
    expect(PluginDeclarativeDocumentV1Schema.safeParse({ version: 1, root: { ...chart, y: { path: ['day'], type: 'string' } } }).success).toBe(false);
    expect(PluginDeclarativeDocumentV1Schema.safeParse({ version: 1, root: { ...chart, rows: ['missing'] } }).success).toBe(false);
  });
});

describe('declarative documents that show text from their data', () => {
  const value = (rows: unknown) => ({ kind: 'value', value: { rows } });
  const chart = (x: Record<string, unknown>, extra: Record<string, unknown> = { y: { path: ['n'], type: 'number' } }) => ({
    kind: 'chart', label: 'Visits', style: 'bar', data: value([]), rows: ['rows'], x: { path: ['k'], type: 'string', ...x }, ...extra,
  });

  it('counts a string x axis as text unless it is marked as a period', () => {
    expect(pluginDeclarativeDocumentShowsTextV1(chart({ period: true }))).toBe(false);
    expect(pluginDeclarativeDocumentShowsTextV1(chart({}))).toBe(true);
    expect(pluginDeclarativeDocumentShowsTextV1(chart({ period: true }, { series: { path: ['who'], type: 'string' }, value: { path: ['n'], type: 'number' } }))).toBe(true);
  });

  it('counts string metrics and columns, and leaves numbers alone, anywhere in the tree', () => {
    const metric = (type: string) => ({ kind: 'metric', label: 'Count', data: { kind: 'value', value: 3 }, value: { path: [], type } });
    const table = { kind: 'table', data: value([]), rows: ['rows'], columns: [{ label: 'Page', field: { path: ['p'], type: 'string' } }] };
    expect(pluginDeclarativeDocumentShowsTextV1({ kind: 'stack', children: [metric('number'), { kind: 'text', text: 'Weekly' }] })).toBe(false);
    expect(pluginDeclarativeDocumentShowsTextV1({ kind: 'stack', children: [metric('number'), { kind: 'group', children: [table] }] })).toBe(true);
    expect(pluginDeclarativeDocumentShowsTextV1({ kind: 'stack', path: 'root', children: [{ ...metric('string'), path: 'root.children[0]', order: 0 }] })).toBe(true);
  });

  it('counts a data node it cannot read as text, and rejects the marker off the x axis', () => {
    expect(pluginDeclarativeDocumentShowsTextV1({ kind: 'chart', label: 'Broken' })).toBe(true);
    expect(pluginDeclarativeDocumentShowsTextV1(chart({ period: true }, { y: { path: ['n'], type: 'number', period: true } }))).toBe(true);
  });
});
describe('counted groups', () => {
  it('freezes just the visible mappings, including when a Resource supplies the groups', () => {
    const root = PluginDeclarativeDocumentV1Schema.parse({ version: 1, root: {
      kind: 'countedGroups', label: 'Questions', rows: ['groups'],
      data: { kind: 'resource', resource: { pluginId: 'com.acme.questions', localId: 'groups' },
        inputSchema: { type: 'object' }, outputSchema: { type: 'object', properties: {
          groups: { type: 'array', items: { type: 'object', properties: {
            topic: { type: 'string' }, n: { type: 'integer' }, sample: { type: 'string' }, status: { type: 'string' },
          } } },
        } },
      },
      name: { path: ['topic'], type: 'string' }, count: { path: ['n'], type: 'number' },
      example: { path: ['sample'], type: 'string' }, state: { path: ['status'], type: 'string' },
    } }).root;
    if (root.kind !== 'countedGroups') throw new Error('Expected counted groups');
    const output = { groups: [{ topic: 'Billing', n: 0, sample: 'Refund?', status: 'needsYou', privateNote: 'Do not share' }] };
    const frozen = freezePluginDeclarativeDataNodeV1(root, output);
    expect(frozen.data).toEqual({ kind: 'value', value: [{ name: 'Billing', count: 0, example: 'Refund?', state: 'needsYou' }] });
    expect(PluginDeclarativeDocumentV1Schema.parse({ version: 1, root: frozen }).root).toEqual(frozen);
    const normalized = normalizePluginDeclarativeDocumentV1({
      pluginId: 'com.acme.questions', occurrenceId: 'mounted-questions', actions: [],
      document: { version: 1, root: frozen },
    });
    expect(PluginDeclarativeProjectedNodeV1Schema.parse(normalized.root)).toMatchObject(frozen);
    expect(PluginTranscriptPresentationNodeV1Schema.parse(frozen)).toEqual(frozen);
    const snapshot = projectWidgetSnapshotPreviewV1({
      document: { version: 1, root }, frozenByPath: new Map([['root', frozen]]),
      asOf: '2026-12-29T12:00:00Z', provenance: [],
    });
    expect(snapshot?.document.root).toEqual(frozen);
    expect(pluginDeclarativeDocumentShowsTextV1(frozen)).toBe(true);
    const withoutExample = excludePluginDeclarativeDataFieldsV1(root, field => field.path[0] === 'sample');
    if (!withoutExample) throw new Error('Expected remaining group fields');
    expect(freezePluginDeclarativeDataNodeV1(withoutExample, output).data).toEqual({
      kind: 'value', value: [{ name: 'Billing', count: 0, state: 'needsYou' }],
    });
  });
});
