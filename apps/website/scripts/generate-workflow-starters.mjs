/**
 * Generates the /features/workflows starter and session-habit graphs from the app's own owners, so the page never carries
 * a hand-copied list of the built-in examples:
 *
 *   - Starters: `WORKFLOW_STARTER_EXAMPLES_V1` (packages/protocol/src/workflows/builtins/examples.ts). Each example's
 *               blocks are walked into a small graph (agent steps with their role, Actions, waits, If, loops, parallel
 *               branches); its trigger seed (schedule, session event, plugin event) becomes the first node.
 *   - Habits:   the examples `workflowStarterRequiresSession` marks as bound to one Session (the same owner the app uses).
 *   - Copy:     titles and descriptions from the English translations the app shows in the example picker
 *               (apps/ui/sources/text/translations/workflowExamplesTranslations.shared.ts).
 *
 * Output (committed, rewritten only when its bytes change): src/r11/generated/workflow-starters.js
 *
 * Run from apps/website (the same source runtime as generate-actions-catalog.mjs):
 *   node --conditions=happier-source --import ../../packages/cli-common/registerSourceRuntime.mjs scripts/generate-workflow-starters.mjs
 *   add --check to exit 1 when the committed file is stale.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { writeChangedFileSync } from './writeChangedFile.mjs';

const websiteRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = `${websiteRoot}src/r11/generated/workflow-starters.js`;
const load = (rel) => import(pathToFileURL(`${repoRoot}${rel}`).href);

const { WORKFLOW_STARTER_EXAMPLES_V1, workflowStarterRequiresSession } =
  await load('packages/protocol/src/workflows/builtins/examples.ts');
const { BUILTIN_WORKFLOW_CATALOG_V1 } =
  await load('packages/protocol/src/workflows/builtins/catalog.ts');
const { workflowExamplesTranslationsEnglish } = await load(
  'apps/ui/sources/text/translations/workflowExamplesTranslations.shared.ts',
);
const COPY = workflowExamplesTranslationsEnglish.en;

/* ═══ Website-owned presentation: how a fact reads on the page, never a copy of the fact itself ═══ */
const ROLE = {
  orchestrator: 'Orchestrator',
  planner: 'Planner',
  builder: 'Builder',
  reviewer: 'Reviewer',
  judge: 'Judge',
  second_opinion: 'Second opinion',
  scout: 'Scout',
  approval_reviewer: 'Approval reviewer',
};
const CRON = (expr) => {
  const m = /^(\d+) (\d+) \* \* (\*|\d)$/.exec(expr);
  if (!m) return 'On a schedule';
  const time = `${m[2].padStart(2, '0')}:${m[1].padStart(2, '0')}`;
  const day = {
    '*': 'Every day',
    0: 'Sundays',
    1: 'Mondays',
    2: 'Tuesdays',
    3: 'Wednesdays',
    4: 'Thursdays',
    5: 'Fridays',
    6: 'Saturdays',
  }[m[3]];
  return `${day} at ${time}`;
};
const SESSION_EVENT = {
  userActionRequired: 'The agent needs you',
  parentTurnCompleted: 'A turn ends',
  parentTurnFailed: 'A turn ends',
  parentTurnCancelled: 'A turn ends',
};
// Plugin events by their plugin-local id; an unknown one reads as the plugin's own event and is reported below.
const PLUGIN_EVENT = {
  'automation/pull-request-checks-completed-v1': ['m:github', 'PR checks complete'],
  'automation/pull-request-checks-failed-v1': ['m:github', 'PR checks fail'],
  'automation/pull-request-lifecycle-v1': ['m:github', 'A pull request opens'],
  'issue-transition': ['m:sentry', 'A new Sentry issue'],
  'folder-file-arrived': ['folder', 'A file arrives in a folder'],
};
const unknown = [];

function trigger(ex) {
  const t = ex.triggerSeed,
    e = ex.eventSeed;
  if (t?.kind === 'schedule')
    return {
      g: 'clock',
      label: CRON(t.schedule.scheduleExpr),
      note: t.enabled ? 'on' : 'turn it on',
    };
  if (t?.kind === 'sessionLifecycle')
    return {
      g: 'sessions',
      label: SESSION_EVENT[t.events[0]] ?? 'A session event',
      note: 'in this session',
    };
  if (e) {
    const known = PLUGIN_EVENT[e.eventRef.localId];
    if (!known && !/label/i.test(e.eventRef.localId))
      unknown.push(e.eventRef.localId);
    const [g, label] = known ?? ['tag', 'A Task gets a label'];
    return { g, label, note: 'event' };
  }
  return { g: 'pointer', label: 'Run now', note: 'or add a trigger' };
}

