import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { DAEMON_SHARED_SERVER_ENV_NAMES, isServerOnlyEnvName, omitServerOnlyEnv } from '@happier-dev/protocol/serverConfig/serverOnlyEnvironment';
import { describe, expect, it } from 'vitest';

import { listServerSourceFiles, scanServerConfigReads } from './serverConfigCoverage';

const repoPath = (path: string) => fileURLToPath(new URL(`../../../../${path}`, import.meta.url));

describe('Server-only environment names', () => {
    it('sorts every setting the Server reads as Server-only or shared with daemons', () => {
        const names = new Set<string>();
        for (const file of listServerSourceFiles(repoPath('apps/server/sources'))) {
            for (const read of scanServerConfigReads(file, { featureEnvKeys: {}, constants: {} }).reads) names.add(read.name);
        }
        expect(names.size).toBeGreaterThan(100);
        expect([...names].filter((name) => !isServerOnlyEnvName(name)
            && !DAEMON_SHARED_SERVER_ENV_NAMES.includes(name) && !name.startsWith('HAPPIER_FEATURE_')),
        'add a new Server setting to the Protocol registry or serverOnlyEnvironment.ts').toEqual([]);
    });

    it('recognizes Windows spellings of a Server setting', () => {
        expect(omitServerOnlyEnv({ Database_Url: 'fixture', Path: 'fixture', OPENAI_API_KEY: 'fixture' }))
            .toEqual({ Path: 'fixture', OPENAI_API_KEY: 'fixture' });
    });

    it('loads without the Protocol root or its schemas', () => {
        // A new process shows the real module graph; this test file has already loaded much more.
        const child = spawnSync(process.execPath, [
            '--conditions=happier-source', '--import', repoPath('packages/cli-common/registerSourceRuntime.mjs'), '--input-type=module', '--eval', `
                import { registerHooks } from 'node:module';
                const loaded = [];
                registerHooks({ load(url, context, next) { loaded.push(url); return next(url, context); } });
                await import(${JSON.stringify(pathToFileURL(repoPath('packages/protocol/src/serverConfig/serverOnlyEnvironment.ts')).href)});
                console.log(JSON.stringify(loaded));
            `], { encoding: 'utf8' });
        expect(child.status, child.stderr).toBe(0);
        // Every Protocol contract (the Action API, plugins) is built from schemas; the settings registry needs none.
        expect((JSON.parse(child.stdout) as string[])
            .filter(url => url.includes('/node_modules/zod/') || /\/packages\/protocol\/src\/(?:index|actions\/externalActionApi)\.ts$/.test(url)),
        'import a constant from the small module that defines it').toEqual([]);
    });
});
