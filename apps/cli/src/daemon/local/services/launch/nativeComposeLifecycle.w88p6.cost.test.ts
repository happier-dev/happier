import { describe, expect, it } from 'vitest';
import { removeNativeComposeStoppedDeploymentContainers } from './nativeComposeLifecycle';

describe('removeNativeComposeStoppedDeploymentContainers concurrency cost contract (W88-P6 W8)', () => {
  it('removes witnessed stopped containers across independent retired projects concurrently instead of 3P serial docker spawns', async () => {
    const projects = Array.from({ length: 6 }, (_, i) => `happier-retired-${i}`);
    const idsByProject = new Map(projects.map((project, i) => [project, `${i.toString(16)}`.repeat(64)]));
    const removed = new Set<string>();
    let inFlight = 0;
    let maxInFlight = 0;

    const result = await removeNativeComposeStoppedDeploymentContainers({
      projects: new Set(projects),
      async run(args) {
        if (args[0] === 'ps' && args.includes('status=exited')) {
          const lines = [...idsByProject.entries()].filter(([project]) => project !== projects[0] || args.includes('status=created'))
            .map(([project, id]) => `${id} ${project}`);
          return { exitCode: 0, stdout: lines.join('\n') };
        }
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise(resolve => setTimeout(resolve, 6));
        try {
          if (args[0] === 'inspect') {
            const id = args.at(-1)!;
            const project = [...idsByProject.entries()].find(([, cid]) => cid === id)![0];
            return {
              exitCode: 0,
              stdout: JSON.stringify([{
                Id: id,
                State: { Status: id === idsByProject.get(projects[0]!) ? 'created' : 'exited' }, NetworkSettings: { Ports: {} },
                Config: { Labels: { 'com.docker.compose.project': project, 'com.docker.compose.service': 'app' } },
              }]),
            };
          }
          if (args[0] === 'container' && args[1] === 'rm') {
            removed.add(args.at(-1)!);
            return { exitCode: 0, stdout: '' };
          }
          if (args[0] === 'ps') {
            return { exitCode: 0, stdout: '' };
          }
          throw new Error(`Unexpected docker args: ${args.join(' ')}`);
        } finally {
          inFlight -= 1;
        }
      },
    });

    expect(result).toBeNull();
    expect(removed.size).toBe(projects.length);
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
  });
});
