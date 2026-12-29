import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const entryUrl = new URL('./daemon.ts', import.meta.url).href;

it('keeps the production collector cold until its registered background service starts', () => {
    const source = `
        import { registerHooks } from 'node:module';
        import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

        const collectorRoots = ['runner.ts', 'collector.ts', 'productionFindingObserver.ts'];
        const loaded = new Set();
        registerHooks({ load(url, context, next) { loaded.add(url); return next(url, context); } });
        const collectorModules = () => collectorRoots.filter(name =>
            [...loaded].some(url => url.endsWith('/telemetry/src/telemetry/' + name)));

        const entry = await import(${JSON.stringify(entryUrl)});
        const host = await createPluginTestkit({ manifest: entry.readManifest(), module: entry });
        try {
            if (!host.registration('backgroundServices', 'local-capture')) throw new Error('Local Capture is missing');
            const beforeStart = collectorModules();
            const runCollector = host.registration('backgroundServices', 'telemetry-collector');
            const lifetime = new AbortController();
            let assignmentReads = 0;
            await runCollector({ signal: lifetime.signal, services: {
                storage: { daemon: { async databaseExists() { return false; } } },
                deploymentTelemetry: {
                    async readAssignments() { assignmentReads++; lifetime.abort(); return []; },
                    subscribeAssignmentsChanged() { return () => {}; },
                    exposeEndpoint() { throw new Error('An unassigned collector opened an endpoint'); },
                },
            } });
            console.log(JSON.stringify({ beforeStart, afterStart: collectorModules(), assignmentReads }));
        } finally { await host.dispose(); }
    `;

    const output = execFileSync(process.execPath, [
        '--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs',
        '--input-type=module', '-e', source,
    ], { cwd: repoRoot, encoding: 'utf8' });
    expect(JSON.parse(output.trim().split('\n').at(-1)!)).toEqual({
        beforeStart: [],
        afterStart: ['runner.ts', 'collector.ts', 'productionFindingObserver.ts'],
        assignmentReads: 1,
    });
}, 60_000);
