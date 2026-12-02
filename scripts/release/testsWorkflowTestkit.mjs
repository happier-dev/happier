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
  const prefix = `\${{ ${V03_GATE_SKIP} && (`;
  if (typeof expression !== 'string' || !expression.startsWith(prefix) || !expression.endsWith(') }}')) return expression;
  return `\${{ ${expression.slice(prefix.length, -') }}'.length)} }}`;
}