const actionGlyph = (id) =>
  id.startsWith('notifications.')
    ? 'bell'
    : id.startsWith('deployments.')
      ? 'rocket'
      : id.startsWith('machines.command') || id.startsWith('machines.services')
        ? 'terminal'
        : id.startsWith('machines.')
          ? 'server'
          : id.startsWith('tasks.')
            ? 'plan'
            : id.startsWith('backups.') || id.includes('backup')
              ? 'database'
              : id.startsWith('scm.') || id.includes('pull')
                ? 'branch'
                : 'rocket';

/** Walks blocks into nodes: { k: agent | action | you | if | loop | lanes | workflow, label, note, kids? }. */
function walk(blocks) {
  return blocks.map((b) => {
    switch (b.kind) {
      case 'step':
        return {
          k: 'agent',
          g: 'agent',
          label: b.name,
          note: `${ROLE[b.execution?.roleId] ?? 'Agent'} role${b.execution?.permissionMode === 'read-only' ? ' · read-only' : ''}`,
        };
      case 'action':
        return {
          k: 'action',
          g: actionGlyph(b.actionId),
          label: b.name,
          note: 'Happier Action',
        };
      case 'wait':
        return { k: 'you', g: 'review', label: b.name, note: 'waits for you' };
      case 'workflow':
        return {
          k: 'workflow',
          g: 'workflow',
          label: b.name,
          note: 'runs a Workflow',
        };
      case 'if':
        return {
          k: 'if',
          g: 'branch',
          label: b.name || 'If',
          note: 'branch',
          kids: walk([...b.then, ...b.otherwise]),
        };
      case 'loop':
        return {
          k: 'loop',
          g: 'pulse',
          label: b.name || 'Repeat',
          note:
            b.repetition?.kind === 'items'
              ? 'for each item'
              : 'repeat until done',
          kids: walk(b.body ?? []),
        };
      case 'parallel':
        return {
          k: 'lanes',
          g: 'subagents',
          label: b.name || 'Side by side',
          note: `${b.branches.length} lanes`,
          kids: b.branches.map((br) => ({
            k: 'lane',
            label: br.name,
            kids: walk(br.blocks ?? []),
          })),
        };
      default:
        unknown.push(`block:${b.kind}`);
        return { k: 'agent', g: 'agent', label: b.name ?? b.kind, note: '' };
    }
  });
}

// Flatten to what a small card can show: top-level nodes, nested kids as one indented line each (first two per parent).
function flatten(nodes, depth = 0, out = []) {
  for (const n of nodes) {
    if (n.k === 'lane') {
      out.push({
        k: 'lane',
        g: 'branch',
        label: n.label,
        note: n.kids.map((c) => c.label).join(' → '),
        depth,
      });
      continue;
    }
    out.push({ k: n.k, g: n.g, label: n.label, note: n.note, depth });
    if (n.kids) flatten(n.kids.slice(0, 3), depth + 1, out);
  }
  return out;
}

const copyKey = (ex) => ex.titleKey.split('.')[2];
const items = WORKFLOW_STARTER_EXAMPLES_V1.map((ex) => {
  const c = COPY[copyKey(ex)];
  const nodes = flatten(walk(ex.definition.blocks));
  return {
    key: ex.key,
    title: c.title,
    text: c.description,
    session: workflowStarterRequiresSession(ex),
    trigger: trigger(ex),
    nodes,
    steps: nodes.filter((n) => n.depth === 0).length,
  };
});

if (unknown.length)
  console.warn(
    `workflow-starters: presented generically: ${[...new Set(unknown)].join(', ')}`,
  );

const body = `// GENERATED by scripts/generate-workflow-starters.mjs from packages/protocol/src/workflows/builtins/examples.ts and the
// app's English example copy. Do not edit; re-run the generator.
export const BUILTIN_WORKFLOW_COUNT = ${BUILTIN_WORKFLOW_CATALOG_V1.length};
export const WORKFLOW_STARTERS = ${JSON.stringify(items, null, 1)};
`;
const check = process.argv.includes('--check');
let stale = false;
try { stale = readFileSync(OUT, 'utf8') !== body; } catch { stale = true; }
if (check) {
  if (stale) { console.error('workflow-starters.js is stale: re-run the generator.'); process.exit(1); }
} else writeChangedFileSync(OUT, body);
console.log(`workflow-starters: ${items.length} starters, ${items.filter((i) => i.session).length} session habits${stale ? (check ? '' : ' (written)') : ' (unchanged)'}`);
