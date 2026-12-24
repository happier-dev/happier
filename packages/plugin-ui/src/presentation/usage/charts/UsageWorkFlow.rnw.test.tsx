import { act } from 'react';
import { expect, it } from 'vitest';
import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { ChartInteractionProvider, type HappierChartDatum } from '../../data/ChartDatum.js';
import { UsageWorkFlow } from './UsageWorkFlow.js';
import { layoutUsageWorkFlow, usageWorkFlowBandTop, type UsageWorkFlowModel } from './usageWorkFlowLayout.js';

const entry = (id: string) => ({ id, label: id, color: '#007aff' });
const model: UsageWorkFlowModel = {
  agents: [entry('claude'), entry('codex'), entry('no agent')],
  projects: [entry('app'), entry('docs'), entry('no project')],
  outcomes: [entry('merged'), entry('not linked')],
  cells: [
    { agent: 'claude', project: 'app', outcome: 'merged', value: 40 },
    { agent: 'claude', project: 'docs', outcome: 'not linked', value: 10, partial: true },
    { agent: 'codex', project: 'app', outcome: 'not linked', value: 30 },
    { agent: 'codex', project: 'app', outcome: 'merged', value: null },
    { agent: 'no agent', project: 'no project', outcome: 'not linked', value: 20 },
  ],
};
const frame = { columns: [100, 500, 900] as const, nodeWidth: 6, bandsHeight: 200, gap: 18 };
const sum = (values: readonly (number | null)[]) => values.reduce<number>((total, value) => total + (value ?? 0), 0);

it('holds the same total in every column and on both sides, with every rest band named', () => {
  const flow = layoutUsageWorkFlow(model, frame);
  expect(flow.total).toBe(100);
  for (const column of [0, 1, 2]) {
    const nodes = flow.nodes.filter(node => node.column === column);
    expect(sum(nodes.map(node => node.value))).toBe(100);
    expect(sum(nodes.map(node => node.height))).toBeCloseTo(frame.bandsHeight, 6);
    // A whole label line stands between any two neighbours.
    for (const [index, node] of nodes.slice(1).entries()) expect(node.y - (nodes[index]!.y + nodes[index]!.height)).toBeCloseTo(frame.gap, 6);
  }
  for (const side of ['project', 'outcome'] as const) expect(sum(flow.bands.filter(band => band.side === side).map(band => band.value))).toBe(100);
  expect(flow.nodes.map(node => node.entry.id)).toEqual(['claude', 'codex', 'no agent', 'app', 'docs', 'no project', 'merged', 'not linked']);
  // The bands of one node fill it and never lie on each other.
  const app = flow.nodes.find(node => node.entry.id === 'app')!;
  const arriving = flow.bands.filter(band => band.to.id === 'app');
  expect(arriving.map(band => [band.y1 - app.y, band.height])).toEqual([[0, 80], [80, 60]]);
  for (const band of flow.bands) {
    expect(usageWorkFlowBandTop(band, band.x0)).toBe(band.y0);
    expect(usageWorkFlowBandTop(band, band.x1)).toBe(band.y1);
  }
});

it('marks every total an unknown amount belongs to as a least, and never draws the unknown as a zero band', () => {
  const flow = layoutUsageWorkFlow(model, frame);
  const partial = (id: string) => flow.nodes.find(node => node.entry.id === id)!.partial;
  expect(['claude', 'codex', 'app', 'docs', 'merged', 'not linked', 'no agent', 'no project'].map(partial))
    .toEqual([true, true, true, true, true, true, false, false]);
  const unknown = layoutUsageWorkFlow({ ...model, cells: [{ agent: 'claude', project: 'app', outcome: 'merged', value: null }] }, frame);
  expect([unknown.total, unknown.nodes, unknown.bands]).toEqual([0, [], []]);
});

it('reads every band through one keyboard stop and opens the exact amounts as rows', () => {
  const read: string[] = [];
  const renderDatum = (datum: HappierChartDatum, visual: React.ReactNode, _id?: string,
    trigger?: (interaction: { onHoverChange: () => void; onFocusChange: (focused: boolean) => void; onPress: () => void }) => React.ReactNode) =>
    trigger?.({ onHoverChange: () => read.push(datum.label), onFocusChange: focused => { if (focused) read.push(`${datum.label}: ${datum.value}`); }, onPress: () => {} }) ?? visual;
  const view = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={renderDatum}>
    <UsageWorkFlow theme={theme} paint={{ accent: '#007aff', paper: '#fff', dark: false }} width={1000} label="Flow" testID="flow" model={model}
      labels={{ agentColumn: 'Agent', projectColumn: 'Project', outcomeColumn: 'Outcome', amountColumn: 'Tokens',
        amount: (value, least) => value === null ? 'not measured' : `${least ? 'at least ' : ''}${value}`, values: { show: 'Exact values', hide: 'Hide' } }} />
  </ChartInteractionProvider>);
  try {
    const stops = [...view.container.querySelectorAll<HTMLElement>('button,[role="button"]')].filter(node => node.tabIndex === 0);
    expect(stops.map(node => node.getAttribute('aria-label'))).toEqual(['claude: at least 50', 'Flow · Exact values']);
    const plot = stops[0]!;
    act(() => plot.focus());
    for (let step = 0; step < 3; step += 1) act(() => plot.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' })));
    expect(read.at(-1)).toBe('claude → app: 40');
    act(() => plot.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'End' })));
    expect(read.at(-1)).toBe('not linked: at least 60');
    expect(view.container.querySelector('[role="table"]')).toBeNull();
    act(() => stops[1]!.click());
    const rows = [...view.container.querySelectorAll('[role="table"] [role="row"]')].map(row => row.textContent);
    expect(rows).toHaveLength(1 + model.cells.length);
    expect(rows).toContain('no agentno projectnot linked20');
    expect(rows).toContain('codexappmergednot measured');
  } finally { view.unmount(); }
});

it('keeps the names of the rest bands whole beside a long amount', () => {
  const long = { ...model, outcomes: [entry('merged'), { ...entry('not linked'), label: 'Not linked to a PR' }],
    agents: [entry('claude'), entry('codex'), { ...entry('no agent'), label: 'Agent not reported' }] };
  const view = mountThroughReactNativeWeb(<UsageWorkFlow theme={theme} paint={{ accent: '#007aff', paper: '#fff', dark: false }} width={1000} label="Flow"
    testID="flow" model={long} agentMarks={new Map()} labels={{ agentColumn: 'Agent', projectColumn: 'Project', outcomeColumn: 'Outcome', amountColumn: 'Cost',
      amount: (value, least) => `${least ? 'at least ' : ''}$${value}.40`, values: { show: 'Exact values', hide: 'Hide' } }} />);
  try {
    const drawn = [...view.container.querySelectorAll('svg text')].map(node => node.textContent);
    expect(drawn).toEqual(expect.arrayContaining(['Not linked to a PR', 'Agent not reported', 'at least $60.40']));
  } finally { view.unmount(); }
});
