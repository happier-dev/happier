import { access, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DeploymentSourceMaterializationV1 } from '@happier-dev/plugin-sdk';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { createNativeRuntimeProjectionForHost } from '@/daemon/local/services/launch/candidateRuntimeProjection';
import { createAttachmentRuntimeCarrierForHost, formatPgBouncerAuthFileEntry } from './deploymentRuntimeCarrier';
import type { ProjectNativeToolchainIo } from '@/workspaces/toolchain/prepareProjectNativeToolchain';

function createSource(rootPath: string): DeploymentSourceMaterializationV1 {
    return {
        environmentId: 'env-pg',
        environmentInstanceId: 'inst-pg',
        deploymentId: 'dep-pg',
        machineId: 'mach-pg',
        installationId: 'install-pg',
        rootPath,
        composePath: join(rootPath, 'compose.json'),
        composeFiles: [join(rootPath, 'compose.json')],
        assertCurrent: async () => {},
        dispose: () => {},
    };
}

function parseDotenv(content: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const line of content.split('\n')) {
        if (!line) continue;
        const eq = line.indexOf('=');
        if (eq < 0) continue;
        const key = line.slice(0, eq);
        const raw = line.slice(eq + 1);
        if (raw.startsWith('"') && raw.endsWith('"')) {
            out[key] = raw.slice(1, -1).replace(/\\([\\"$\r\n]|r|n)/gu, (_m, ch: string) =>
                ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch);
        } else {
            out[key] = raw;
        }
    }
    return out;
}

describe('P42 PgBouncer protected auth_file materialization (P45-R37)', () => {
    it('formats native PgBouncer userlist.txt entries with double-quote escaping and rejects control characters', () => {
        expect(formatPgBouncerAuthFileEntry('happier', 's3cr"et$1')).toBe('"happier" "s3cr""et$1"\n');
        expect(formatPgBouncerAuthFileEntry('app"user', 'pass')).toBe('"app""user" "pass"\n');
        expect(() => formatPgBouncerAuthFileEntry('', 'pass')).toThrowError(expect.objectContaining({ code: 'service_admission_unavailable' }));
        expect(() => formatPgBouncerAuthFileEntry('happier', 'bad\nline')).toThrowError(expect.objectContaining({ code: 'service_admission_unavailable' }));
        expect(() => formatPgBouncerAuthFileEntry('happier', 'bad\rline')).toThrowError(expect.objectContaining({ code: 'service_admission_unavailable' }));
        expect(() => formatPgBouncerAuthFileEntry('happier', 'bad\0null')).toThrowError(expect.objectContaining({ code: 'service_admission_unavailable' }));
    });

    it('materializes protected auth_file slots through P42 carrier, strips the extension from configuration, injects x-#value at runtime, redacts doubled quotes, and retires files', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-pgbouncer-p42-'));
        const password = 'pw"with$quote';
        const password2 = 'second"pw$2';
        const redaction = createProviderRedactionLease({ values: [password, password2] });
        const source = createSource(root);
        let observedInterpolationFile = '';
        try {
            const model = {
                services: {
                    database: { image: 'postgres:17', environment: { POSTGRES_USER: '${DB_USER}', POSTGRES_PASSWORD: '${DB_PASSWORD}' } },
                    pgbouncer: {
                        image: 'edoburu/pgbouncer:v1.25.2-p0',
                        environment: {
                            DB_HOST: '${DB_HOST}',
                            DB_PORT: '${DB_PORT}',
                            DB_NAME: '${DB_NAME}',
                            DB_USER: '${DB_USER}',
                            AUTH_TYPE: 'scram-sha-256',
                            AUTH_FILE: '/etc/pgbouncer/userlist.txt',
                            POOL_MODE: 'transaction',
                            MAX_PREPARED_STATEMENTS: '200',
                        },
                        secrets: [{ source: 'pgbouncer_auth_file', target: '/etc/pgbouncer/userlist.txt', uid: '70', gid: '70', mode: 0o600 }],
                    },
                    'pgbouncer-2': {
                        image: 'edoburu/pgbouncer:v1.25.2-p0',
                        environment: { DB_HOST: '${DB_HOST_2}', DB_PORT: '${DB_PORT_2}', DB_NAME: '${DB_NAME_2}', DB_USER: '${DB_USER_2}' },
                        secrets: [{ source: 'pgbouncer_auth_file-2', target: '/etc/pgbouncer/userlist.txt', uid: '70', gid: '70', mode: 0o600 }],
                    },
                },
                secrets: {
                    pgbouncer_auth_file: {
                        environment: 'HAPPIER_PGBOUNCER_AUTH_FILE',
                        'x-happier-pgbouncer-auth': { username: '${DB_USER}', password: '${DB_PASSWORD}' },
                    },
                    'pgbouncer_auth_file-2': {
                        environment: 'HAPPIER_PGBOUNCER_AUTH_FILE',
                        'x-happier-pgbouncer-auth': { username: '${DB_USER_2}', password: '${DB_PASSWORD_2}' },
                    },
                },
            };

            const io: ProjectNativeToolchainIo = {
                resolveTool: async () => ({ executablePath: '/docker', version: '29.9.0' }),
                async run(request) {
                    if (request.args.includes('--variables')) {
                        return {
                            exitCode: 0,
                            stdout: JSON.stringify({
                                DB_HOST: {}, DB_PORT: {}, DB_NAME: {}, DB_USER: {}, DB_PASSWORD: {},
                                DB_HOST_2: {}, DB_PORT_2: {}, DB_NAME_2: {}, DB_USER_2: {}, DB_PASSWORD_2: {},
                            }),
                        };
                    }
                    const fileIndex = request.args.indexOf('--file');
                    const targetFile = fileIndex >= 0 ? request.args[fileIndex + 1] : undefined;
                    if (targetFile === '-') {
                        return {
                            exitCode: 0,
                            stdout: JSON.stringify({
                                services: {
                                    database: { environment: { POSTGRES_USER: '', POSTGRES_PASSWORD: '' } },
                                    pgbouncer: { environment: { DB_HOST: '', DB_PORT: '', DB_NAME: '', DB_USER: '', AUTH_TYPE: '', AUTH_FILE: '', POOL_MODE: '', MAX_PREPARED_STATEMENTS: '' } },
                                    'pgbouncer-2': { environment: { DB_HOST: '', DB_PORT: '', DB_NAME: '', DB_USER: '' } },
                                },
                            }),
                        };
                    }
                    if (!targetFile) throw new Error('Expected --file');
                    const include = JSON.parse(await readFile(targetFile, 'utf8'));
                    const entry = include.include[0];
                    observedInterpolationFile = entry.env_file;
                    const envMap = parseDotenv(await readFile(entry.env_file, 'utf8'));
                    const projection = JSON.parse(await readFile(entry.path, 'utf8'));
                    // Verify extension was stripped from projectionFile before Compose sees it.
                    expect(projection.secrets.pgbouncer_auth_file['x-happier-pgbouncer-auth']).toBeUndefined();
                    expect(projection.secrets['pgbouncer_auth_file-2']['x-happier-pgbouncer-auth']).toBeUndefined();
                    // Distinct synthetic env var names allocated for the two poolers.
                    const env1 = projection.secrets.pgbouncer_auth_file.environment;
                    const env2 = projection.secrets['pgbouncer_auth_file-2'].environment;
                    expect(env1).not.toBe(env2);
                    // Carrier files are protected (0600 file in 0700 directory).
                    if (process.platform !== 'win32') {
                        expect((await stat(entry.env_file)).mode & 0o777).toBe(0o600);
                        expect((await stat(dirname(entry.env_file))).mode & 0o777).toBe(0o700);
                    }
                    if (request.args.includes('--no-interpolate')) {
                        const rawSecrets = Object.fromEntries(Object.entries(projection.secrets).map(([k, v]: [string, any]) => [
                            k, { ...v, 'x-#value': envMap[v.environment] },
                        ]));
                        return { exitCode: 0, stdout: JSON.stringify({ ...projection, secrets: rawSecrets }) };
                    }
                    return { exitCode: 0, stdout: JSON.stringify(projection) };
                },
            };

            const carrier = createAttachmentRuntimeCarrierForHost({
                source,
                environment: {
                    DB_HOST: 'database', DB_PORT: '5432', DB_NAME: 'app', DB_USER: 'happier', DB_PASSWORD: password,
                    DB_HOST_2: 'database-2', DB_PORT_2: '5432', DB_NAME_2: 'app2', DB_USER_2: 'happier2', DB_PASSWORD_2: password2,
                    // Collision test: user already bound the default placeholder name.
                    HAPPIER_PGBOUNCER_AUTH_FILE: 'user-owned-value',
                },
                fingerprintMountedFiles: content => `fingerprint-${content.length}`,
                redaction,
                assertCurrent: async () => {},
            });

            const projected = await carrier.project(
                createNativeRuntimeProjectionForHost({
                    kind: 'runtime',
                    source,
                    composeArguments: ['compose', '--project-name', 'proj'],
                    services: ['database', 'pgbouncer', 'pgbouncer-2'],
                    model,
                    commandArguments: ['up', '-d'],
                    io,
                    assertCurrent: async () => {},
                }),
                { command: '/docker', prefix: [], args: ['compose', 'up'], cwd: root, env: {} },
                async request => ({ command: '/docker', args: request.args, cwd: root, env: request.env, stdin: request.stdin, release: () => {} }),
            );

            const effect = JSON.parse(Buffer.from(projected.stdin!).toString('utf8'));
            // Native quoting + Compose reload `$$` escaping for `$`.
            expect(effect.secrets.pgbouncer_auth_file['x-#value']).toBe('"happier" "pw""with$$quote"\n');
            expect(effect.secrets['pgbouncer_auth_file-2']['x-#value']).toBe('"happier2" "second""pw$$2"\n');
            // Neither synthetic env var collided with user-owned HAPPIER_PGBOUNCER_AUTH_FILE.
            expect(effect.secrets.pgbouncer_auth_file.environment).not.toBe('HAPPIER_PGBOUNCER_AUTH_FILE');
            expect(effect.secrets['pgbouncer_auth_file-2'].environment).not.toBe('HAPPIER_PGBOUNCER_AUTH_FILE');
            // PgBouncer service environment never carries DB_PASSWORD or DATABASE_URL.
            expect(JSON.stringify(effect.services.pgbouncer.environment)).not.toContain('DB_PASSWORD');
            expect(JSON.stringify(effect.services.pgbouncer.environment)).not.toContain('DATABASE_URL');
            // Redaction covers both raw password and doubled-quote userlist form.
            expect(redaction.redact('leaked "happier" "pw""with$quote"')).not.toContain('pw""with$quote');
            expect(redaction.redact('leaked "happier" "pw""with$$quote"')).not.toContain('pw""with$$quote');

            await carrier.retireFiles();
            await expect(access(observedInterpolationFile)).rejects.toThrow();
        } finally {
            redaction.close();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('fails closed when x-happier-pgbouncer-auth contains a raw plaintext literal instead of a variable reference or when a required binding is missing', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-pgbouncer-refuse-'));
        const redaction = createProviderRedactionLease({ values: [] });
        const source = createSource(root);
        const io: ProjectNativeToolchainIo = {
            resolveTool: async () => ({ executablePath: '/docker', version: '29.9.0' }),
            async run(request) {
                if (request.args.includes('--variables')) return { exitCode: 0, stdout: JSON.stringify({ DB_USER: {}, DB_PASSWORD: {} }) };
                return { exitCode: 0, stdout: JSON.stringify({ services: { pgbouncer: { environment: {} } } }) };
            },
        };
        try {
            const rawLiteralCarrier = createAttachmentRuntimeCarrierForHost({
                source,
                environment: { DB_USER: 'happier', DB_PASSWORD: 'secret' },
                redaction,
                assertCurrent: async () => {},
            });
            await expect(rawLiteralCarrier.project(
                createNativeRuntimeProjectionForHost({
                    kind: 'runtime',
                    source,
                    composeArguments: ['compose', '--project-name', 'proj'],
                    services: ['pgbouncer'],
                    model: {
                        services: { pgbouncer: { image: 'edoburu/pgbouncer:v1.25.2-p0', secrets: ['pgbouncer_auth_file'] } },
                        secrets: { pgbouncer_auth_file: { environment: 'HAPPIER_PGBOUNCER_AUTH_FILE', 'x-happier-pgbouncer-auth': { username: '${DB_USER}', password: 'raw-plaintext-password' } } },
                    },
                    commandArguments: ['up', '-d'],
                    io,
                    assertCurrent: async () => {},
                }),
                { command: '/docker', prefix: [], args: ['compose', 'up'], cwd: root, env: {} },
                async request => ({ command: '/docker', args: request.args, cwd: root, env: request.env, stdin: request.stdin, release: () => {} }),
            )).rejects.toMatchObject({ code: 'service_admission_unavailable' });

            const missingBindingCarrier = createAttachmentRuntimeCarrierForHost({
                source,
                environment: { DB_USER: 'happier' },
                redaction,
                assertCurrent: async () => {},
            });
            await expect(missingBindingCarrier.project(
                createNativeRuntimeProjectionForHost({
                    kind: 'runtime',
                    source,
                    composeArguments: ['compose', '--project-name', 'proj'],
                    services: ['pgbouncer'],
                    model: {
                        services: { pgbouncer: { image: 'edoburu/pgbouncer:v1.25.2-p0', secrets: ['pgbouncer_auth_file'] } },
                        secrets: { pgbouncer_auth_file: { environment: 'HAPPIER_PGBOUNCER_AUTH_FILE', 'x-happier-pgbouncer-auth': { username: '${DB_USER}', password: '${DB_PASSWORD}' } } },
                    },
                    commandArguments: ['up', '-d'],
                    io,
                    assertCurrent: async () => {},
                }),
                { command: '/docker', prefix: [], args: ['compose', 'up'], cwd: root, env: {} },
                async request => ({ command: '/docker', args: request.args, cwd: root, env: request.env, stdin: request.stdin, release: () => {} }),
            )).rejects.toMatchObject({ code: 'secret_missing', details: { missingRequiredSecretNames: ['DB_PASSWORD'] } });
        } finally {
            redaction.close();
            await rm(root, { recursive: true, force: true });
        }
    });
});
