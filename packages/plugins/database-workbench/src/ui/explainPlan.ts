/**
 * PostgreSQL's text plan (`EXPLAIN (FORMAT TEXT)`, with or without ANALYZE) read as steps: what each step does, on
 * what, its estimated cost and rows, and its measured time and rows when the plan was run. Each step's own share is
 * its total less its children's, so the steps' shares add up to the plan's. A plan this does not recognise (another
 * engine's, or none) reads as `null` and stays text.
 */
export type ExplainPlanStep = Readonly<{
  depth: number;
  /** "Seq Scan", "Hash Join", "Index Scan Backward". */
  operation: string;
  /** What the step reads, when it names it: "invoices i", "invoices_due_at_idx on invoices". */
  object: string | null;
  /** The step's condition and key lines ("Filter: (status = 'open'::text)"), as the engine wrote them. */
  details: readonly string[];
  estimate: Readonly<{ cost: number; rows: number }>;
  /** Measured by running it (ANALYZE): total time over every loop, and rows per loop. */
  actual: Readonly<{ ms: number; rows: number; loops: number }> | null;
  /** The step's own part of the plan's cost (or measured time), without its children's. */
  own: number;
}>;

export type ExplainPlan = Readonly<{
  steps: readonly ExplainPlanStep[];
  /** Whether the plan was run (ANALYZE): shares and the headline are then measured time, else estimated cost. */
  measured: boolean;
  planningMs: number | null;
  executionMs: number | null;
}>;

const NODE =
  /^(\s*)(?:->\s+)?(.+?)\s+\(cost=([\d.]+)\.\.([\d.]+) rows=(\d+) width=\d+\)(?:\s+\((?:actual time=[\d.]+\.\.([\d.]+) rows=(\d+(?:\.\d+)?) loops=(\d+)|(never executed))\))?\s*$/u;
const TIMING = /^(Planning|Execution) Time:\s+([\d.]+) ms$/u;
const OBJECT = /\s(?:on|using)\s/u;

type Draft = {
  depth: number;
  indent: number;
  operation: string;
  object: string | null;
  details: string[];
  estimate: { cost: number; rows: number };
  actual: { ms: number; rows: number; loops: number } | null;
  children: number[];
};

export function parsePostgresqlTextPlan(text: string): ExplainPlan | null {
  const drafts: Draft[] = [];
  const open: number[] = [];
  let planningMs: number | null = null;
  let executionMs: number | null = null;
  for (const line of text.split(/\r?\n/u)) {
    if (line.trim() === '') continue;
    const node = NODE.exec(line);
    if (!node) {
      const timing = TIMING.exec(line.trim());
      if (timing) {
        if (timing[1] === 'Planning') planningMs = Number(timing[2]);
        else executionMs = Number(timing[2]);
      } else drafts[drafts.length - 1]?.details.push(line.trim());
      continue;
    }
    const indent = node[1]!.length;
    while (open.length > 0 && drafts[open[open.length - 1]!]!.indent >= indent)
      open.pop();
    const parent = open[open.length - 1];
    const name = node[2]!;
    const split = OBJECT.exec(name);
    const at = drafts.length;
    drafts.push({
      depth: open.length,
      indent,
      operation: split ? name.slice(0, split.index) : name,
      object: split ? name.slice(split.index + split[0].length) : null,
      details: [],
      estimate: { cost: Number(node[4]), rows: Number(node[5]) },
      actual:
        node[6] !== undefined
          ? {
              ms: Number(node[6]) * Number(node[8]),
              rows: Number(node[7]),
              loops: Number(node[8]),
            }
          : node[9] !== undefined
            ? { ms: 0, rows: 0, loops: 0 }
            : null,
      children: [],
    });
    if (parent !== undefined) drafts[parent]!.children.push(at);
    open.push(at);
  }
  if (drafts.length === 0) return null;
  const measured = drafts.every((draft) => draft.actual !== null);
  const total = (draft: Draft) =>
    measured ? draft.actual!.ms : draft.estimate.cost;
  return {
    measured,
    planningMs,
    executionMs,
    steps: drafts.map((draft) => ({
      depth: draft.depth,
      operation: draft.operation,
      object: draft.object,
      details: draft.details,
      estimate: draft.estimate,
      actual: draft.actual,
      own: Math.max(
        0,
        total(draft) -
          draft.children.reduce((sum, child) => sum + total(drafts[child]!), 0),
      ),
    })),
  };
}
