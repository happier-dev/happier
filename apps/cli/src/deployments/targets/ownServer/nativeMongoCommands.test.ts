import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { nativeMongoDumpCommand, nativeMongoRestoreCommand } from './nativeMongoCommands';

describe('native MongoDB commands', () => {
    it.skipIf(process.platform === 'win32')('runs scoped mongodump and mongorestore with password in a 0600 config file, never in argv', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-mongo-cmd-'));
        try {
            const stub = [
                '#!/bin/sh',
                'printf "ARGV:%s\\n" "$*"',
                'for arg in "$@"; do',
                '  case "$arg" in',
                '    --config=*)',
                '      file="${arg#--config=}"',
                '      printf "CONFIG_PATH:%s\\n" "$file"',
                '      printf "CONFIG_MODE:%s\\n" "$(stat -c %a "$file" 2>/dev/null || stat -f %Lp "$file")"',
                '      printf "CONFIG_BODY:%s\\n" "$(cat "$file")"',
                '      ;;',
                '  esac',
                'done',
            ].join('\n');
            await writeFile(join(root, 'mongodump'), stub, { mode: 0o755 });
            await writeFile(join(root, 'mongorestore'), stub, { mode: 0o755 });
            const secret = 's3cr"et\\value';
            const env = {
                ...process.env,
                PATH: `${root}:${process.env.PATH ?? '/usr/bin:/bin'}`,
                MONGO_INITDB_ROOT_USERNAME: 'happier',
                MONGO_INITDB_ROOT_PASSWORD: secret,
            };

            const dumpCmd = nativeMongoDumpCommand('app_db');
            expect(dumpCmd.join(' ')).not.toContain(secret);
            const dumpOut = execFileSync(dumpCmd[0]!, dumpCmd.slice(1), { env, encoding: 'utf8' });
            expect(dumpOut).toContain('--host=127.0.0.1 --authenticationDatabase=admin --username=happier --config=');
            expect(dumpOut).toContain('--archive --gzip --db=app_db');
            expect(dumpOut).not.toContain(`--password`);
            expect(dumpOut).toContain('CONFIG_MODE:600');
            expect(dumpOut).toContain('CONFIG_BODY:password: "s3cr\\"et\\\\value"');

            const restoreCmd = nativeMongoRestoreCommand('app_db');
            expect(restoreCmd.join(' ')).not.toContain(secret);
            const restoreOut = execFileSync(restoreCmd[0]!, restoreCmd.slice(1), { env, encoding: 'utf8' });
            expect(restoreOut).toContain('--host=127.0.0.1 --authenticationDatabase=admin --username=happier --config=');
            expect(restoreOut).toContain('--archive --gzip --drop --nsInclude=app_db.*');
            expect(restoreOut).not.toContain(`--password`);
            expect(restoreOut).toContain('CONFIG_MODE:600');
            expect(restoreOut).toContain('CONFIG_BODY:password: "s3cr\\"et\\\\value"');

            // Unauthenticated local invocation omits --config / --username.
            const unauthEnv: NodeJS.ProcessEnv = { ...process.env, PATH: `${root}:${process.env.PATH ?? '/usr/bin:/bin'}` };
            delete unauthEnv.MONGO_INITDB_ROOT_USERNAME;
            delete unauthEnv.MONGO_INITDB_ROOT_PASSWORD;
            const unauthOut = execFileSync(dumpCmd[0]!, dumpCmd.slice(1), { env: unauthEnv, encoding: 'utf8' });
            expect(unauthOut).toBe('ARGV:--host=127.0.0.1 --archive --gzip --db=app_db\n');
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});
