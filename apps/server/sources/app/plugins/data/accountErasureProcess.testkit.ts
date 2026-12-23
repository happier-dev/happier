import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

/** Runs the real erasure owner in another process, using the test's disposable database. */
export function startAccountErasureTestProcess(source: string, args: readonly string[]) {
    const serverRoot = fileURLToPath(new URL('../../../../', import.meta.url));
    const sourceLoader = fileURLToPath(new URL('../../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url));
    const child = spawn(process.execPath, ['--conditions=happier-source', '--import', sourceLoader,
        '--input-type=module', '--eval', `
            import { db, initDbMysql, initDbPostgres, initDbSqlite, shutdownDbClient } from './sources/storage/db.ts';
            import { initEncrypt } from './sources/modules/encrypt.ts';
            import { deleteAccountForErasure } from './sources/app/plugins/data/accountDataErase.ts';
            switch (process.env.HAPPIER_DB_PROVIDER) {
                case 'sqlite': await initDbSqlite(); break;
                case 'postgres': initDbPostgres(); break;
                case 'mysql': await initDbMysql(); break;
                default: throw new Error('Expected a disposable erasure test database');
            }
            await db.$connect();
            await initEncrypt();
            try {
                ${source}
            } finally {
                await shutdownDbClient();
                process.disconnect();
            }
        `, ...args], {
        cwd: serverRoot,
        env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url)) },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    let diagnostics = '';
    child.stderr!.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
    const exited = once(child, 'close');
    const exitError = (reason: unknown) => new Error(`Erasure process exited (${String(reason)}): ${diagnostics}`);
    return {
        message: Promise.race<unknown>([
            once(child, 'message').then(([message]) => message),
            exited.then(([code, signal]) => { throw exitError(code ?? signal); }),
        ]),
        get completed(): Promise<void> {
            return exited.then(([code, signal]) => { if (code !== 0) throw exitError(code ?? signal); });
        },
        terminate: async () => {
            child.kill('SIGKILL');
            await exited;
        },
    };
}
