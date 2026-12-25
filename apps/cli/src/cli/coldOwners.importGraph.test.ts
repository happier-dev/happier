import { beforeAll, describe, expect, it } from 'vitest';

import { eagerSourceModules, readSourceModuleInputs, type SourceModuleInputs } from '@/testkit/sourceModuleGraph';

const hostEntry = 'src/agent/runtime/session/loop/runHostSessionRuntime.ts';
const claudeEntry = '../../packages/plugins/claude/src/agent/runtime/nativeRuntime.ts';

// V8 precise coverage of the shipped daemon and session host over boot, idle,
// spawn, turns and Stop (P03-CODE-COVERAGE) found these owners loaded at start
// but never executed. Each loads on first use at its real entry point instead.
// Every module a process loads keeps its source text, module record and loader
// cache entries for the process lifetime.
const HOST_COLD = [
  // Account plugin execution: only a credentialed plugin Action reads it.
  'src/plugins/runtime/resolveExecutablePluginRuntimeRegistry.ts',
  // Approval execution-origin currentness: only an approved operation checks it.
  'src/daemon/externalActions/daemonExternalActionTargetResolver.ts',
  // Agent preflight/install probes: a rare capabilities RPC.
  'src/capabilities/probes/agentPreflight.ts',
] as const;
// The Claude plugin runtime loads as its own plugin entry in both processes.
const CLAUDE_RUNTIME_COLD = [
  // Unified terminal runtime: only when that terminal runtime is selected.
  'claude/src/agent/runtime/terminal/unified/nativeSession.ts',
] as const;
// The daemon's cold owners are pinned on the single CLI graph in `daemonStartGraph.test.ts`.

describe('owners that the session host and the Claude plugin runtime never run at start', () => {
  let inputs: SourceModuleInputs;

  beforeAll(async () => {
    inputs = await readSourceModuleInputs([hostEntry, claudeEntry]);
  }, 240_000);

  it.each([
    { name: 'session host', entry: hostEntry, owners: HOST_COLD },
    { name: 'Claude plugin runtime', entry: claudeEntry, owners: CLAUDE_RUNTIME_COLD },
  ])('stays out of the $name start graph', ({ entry, owners }) => {
    const eager = [...eagerSourceModules(inputs, [entry])];
    for (const owner of owners) {
      expect(Object.keys(inputs).some(path => path.replaceAll('\\', '/').endsWith(owner)), `${owner} is still bundled`).toBe(true);
    }
    expect(owners.filter(owner => eager.some(path => path.replaceAll('\\', '/').endsWith(owner)))).toEqual([]);
  });
});
