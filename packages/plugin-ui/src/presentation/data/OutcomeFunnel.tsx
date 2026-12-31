import { RankedRows, type RankedRowsProps } from './RankedRows.js';

export type OutcomeFunnelStep = RankedRowsProps['rows'][number];
export type OutcomeFunnelProps = Omit<RankedRowsProps, 'rows'> & Readonly<{ steps: readonly OutcomeFunnelStep[] }>;

const measured = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * Steps in the caller's order, each a bar beside its name with its count (lab d2work "Sessions to merged PRs"). A step
 * that is a part of the one before it says its share of that step; the first, an unknown and a larger step say none. A
 * supplied `total` keeps every share of that whole instead.
 */
export function OutcomeFunnel(props: OutcomeFunnelProps) {
  const { steps, ...rowsProps } = props;
  return <RankedRows {...rowsProps} rows={steps} barBeside rowShares={props.rowShares ?? (props.total != null ? undefined
    : steps.map((step, index) => {
      const before = steps[index - 1]?.value;
      return measured(step.value) && measured(before) && before > 0 && step.value <= before ? step.value / before : null;
    }))} />;
}
