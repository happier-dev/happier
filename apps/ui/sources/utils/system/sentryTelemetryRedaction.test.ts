import { describe, expect, it } from 'vitest';

import { redactSentryTelemetry } from './sentryTelemetryRedaction';

describe('sentry telemetry redaction', () => {
    it('templates public bearer capabilities across event, transaction, log, and breadcrumb fields', () => {
        const capability = 'SENTINEL_PUBLIC_SHARE_CAPABILITY';
        const redacted = redactSentryTelemetry({
            transaction: `GET /share/${capability}`,
            request: {
                url: `https://app.example.test/share/${capability}`,
            },
            message: new String(`failed /share/${capability}`),
            breadcrumbs: [{
                data: {
                    url: `/share/${capability}`,
                },
            }],
        });

        expect(JSON.stringify(redacted)).not.toContain(capability);
    });

    it('removes self-hosted server hosts and paths but keeps Happier hosts without query or fragment', () => {
        const redacted = redactSentryTelemetry({
            request: {
                url: 'https://happier.selfhosted.example.org/terminal/connect?server=https%3A%2F%2Fprivate.example#key=PAIRING_SECRET',
                headers: { Referer: 'http://192.168.1.20:3005/session/abc' },
            },
            breadcrumbs: [
                {
                    category: 'fetch',
                    data: { url: 'https://happier.selfhosted.example.org/v1/sessions/private-project?limit=50', method: 'GET' },
                },
                {
                    category: 'fetch',
                    data: { url: 'https://api.happier.dev/v1/sessions?cursor=PRIVATE_CURSOR#frag', method: 'GET' },
                },
                {
                    category: 'console',
                    message: 'connect failed for ws://localhost:3005/v1/updates and happier://terminal?server=https://private.example',
                },
            ],
        });

        const serialized = JSON.stringify(redacted);
        for (const leaked of ['selfhosted.example.org', 'private-project', '192.168.1.20', 'localhost', 'private.example', 'PAIRING_SECRET', 'PRIVATE_CURSOR', 'frag']) {
            expect(serialized).not.toContain(leaked);
        }
        expect(redacted.breadcrumbs[1]?.data?.url).toBe('https://api.happier.dev/v1/sessions');
        expect(redacted.breadcrumbs[0]?.data?.method).toBe('GET');
    });

    it('removes absolute filesystem paths in POSIX, Windows and home-relative forms', () => {
        const redacted = redactSentryTelemetry({
            message: "ENOENT: no such file or directory, open '/Users/alice smith/work/secret-repo/.env'",
            exception: {
                values: [{
                    type: 'Error',
                    value: 'spawn failed in /home/alice/secret-repo (cwd C:\\Users\\Alice\\secret-repo, also ~/secret-repo/src and \\\\fileserver\\share\\secret-repo)',
                }],
            },
            extra: {
                note: 'worktree at /tmp/secret-repo-worktree was removed',
            },
        });

        const serialized = JSON.stringify(redacted);
        for (const leaked of ['alice', 'Alice', 'secret-repo', 'fileserver']) {
            expect(serialized).not.toContain(leaked);
        }
        expect(redacted.exception.values[0]?.type).toBe('Error');
        expect(redacted.exception.values[0]?.value).toContain('spawn failed in');
    });

    it('redacts machine, session, account and path fields while keeping diagnostic fields', () => {
        const redacted = redactSentryTelemetry({
            extra: {
                phase: 'create_session',
                machineId: 'machine-7f3a',
                sessionId: 'session-91c2',
                accountId: 'account-11',
                server_id: 'server-xyz',
                selectedPath: 'projects/secret-repo',
                cwd: 'secret-repo',
                hadRollbackPath: true,
                durationMs: 120,
            },
            event_id: 'a1b2c3d4e5f6',
            contexts: { trace: { trace_id: 'trace-1', span_id: 'span-1' } },
        });

        expect(redacted.extra).toEqual({
            phase: 'create_session',
            machineId: '[redacted]',
            sessionId: '[redacted]',
            accountId: '[redacted]',
            server_id: '[redacted]',
            selectedPath: '[redacted]',
            cwd: '[redacted]',
            hadRollbackPath: true,
            durationMs: 120,
        });
        expect(redacted.event_id).toBe('a1b2c3d4e5f6');
        expect(redacted.contexts.trace).toEqual({ trace_id: 'trace-1', span_id: 'span-1' });
    });

    it('redacts auth headers, cookies, secret/token/email fields, and inline bearer/JWT/email strings', () => {
        const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
        const redacted = redactSentryTelemetry({
            request: {
                headers: {
                    authorization: 'Bearer header-secret-token-1234',
                    cookie: 'session=cookie-secret-val',
                    'x-api-key': 'sk-header-key-9999',
                    'content-type': 'application/json',
                },
            },
            extra: {
                accessToken: 'at-secret-1',
                refreshToken: 'rt-secret-2',
                clientSecret: 'cs-secret-3',
                password: 'pw-secret-4',
                currentAuthKey: 'derived-sign-in-secret-6',
                newPasswordKey: { authKey: 'derived-sign-in-secret-7' },
                api_key: 'ak-secret-5',
                userEmail: 'alice@example.com',
                credentials: { value: 'opaque-object-secret-1', nested: { key: 'opaque-nested-secret' } },
                auth: { scheme: 'custom', payload: 'opaque-auth-secret-2' },
                tokens: ['array-secret-1', 'array-secret-2'],
                note: `Auth failed for alice@example.com with Bearer inline-secret-token-999 and jwt ${jwt}`,
            },
        });

        const serialized = JSON.stringify(redacted);
        for (const leaked of [
            'header-secret-token-1234',
            'cookie-secret-val',
            'sk-header-key-9999',
            'at-secret-1',
            'rt-secret-2',
            'cs-secret-3',
            'pw-secret-4',
            'derived-sign-in-secret-6',
            'derived-sign-in-secret-7',
            'ak-secret-5',
            'alice@example.com',
            'opaque-object-secret-1',
            'opaque-nested-secret',
            'opaque-auth-secret-2',
            'array-secret-1',
            'array-secret-2',
            'inline-secret-token-999',
            jwt,
        ]) {
            expect(serialized).not.toContain(leaked);
        }
        expect(redacted.extra.credentials).toBe('[redacted]');
        expect(redacted.extra.auth).toBe('[redacted]');
        expect(redacted.extra.tokens).toBe('[redacted]');
        expect(redacted.request.headers['content-type']).toBe('application/json');
    });

    it('keeps stack trace symbolication metadata intact while scrubbing secrets and frame vars', () => {
        const stacktrace = {
            frames: [
                {
                    filename: 'app:///index.android.bundle',
                    function: 'createSession',
                    lineno: 10,
                    colno: 4,
                    in_app: true,
                    vars: {
                        authorization: 'Bearer frame-secret-token-1234',
                        email: 'alice@example.com',
                        cwd: '/Users/alice/private-repo',
                        retryCount: 2,
                    },
                },
                { filename: '/Users/builder/happier/apps/ui/sources/sync/sync.ts', abs_path: 'https://app.happier.dev/_expo/static/js/web/entry.js', function: 'Sync.init', lineno: 2 },
            ],
        };
        const redacted = redactSentryTelemetry({
            exception: {
                values: [{ type: 'TypeError', value: "Cannot read properties of undefined (reading 'id')", stacktrace }],
            },
            debug_meta: {
                images: [{ debug_id: 'abc-123', code_file: '/Users/builder/app.js' }],
                token: 'debug-meta-secret-token',
            },
        });

        expect(redacted.exception.values[0]).toEqual({
            type: 'TypeError',
            value: "Cannot read properties of undefined (reading 'id')",
            stacktrace: {
                frames: [
                    {
                        filename: 'app:///index.android.bundle',
                        function: 'createSession',
                        lineno: 10,
                        colno: 4,
                        in_app: true,
                        vars: {
                            authorization: '[redacted]',
                            email: '[redacted]',
                            cwd: '[redacted]',
                            retryCount: 2,
                        },
                    },
                    { filename: '/Users/builder/happier/apps/ui/sources/sync/sync.ts', abs_path: 'https://app.happier.dev/_expo/static/js/web/entry.js', function: 'Sync.init', lineno: 2 },
                ],
            },
        });
        expect(redacted.debug_meta).toEqual({
            images: [{ debug_id: 'abc-123', code_file: '/Users/builder/app.js' }],
            token: '[redacted]',
        });
        const serialized = JSON.stringify(redacted);
        for (const leaked of ['frame-secret-token-1234', 'alice@example.com', 'private-repo', 'debug-meta-secret-token']) {
            expect(serialized).not.toContain(leaked);
        }
    });
});
