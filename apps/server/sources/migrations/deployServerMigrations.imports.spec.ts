import { resolve } from 'node:path';

import { build } from 'esbuild';
import { expect, it } from 'vitest';

// A new Home, and the database of each test journey, goes through the migration's last step. Until 1 January 2027 that
// loaded the whole server, 7,900 files: a minute on a computer that had not translated them yet.
it.each(['app/session/systemRecords/sessionSystemRecordBackfillExecution.ts', 'config/databaseProvider.ts'])(
    'loads neither the server nor its settings catalog for a migration (%s)', async entry => {
        const serverRoot = resolve(import.meta.dirname, '../..');
        const { metafile } = await build({
            absWorkingDir: serverRoot, entryPoints: [`sources/${entry}`], tsconfig: 'tsconfig.exec.json',
            bundle: true, metafile: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
            packages: 'external', alias: { '@': resolve(serverRoot, 'sources') },
            plugins: [{ name: 'loaded at once', setup: ({ onResolve }) => {
                onResolve({ filter: /.*/ }, ({ kind, path }) => kind === 'dynamic-import' || path.endsWith('.generated.mjs')
                    ? { path, external: true } : undefined);
            } }],
        });
        const loaded = Object.keys(metafile.inputs);
        expect(loaded).toContain(`sources/${entry}`);
        expect(loaded.filter(path => /storage\/inTx|serverConfigRegistry|app\/(?:teams|changes|events)\//u.test(path))).toEqual([]);
    });
