import { useMemo, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { Path, Rect } from 'react-native-svg';

import { ChartDrawing, ChartPlotHitTarget, chartBoundsContain, resolveChartColumnKey, type ChartPlotHit } from '../../data/ChartDatum.js';
import {
  UsageChartColumn, UsageChartValues, UsageDecorativeSvg as Svg, usageChartFitText, usageChartRound as r1,
  useUsageChartSvgText, useUsageChartWidth, type UsageChartBaseProps, type UsageChartValuesLabels,
} from './chartKit.js';
import {
  layoutUsageWorkFlow, usageWorkFlowBandTop, type UsageWorkFlowBand, type UsageWorkFlowModel, type UsageWorkFlowNode,
} from './usageWorkFlowLayout.js';

export type UsageWorkFlowLabels = Readonly<{
  agentColumn: string; projectColumn: string; outcomeColumn: string; amountColumn: string;
  /** An amount as the card says it, "at least" included when part of it is not known; null is an amount nobody knows. */
  amount: (value: number | null, partial: boolean) => string;
  values: UsageChartValuesLabels;
}>;

const NODE_WIDTH = 6;
const BANDS_HEIGHT = 240;
const LABEL_GAP = 8;
/**
 * Every column holds a name and its amount on one line from here on. A narrower card says the amounts where the flow
 * arrives, at its outcomes, and only the names before them (lab `d2work` A); the exact values stay under the chart.
 */
const AMOUNT_LABEL_MIN_WIDTH = 760;
const MARK_PX = 16;
/** Width of one drawn character for its font size: the estimate `usageChartFitText` cuts a name by. */
const CHARACTER_WIDTH = 0.62;

const nodeKey = (node: UsageWorkFlowNode) => `node-${node.column}-${node.entry.id}`;
const bandKey = (band: UsageWorkFlowBand) => `band-${band.side}-${band.from.id}-${band.to.id}`;

function bandPath(band: UsageWorkFlowBand): string {
  // Control points at the thirds make the drawn edge exactly `usageWorkFlowBandTop`, so a pointer finds what it is on.
  const { x0, x1, y0, y1, height } = band;
  const a = r1(x0 + (x1 - x0) / 3), b = r1(x0 + (x1 - x0) * 2 / 3);
  return `M${r1(x0)},${r1(y0)}C${a},${r1(y0)} ${b},${r1(y1)} ${r1(x1)},${r1(y1)}V${r1(y1 + height)}`
    + `C${b},${r1(y1 + height)} ${a},${r1(y0 + height)} ${r1(x0)},${r1(y0 + height)}Z`;
}

/**
 * Agent → Project → outcome (lab `d2work` A): how much of each Agent's usage went into which Project, and what came of
 * it. A band's width is its amount, in the page's measure. Bands leave an Agent in its colour and arrive at an outcome
 * in that outcome's. Every name stands beside its node; the exact amounts open under the chart.
 */
export function UsageWorkFlow(props: UsageChartBaseProps & Readonly<{
  model: UsageWorkFlowModel; labels: UsageWorkFlowLabels; agentMarks?: ReadonlyMap<string, ReactNode>;
}>) {
  const { model, labels, testID } = props;
  const [width, onLayout] = useUsageChartWidth(props.width);
  const svgText = useUsageChartSvgText(props.theme);
  const fontSize = svgText.styles.body.fontSize ?? 13;
  const lineHeight = Math.ceil(fontSize * 1.35);
  const [selected, setSelected] = useState<string | null>(null);
  const [current, setCurrent] = useState(0);
  const showAmounts = width !== null && width >= AMOUNT_LABEL_MIN_WIDTH;
  const markRoom = props.agentMarks ? MARK_PX + LABEL_GAP : 0;
  const amountRoom = (node: UsageWorkFlowNode) => showAmounts || node.column === 2
    ? labels.amount(node.value, node.partial).length * fontSize * CHARACTER_WIDTH + LABEL_GAP : 0;
  // An edge column is as wide as its own longest line, so a name is cut only where the bands would lose their room. An
  // outcome says a state in words and carries its amount behind it, so a wide card gives it more than a name, as far as
  // the Projects' names and amounts beside their nodes stay whole.
  const sums = useMemo(() => layoutUsageWorkFlow(model, { columns: [0, 0, 0], nodeWidth: 0, bandsHeight: 1, gap: 0 }).nodes, [model]);
  const edgeRoom = (column: 0 | 2, most: number) => width === null ? 0 : Math.min(Math.round(most), Math.ceil(Math.max(0, ...sums.filter(node => node.column === column)
    .map(node => (node.entry.label.length + 0.5) * fontSize * CHARACTER_WIDTH + amountRoom(node))) + LABEL_GAP + (column === 0 ? markRoom : 0)));
  const projectRoom = Math.max(0, ...sums.filter(node => node.column === 1)
    .map(node => (node.entry.label.length + 2.5 + labels.amount(node.value, node.partial).length) * fontSize * CHARACTER_WIDTH + 2 * LABEL_GAP));
  const share = (width ?? 0) * 0.32;
  const left = edgeRoom(0, share);
  const right = edgeRoom(2, showAmounts ? Math.max(share, Math.min((width ?? 0) * 0.46, (width ?? 0) - left - 2 * projectRoom)) : (width ?? 0) * 0.4);
  const flow = useMemo(() => width === null ? null : layoutUsageWorkFlow(model, {
    columns: [left, Math.round((left + width - right - NODE_WIDTH) / 2), width - right - NODE_WIDTH],
    nodeWidth: NODE_WIDTH, bandsHeight: BANDS_HEIGHT, gap: lineHeight,
  }), [left, lineHeight, model, right, width]);
  // Half a line above and below keeps the first and last name whole.
  const inset = Math.ceil(lineHeight / 2);
  const height = (flow?.height ?? BANDS_HEIGHT) + 2 * inset;
  const projectLabels = new Map(width === null ? [] : (flow?.nodes ?? []).filter(node => node.column === 1).map(node => {
    const figure = showAmounts ? labels.amount(node.value, node.partial) : undefined;
    const figureLength = figure === undefined ? 0 : figure.length + 2;
    const center = inset + node.y + node.height / 2;
    const x = node.x + NODE_WIDTH + LABEL_GAP;
    const characterWidth = fontSize * CHARACTER_WIDTH;
    // The amount keeps its own room. The hit uses the same fitted line as the ink.
    const text = usageChartFitText(node.entry.label, (width - left - right) / 2 - 2 * LABEL_GAP - figureLength * characterWidth, fontSize);
    return [node, {
      line: { x, y: r1(center + fontSize * 0.35), size: 'body', tone: 'text', halo: props.paint.paper, figure, text } as const,
      bounds: { x, y: center - lineHeight / 2, width: (text.length + figureLength) * characterWidth, height: lineHeight },
    }] as const;
  }));
  const nodeHit = (node: UsageWorkFlowNode): ChartPlotHit => ({ key: nodeKey(node), testID: testID ? `${testID}-${nodeKey(node)}` : undefined,
    bounds: { x: node.x, y: inset + node.y, width: NODE_WIDTH, height: Math.max(1, node.height) },
    datum: { label: node.entry.label, value: labels.amount(node.value, node.partial), color: node.entry.color } });
  const bandHit = (band: UsageWorkFlowBand): ChartPlotHit => {
    const middle = (band.x0 + band.x1) / 2;
    return { key: bandKey(band), testID: testID ? `${testID}-${bandKey(band)}` : undefined,
      bounds: { x: middle - 4, y: inset + usageWorkFlowBandTop(band, middle), width: 8, height: Math.max(1, band.height) },
      datum: { label: `${band.from.label} → ${band.to.label}`, value: labels.amount(band.value, band.partial),
        color: band.side === 'project' ? band.from.color : band.to.color } };
  };
  // Reading order for the arrow keys: the Agents, where they went, the Projects, what came of them, the outcomes.
  const hits = flow === null ? [] : [
    ...flow.nodes.filter(node => node.column === 0).map(nodeHit), ...flow.bands.filter(band => band.side === 'project').map(bandHit),
    ...flow.nodes.filter(node => node.column === 1).map(nodeHit), ...flow.bands.filter(band => band.side === 'outcome').map(bandHit),
    ...flow.nodes.filter(node => node.column === 2).map(nodeHit)];
  const focused = hits[Math.min(current, hits.length - 1)];
  const hitAt = (x: number, pointerY: number): ChartPlotHit | undefined => {
    if (!flow) return undefined;
    for (const [node, { bounds }] of projectLabels) {
      if (chartBoundsContain(bounds, x, pointerY)) return nodeHit(node);
    }
    const y = pointerY - inset;
    // The last band drawn lies on top; a thin one keeps a few pixels to point at.
    const reach = (thickness: number) => Math.max(0, 3 - thickness / 2);
    const band = [...flow.bands].reverse().find(entry => {
      if (x < entry.x0 || x > entry.x1) return false;
      const top = usageWorkFlowBandTop(entry, x);
      return y >= top - reach(entry.height) && y < top + entry.height + reach(entry.height);
    });
    if (band) return bandHit(band);
    // A node answers on its bar and on its own label line beside it.
    const node = flow.nodes.find(entry => {
      const from = entry.column === 0 ? 0 : entry.x, to = entry.column === 2 ? width ?? 0 : entry.x + NODE_WIDTH;
      const half = Math.max(entry.height, lineHeight) / 2, middle = entry.y + entry.height / 2;
      return x >= from && x <= to && y >= middle - half && y < middle + half;
    });
    return node ? nodeHit(node) : undefined;
  };
  // A selected Agent, Project or outcome lights every band it takes part in, as a selected band lights itself.
  const lit = (band: UsageWorkFlowBand) => {
    const [from, to] = band.side === 'project' ? [0, 1] : [1, 2];
    return selected !== null && [bandKey(band), `node-${from}-${band.from.id}`, `node-${to}-${band.to.id}`].includes(selected);
  };
  return <UsageChartColumn testID={testID} onLayout={onLayout}>
    <ChartDrawing accessibilityLabel={props.label} style={{ height, width: width ?? undefined }}>
      {flow && width !== null ? <Svg width={width} height={height}>
        {flow.bands.map(band => <Path key={bandKey(band)} testID={testID ? `${testID}-path-${bandKey(band)}` : undefined}
          d={bandPath({ ...band, y0: band.y0 + inset, y1: band.y1 + inset, height: Math.max(0.75, band.height) })}
          fill={band.side === 'project' ? band.from.color : band.to.color} fillOpacity={lit(band) ? 0.55 : 0.28} />)}
        {flow.nodes.map(node => <Rect key={nodeKey(node)} x={node.x} y={r1(inset + node.y)} width={NODE_WIDTH}
          height={r1(Math.max(1.5, node.height))} rx={1.5} fill={node.entry.color} stroke={selected === nodeKey(node) ? props.theme.colors.text : 'none'} />)}
        {flow.nodes.flatMap(node => {
          const key = nodeKey(node);
          const projectLabel = projectLabels.get(node);
          if (projectLabel) return [svgText.draw(projectLabel.line, key)];
          const y = r1(inset + node.y + node.height / 2 + fontSize * 0.35);
          const amount = labels.amount(node.value, node.partial);
          const start = node.column === 0 ? markRoom : node.x + NODE_WIDTH + LABEL_GAP;
          const end = node.column === 0 ? node.x - LABEL_GAP : width;
          const name = { x: start, y, size: 'body', tone: 'text', text: usageChartFitText(node.entry.label, end - start - amountRoom(node), fontSize) } as const;
          if (!showAmounts && node.column === 0) return [svgText.draw(name, key)];
          // An Agent's amount stands at its node, an outcome's straight after its name: each beside the bands it sums.
          return node.column === 2 ? [svgText.draw({ ...name, figure: amount }, key)]
            : [svgText.draw(name, key), svgText.draw({ x: end, y, size: 'body', anchor: 'end', tone: 'secondary', text: amount }, `${key}-amount`)];
        })}
      </Svg> : null}
      {flow && props.agentMarks ? flow.nodes.flatMap(node => {
        const mark = node.column === 0 ? props.agentMarks!.get(node.entry.id) : undefined;
        return mark ? [<View key={nodeKey(node)} pointerEvents="none" aria-hidden style={{ position: 'absolute', left: 0,
          top: inset + node.y + node.height / 2 - MARK_PX / 2 }}>{mark}</View>] : [];
      }) : null}
      {width !== null && focused ? <ChartPlotHitTarget width={width} height={height} testID={testID ? `${testID}-plot` : undefined} hitAt={hitAt}
        onSelect={key => { setSelected(key); setCurrent(Math.max(0, hits.findIndex(hit => hit.key === key))); }}
        keyboard={{ hit: { ...focused, testID: testID ? `${testID}-select` : undefined }, selected: selected === focused.key, nativeAdjustable: true,
          move: key => {
            const native = key === 'increment' ? 'ArrowRight' : key === 'decrement' ? 'ArrowLeft' : key;
            const next = resolveChartColumnKey(native, Math.min(current, hits.length - 1), hits.length);
            if (next === null) return false;
            setCurrent(next);
            setSelected(hits[next]!.key);
            return true;
          } }} /> : null}
    </ChartDrawing>
    <UsageChartValues theme={props.theme} label={props.label} labels={labels.values} testID={testID} hasRows={model.cells.length > 0}
      table={() => {
        const name = (entries: UsageWorkFlowModel['agents']) => {
          const byId = new Map(entries.map(entry => [entry.id, entry.label]));
          return (id: string) => byId.get(id) ?? id;
        };
        const agent = name(model.agents), project = name(model.projects), outcome = name(model.outcomes);
        return { columns: [{ label: labels.agentColumn }, { label: labels.projectColumn }, { label: labels.outcomeColumn },
          { label: labels.amountColumn, trailing: true }],
        rows: model.cells.map(cell => [agent(cell.agent), project(cell.project), outcome(cell.outcome),
          labels.amount(cell.value, cell.partial === true)]) };
      }} />
  </UsageChartColumn>;
}
