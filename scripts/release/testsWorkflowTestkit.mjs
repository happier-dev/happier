// Shared expectations for contract tests that read .github/workflows/tests.yml.
import { readFileSync } from 'node:fs';
import YAML from 'yaml';

// The automatic affected Gate replaces ordinary jobs on its admitted refs;
// explicit reusable selection keeps each job's own boundary underneath it.
const workflow = YAML.parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
const admission = workflow.jobs['gate-prepare'].if.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
export const V03_GATE_SKIP = `(!(${admission}))`;

/** Returns an ordinary job's own `if` with the v0.3 Gate skip prefix removed (unchanged when absent). */
export function withoutV03GateSkip(expression) {
  // The CLI parts also run when the core preparation, whose packages they take, failed or did not run.
  const withoutPreparation = "${{ !cancelled() && needs.ci_plan.result == 'success' && (";
  if (typeof expression === 'string' && expression.startsWith(withoutPreparation) && expression.endsWith(') }}')) {
    expression = `\${{ ${expression.slice(withoutPreparation.length, -') }}'.length)} }}`;
  }
  // The partitioned host jobs also carry a manual v0.3 run that has no baseline.
  const wholeTree = "${{ needs.ci_plan.outputs.whole_tree == 'true' || (";
  if (typeof expression === 'string' && expression.startsWith(wholeTree) && expression.endsWith(') }}')) {
    expression = `\${{ ${expression.slice(wholeTree.length, -') }}'.length)} }}`;
  }
  const prefix = `\${{ ${V03_GATE_SKIP} && (`;
  if (typeof expression !== 'string' || !expression.startsWith(prefix) || !expression.endsWith(') }}')) return expression;
  return `\${{ ${expression.slice(prefix.length, -') }}'.length)} }}`;
}
