import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const sourceRuntime = new URL('../../../cli-common/registerSourceRuntime.mjs', import.meta.url).href;

// Every opened SQLite file starts this worker, so whatever it imports is paid again per open.
it('starts a SQLite worker without loading the SDK root, database barrel or the product protocol', async () => {
    const program = `
        import { registerHooks, createRequire } from 'node:module';
        import { pathToFileURL } from 'node:url';
        const loaded = [];
        registerHooks({ load(url, context, next) { loaded.push(url); return next(url, context); } });
        const entry = createRequire(${JSON.stringify(`${packageRoot}package.json`)}).resolve('#database-workbench-sqlite-worker');
        await import(pathToFileURL(entry).href);
        console.log(JSON.stringify(loaded));
    `;
    const { stdout } = await promisify(execFile)(process.execPath, [
        '--conditions=happier-source', `--import=${sourceRuntime}`, '--input-type=module', '--eval', program,
    ], { cwd: packageRoot, maxBuffer: 16 * 1024 * 1024 });
    const loaded = JSON.parse(stdout.trim().split('\n').at(-1)!) as string[];
    expect(loaded.some(url => url.includes('/databases/src/sqlite/operations'))).toBe(true);
    expect(loaded.filter(url => /\/plugin-sdk\/src\/(?:database\/)?index\.|\/protocol\/src\/(?:sessions|machines)\//u.test(url))).toEqual([]);
}, 120_000);
