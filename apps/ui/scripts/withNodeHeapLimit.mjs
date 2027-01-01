#!/usr/bin/env node
import { pathToFileURL } from 'node:url';

const HEAP_LIMIT_REGEX = /(^|\s)--max[-_]old[-_]space[-_]size(?:=|\s+)(\d+)(?=\s|$)/g;

export function hasMaxOldSpaceSize(nodeOptions) {
  return String(nodeOptions ?? '').search(HEAP_LIMIT_REGEX) !== -1;
}

export function upsertMaxOldSpaceSize(nodeOptions, sizeMb, { enforceMinimum = false } = {}) {
  const base = String(nodeOptions ?? '').trim();
  if (sizeMb === undefined) return base;

  const desired = `--max-old-space-size=${sizeMb}`;
  const inherited = [...base.matchAll(HEAP_LIMIT_REGEX)].at(-1);
  if (!inherited) return base ? `${base} ${desired}` : desired;
  if (!enforceMinimum || Number(inherited[2]) >= sizeMb) return base;

  const end = inherited.index + inherited[0].length;
  return `${base.slice(0, inherited.index)}${inherited[1]}${desired}${base.slice(end)}`;
}

// Node owns the default heap allocation. Only an explicit UI override adds a flag;
// inherited NODE_OPTIONS already carries an execution/job allocation when supplied.
export function resolveMaxOldSpaceSizeMb(env) {
  const raw = String(env?.HAPPIER_UI_TEST_MAX_OLD_SPACE_SIZE_MB ?? '').trim();
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : undefined;
}

async function main(argv) {
  const command = argv[2];
  const args = argv.slice(3);
  if (!command) {
    // eslint-disable-next-line no-console
    console.error('Usage: node scripts/withNodeHeapLimit.mjs <command> [...args]');
    process.exit(1);
  }

  // Release scripts import the rules above and must not load the test process owner.
  const { resolveSignalExitCode, runManagedChildCommand } = await import('../../../scripts/testing/process/managedChildLifecycle.mjs');
  const sizeMb = resolveMaxOldSpaceSizeMb(process.env);
  const nextNodeOptions = upsertMaxOldSpaceSize(process.env.NODE_OPTIONS, sizeMb);

  const result = await runManagedChildCommand({
    command,
    args,
    spawnOptions: {
      env: {
        ...process.env,
        NODE_OPTIONS: nextNodeOptions,
      },
      stdio: 'inherit',
    },
    cleanupPollMs: 25,
    signalCleanupGraceMs: 0,
    exitCleanupGraceMs: 1_000,
    parentWatchdogPollMs: Number.parseInt(process.env.HAPPIER_TEST_PARENT_WATCHDOG_MS ?? '1000', 10),
  });

  if (!result.ok) {
    throw result.error;
  }

  if (result.signal) {
    process.exit(resolveSignalExitCode(result.signal));
    return;
  }
  process.exit(result.code ?? 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main(process.argv);
}
