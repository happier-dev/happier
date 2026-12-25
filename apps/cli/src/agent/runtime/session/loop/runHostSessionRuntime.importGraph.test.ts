import { expect, it } from 'vitest';

import { eagerSourceModules, readSourceModuleInputs } from '@/testkit/sourceModuleGraph';

// Every Runner evaluates this static graph at start, and each module stays resident.
// HTTP servers (Fastify) and the Undici client belong to rare paths (a shared Provider
// run, the Session MCP client side, API-token automation custody); they load on first use.
it('keeps server and client HTTP stacks out of the Runner start graph', async () => {
  const entryPoint = 'src/agent/runtime/session/loop/runHostSessionRuntime.ts';
  // Workspace packages are part of the Runner bundle, so their edges count too.
  const inputs = await readSourceModuleInputs([entryPoint]);
  const eager = eagerSourceModules(inputs, [entryPoint]);
  const startupUnrelatedEntries = [
    'src/daemon/agentIsolation/agentIsolationNativeIdentity.ts',
    'src/rpc/handlers/fileSystem/filesystemEffectChannel.ts',
    'src/mcp/startHappyServer.ts',
    'src/rpc/handlers/sessionLifecycle.ts',
    'src/agent/runtime/session/follow/discussionFollowInput.ts',
    'src/agent/runtime/session/follow/sessionFollowSourceHydrator.ts',
    'src/agent/runtime/session/realtime/admitNativeRealtimeInput.ts',
    'src/agent/runtime/checkpoints/repositoryCheckpointPromptLifecycle.ts',
  ];
  expect(startupUnrelatedEntries.filter(path => eager.has(path))).toEqual([]);
  const packageOf = (path: string) => /.*node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path.replaceAll('\\', '/'))?.[1];
  const coldPackages = ['fastify', 'undici'];
  // The packages are still bundled behind their first-use imports.
  expect(coldPackages.filter(name => Object.keys(inputs).some(path => packageOf(path) === name))).toEqual(coldPackages);
  expect([...new Set([...eager].map(packageOf).filter(name => coldPackages.includes(name!)))]).toEqual([]);
}, 240_000);
