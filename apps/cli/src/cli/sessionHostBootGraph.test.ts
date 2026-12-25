import { beforeAll, describe, expect, it } from 'vitest';

import { eagerSourceModules, readSourceModuleInputs, type SourceModuleInputs } from '@/testkit/sourceModuleGraph';

const command = 'src/cli/commands/sessionHost.ts';
const configEntry = 'src/configuration.ts';
const hostEntry = 'src/agent/runtime/lifecycle/sessionHost.ts';

describe('session-host and configuration cold boot import graph', () => {
  let inputs: SourceModuleInputs;

  beforeAll(async () => {
    inputs = await readSourceModuleInputs([command, configEntry, hostEntry]);
  }, 180_000);

  it('loads the Session host readiness modules through a shared module and leaves Session work deferred', () => {
    const deferred = inputs[command]?.imports.filter(dep => !dep.external && dep.kind === 'dynamic-import') ?? [];
    const readinessModules = [
      'src/agent/runtime/lifecycle/sessionHost.ts',
      'src/agent/runtime/lifecycle/sessionHostCredentialHold.ts',
      'src/api/connection/runWithRunnerHomeTransport.ts',
      'src/persistence.ts',
      'src/ui/logger.ts',
    ];
    expect(deferred.filter(dep => readinessModules.includes(dep.path))).toEqual([]);
    const shared = deferred.find(dep => dep.path === 'src/cli/commands/sessionHostReadiness.ts');
    expect(shared).toBeDefined();
    const ready = [...eagerSourceModules(inputs, [shared!.path])];
    expect(ready).toEqual(expect.arrayContaining(readinessModules));
    expect(ready.filter(path => path.endsWith('src/cli/parseArgs.ts') || path.endsWith('runHostSessionRuntime.ts'))).toEqual([]);
  });

  it('keeps parseArgs and the root @happier-dev/agents barrel out of configuration and sessionHost', () => {
    const configGraph = [...eagerSourceModules(inputs, [configEntry])];
    const sessionHostGraph = [...eagerSourceModules(inputs, [hostEntry])];

    expect(sessionHostGraph.filter(path => path.endsWith('src/api/session/sharedAccountUpdatesSocket.ts')),
      'a cold host does not load the socket implementation before accepting a Session').toEqual([]);

    for (const [name, graph] of [
      ['configuration', configGraph],
      ['sessionHost', sessionHostGraph],
    ] as const) {
      expect(
        graph.filter((p) => p.endsWith('src/cli/parseArgs.ts') || p.endsWith('packages/agents/src/index.ts')),
        `${name} static closure must not pull parseArgs or @happier-dev/agents root barrel`,
      ).toEqual([]);
    }
  });
});
