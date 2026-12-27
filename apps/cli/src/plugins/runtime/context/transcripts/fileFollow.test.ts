import { appendFile, mkdir, mkdtemp, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { createPluginDisposableRegistry } from '@/plugins/runtime/lifecycle/disposables';

import { createPluginTranscriptFileFollowService } from './fileFollow';
import { createTranscriptFileFollowPathGrantRegistry } from './fileFollowGrants';

vi.mock('node:fs/promises', async (importOriginal) => {
    const fs = await importOriginal<typeof import('node:fs/promises')>();
    return { ...fs, realpath: vi.fn(fs.realpath) };
});

async function createTempRoot(prefix: string): Promise<string> {
    return await mkdtemp(join(tmpdir(), prefix));
}

async function waitForTimerTick(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
}

function createDeferred(): Readonly<{
    promise: Promise<void>;
    resolve: () => void;
}> {
    let resolve!: () => void;
    const promise = new Promise<void>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

describe('createPluginTranscriptFileFollowService', () => {
    it.each(['sessionStartTranscriptPath', 'authenticatedStatuslineTranscriptPath'] as const)(
        'follows the exact %s transcript when its file is created after the observation', async (kind) => {
        const root = await createTempRoot('happier-plugin-file-follow-late-');
        const filePath = join(root, 'provider-session.jsonl');
        const registry = createTranscriptFileFollowPathGrantRegistry();
        const scope = { kind: 'session' as const, sessionId: 'session-late' };
        const received: string[] = [];
        try {
            await registry.grant({
                pluginId: 'acme.transcript',
                runtimeId: 'runtime-late',
                scope,
                path: filePath,
                reason: 'providerTranscriptSource',
                evidence: { kind, providerSessionId: 'provider-late' },
            });
            const service = createPluginTranscriptFileFollowService({
                pluginId: 'acme.transcript',
                runtimeId: 'runtime-late',
                readSessionId: () => scope.sessionId,
                fileFollowPathGrants: registry,
            });
            const handle = await service.follow({
                path: filePath,
                startAt: 'beginning',
                onLine: ({ line }) => { received.push(line); },
            });
            await writeFile(filePath, '{"created":"after-hook"}\n', 'utf8');
            await handle.drainNow();
            expect(received).toEqual(['{"created":"after-hook"}']);
            await expect(registry.canFollowPath({
                pluginId: 'acme.transcript',
                runtimeId: 'runtime-late',
                scope,
                path: join(root, 'other.jsonl'),
            })).resolves.toBe(false);
            await handle.close();
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('follows the exact SessionStart transcript when its project directory is also new', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-new-project-');
        const projectDir = join(root, 'projects', 'new-project');
        const filePath = join(projectDir, 'provider-session.jsonl');
        const scope = { kind: 'session' as const, sessionId: 'session-new-project' };
        const registry = createTranscriptFileFollowPathGrantRegistry();
        const received: string[] = [];
        try {
            await registry.grant({
                pluginId: 'acme.transcript', runtimeId: 'runtime-new-project', scope, path: filePath,
                reason: 'providerTranscriptSource',
                evidence: { kind: 'sessionStartTranscriptPath', providerSessionId: 'provider-new-project' },
            });
            const service = createPluginTranscriptFileFollowService({
                pluginId: 'acme.transcript', runtimeId: 'runtime-new-project',
                readSessionId: () => scope.sessionId, fileFollowPathGrants: registry,
            });
            const handle = await service.follow({
                path: filePath, startAt: 'beginning', onLine: ({ line }) => { received.push(line); },
            });
            await mkdir(projectDir, { recursive: true });
            await writeFile(filePath, '{"created":"after-project"}\n', 'utf8');
            await handle.drainNow();
            expect(received).toEqual(['{"created":"after-project"}']);
            await handle.close();
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it.each(['sessionStartTranscriptPath', 'authenticatedStatuslineTranscriptPath'] as const)(
        'does not turn a pending %s grant into a symlink or sibling grant', async (kind) => {
        const root = await createTempRoot('happier-plugin-file-follow-late-boundary-');
        const outsideRoot = await createTempRoot('happier-plugin-file-follow-late-outside-');
        const filePath = join(root, 'provider-session.jsonl');
        const outsidePath = join(outsideRoot, 'outside.jsonl');
        const scope = { kind: 'session' as const, sessionId: 'session-late' };
        const registry = createTranscriptFileFollowPathGrantRegistry();
        try {
            await registry.grant({
                pluginId: 'acme.transcript',
                runtimeId: 'runtime-late',
                scope,
                path: filePath,
                reason: 'providerTranscriptSource',
                evidence: { kind, providerSessionId: 'provider-late' },
            });
            await writeFile(outsidePath, '{"outside":true}\n', 'utf8');
            await symlink(outsidePath, filePath);
            await expect(registry.canFollowPath({
                pluginId: 'acme.transcript', runtimeId: 'runtime-late', scope, path: filePath,
            })).resolves.toBe(false);
            await expect(registry.canFollowPath({
                pluginId: 'acme.transcript', runtimeId: 'runtime-late', scope, path: outsidePath,
            })).resolves.toBe(false);
        } finally {
            await rm(root, { recursive: true, force: true });
            await rm(outsideRoot, { recursive: true, force: true });
        }
    });

    it('resolves a late transcript once for each open, including after replacement', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-reopen-');
        const filePath = join(root, 'provider-session.jsonl');
        const replacementPath = join(root, 'replacement.jsonl');
        const registry = createTranscriptFileFollowPathGrantRegistry();
        const scope = { kind: 'session' as const, sessionId: 'session-late' };
        const received: string[] = [];
        const service = createPluginTranscriptFileFollowService({
            pluginId: 'acme.transcript', runtimeId: 'runtime-late',
            readSessionId: () => scope.sessionId, fileFollowPathGrants: registry,
            watchFile: () => () => {},
        });
        try {
            await registry.grant({
                pluginId: 'acme.transcript', runtimeId: 'runtime-late', scope, path: filePath,
                reason: 'providerTranscriptSource',
                evidence: { kind: 'sessionStartTranscriptPath', providerSessionId: 'provider-late' },
            });
            const handle = await service.follow({
                path: filePath, startAt: 'beginning', onLine: ({ line }) => { received.push(line); },
            });
            try {
                vi.mocked(realpath).mockClear();
                await writeFile(filePath, '{"n":1}\n{"n":2}\n');
                await handle.drainNow();
                await appendFile(filePath, '{"n":3}\n{"n":4}\n');
                await handle.drainNow();
                await writeFile(replacementPath, '{"n":5}\n{"n":6}\n');
                await rename(replacementPath, filePath);
                await handle.drainNow();
                expect(received).toEqual([1, 2, 3, 4, 5, 6].map(n => JSON.stringify({ n })));
                expect(vi.mocked(realpath).mock.calls.filter(([name]) => name === filePath)).toHaveLength(3);
            } finally {
                await handle.close();
            }
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('does not disclose a symlink target when a pending follower was already attached', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-late-attached-');
        const outsideRoot = await createTempRoot('happier-plugin-file-follow-late-target-');
        const filePath = join(root, 'provider-session.jsonl');
        const outsidePath = join(outsideRoot, 'outside.jsonl');
        const scope = { kind: 'session' as const, sessionId: 'session-late' };
        const registry = createTranscriptFileFollowPathGrantRegistry();
        const received: string[] = [];
        try {
            await registry.grant({
                pluginId: 'acme.transcript', runtimeId: 'runtime-late', scope, path: filePath,
                reason: 'providerTranscriptSource',
                evidence: { kind: 'sessionStartTranscriptPath', providerSessionId: 'provider-late' },
            });
            const service = createPluginTranscriptFileFollowService({
                pluginId: 'acme.transcript', runtimeId: 'runtime-late',
                readSessionId: () => scope.sessionId,
                fileFollowPathGrants: registry,
            });
            const handle = await service.follow({
                path: filePath, startAt: 'beginning', onLine: ({ line }) => { received.push(line); },
            });
            await writeFile(outsidePath, '{"outside":true}\n', 'utf8');
            await symlink(outsidePath, filePath);
            await handle.drainNow();
            expect(received).toEqual([]);
            await handle.close();
        } finally {
            await rm(root, { recursive: true, force: true });
            await rm(outsideRoot, { recursive: true, force: true });
        }
    });

    it('fails closed for ungranted transcript paths', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-denied-');
        const filePath = join(root, 'session.jsonl');
        await writeFile(filePath, '{"ok":true}\n', 'utf8');
        const service = createPluginTranscriptFileFollowService();

        try {
            await expect(service.follow({
                path: filePath,
                startAt: 'beginning',
                onLine: () => undefined,
            })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED' });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('denies symlink escapes from granted transcript roots', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-root-');
        const outsideRoot = await createTempRoot('happier-plugin-file-follow-outside-');
        const outsidePath = join(outsideRoot, 'outside.jsonl');
        const linkedPath = join(root, 'linked.jsonl');
        await writeFile(outsidePath, '{"outside":true}\n', 'utf8');
        await symlink(outsidePath, linkedPath);
        const service = createPluginTranscriptFileFollowService({ allowedPathRoots: [root] });

        try {
            await expect(service.follow({
                path: linkedPath,
                startAt: 'beginning',
                onLine: () => undefined,
            })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED' });
        } finally {
            await rm(root, { recursive: true, force: true });
            await rm(outsideRoot, { recursive: true, force: true });
        }
    });

    it('follows an exact dynamically granted transcript path', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-dynamic-');
        const filePath = join(root, 'session.jsonl');
        await writeFile(filePath, '{"granted":true}\n', 'utf8');
        const registry = createTranscriptFileFollowPathGrantRegistry();
        await registry.grant({
            pluginId: 'acme.transcript',
            runtimeId: 'runtime-1',
            scope: { kind: 'session', sessionId: 'session-1' },
            path: filePath,
            reason: 'testFixture',
            evidence: { kind: 'testOnly' },
        });
        const received: string[] = [];
        const service = createPluginTranscriptFileFollowService({
            pluginId: 'acme.transcript',
            runtimeId: 'runtime-1',
            readSessionId: () => 'session-1',
            fileFollowPathGrants: registry,
            watchFile: () => () => undefined,
            policy: {
                activeBurstPollIntervalMs: 60_000,
                activeFallbackPollIntervalMs: 60_000,
                idleFallbackPollIntervalMs: 60_000,
            },
        });

        try {
            const handle = await service.follow({
                path: filePath,
                startAt: 'beginning',
                onLine: (line) => {
                    received.push(line.line);
                },
            });
            await handle.close();

            expect(received).toEqual(['{"granted":true}']);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('rejects dynamic grants for sibling traversal and symlink escapes', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-dynamic-boundary-');
        const outsideRoot = await createTempRoot('happier-plugin-file-follow-dynamic-outside-');
        const grantedPath = join(root, 'session.jsonl');
        const siblingPath = join(root, 'sibling.jsonl');
        const traversalPath = join(root, 'nested', '..', 'sibling.jsonl');
        const outsidePath = join(outsideRoot, 'outside.jsonl');
        const linkedPath = join(root, 'linked.jsonl');
        await writeFile(grantedPath, '{"granted":true}\n', 'utf8');
        await writeFile(siblingPath, '{"sibling":true}\n', 'utf8');
        await writeFile(outsidePath, '{"outside":true}\n', 'utf8');
        await symlink(outsidePath, linkedPath);
        const registry = createTranscriptFileFollowPathGrantRegistry();
        await registry.grant({
            pluginId: 'acme.transcript',
            runtimeId: 'runtime-1',
            scope: { kind: 'session', sessionId: 'session-1' },
            path: grantedPath,
            reason: 'testFixture',
            evidence: { kind: 'testOnly' },
        });
        const service = createPluginTranscriptFileFollowService({
            pluginId: 'acme.transcript',
            runtimeId: 'runtime-1',
            readSessionId: () => 'session-1',
            fileFollowPathGrants: registry,
        });

        try {
            await expect(service.follow({
                path: siblingPath,
                startAt: 'beginning',
                onLine: () => undefined,
            })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED' });
            await expect(service.follow({
                path: traversalPath,
                startAt: 'beginning',
                onLine: () => undefined,
            })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED' });
            await expect(service.follow({
                path: linkedPath,
                startAt: 'beginning',
                onLine: () => undefined,
            })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED' });
        } finally {
            await rm(root, { recursive: true, force: true });
            await rm(outsideRoot, { recursive: true, force: true });
        }
    });

    it('scopes dynamic grants by plugin runtime session and revocation', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-dynamic-scope-');
        const filePath = join(root, 'session.jsonl');
        await writeFile(filePath, '{"scoped":true}\n', 'utf8');
        const registry = createTranscriptFileFollowPathGrantRegistry();
        const grant = await registry.grant({
            pluginId: 'acme.transcript',
            runtimeId: 'runtime-1',
            scope: { kind: 'session', sessionId: 'session-1' },
            path: filePath,
            reason: 'testFixture',
            evidence: { kind: 'testOnly' },
        });
        const createService = (pluginId: string, runtimeId: string, sessionId: string) => createPluginTranscriptFileFollowService({
            pluginId,
            runtimeId,
            readSessionId: () => sessionId,
            fileFollowPathGrants: registry,
            watchFile: () => () => undefined,
            policy: {
                activeBurstPollIntervalMs: 60_000,
                activeFallbackPollIntervalMs: 60_000,
                idleFallbackPollIntervalMs: 60_000,
            },
        });

        try {
            await expect(createService('other.plugin', 'runtime-1', 'session-1').follow({
                path: filePath,
                startAt: 'beginning',
                onLine: () => undefined,
            })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED' });
            await expect(createService('acme.transcript', 'runtime-2', 'session-1').follow({
                path: filePath,
                startAt: 'beginning',
                onLine: () => undefined,
            })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED' });
            await expect(createService('acme.transcript', 'runtime-1', 'session-2').follow({
                path: filePath,
                startAt: 'beginning',
                onLine: () => undefined,
            })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED' });

            const handle = await createService('acme.transcript', 'runtime-1', 'session-1').follow({
                path: filePath,
                startAt: 'beginning',
                onLine: () => undefined,
            });
            await handle.close();
            await grant.revoke();

            await expect(createService('acme.transcript', 'runtime-1', 'session-1').follow({
                path: filePath,
                startAt: 'beginning',
                onLine: () => undefined,
            })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED' });

            await registry.grant({
                pluginId: 'acme.transcript',
                runtimeId: 'runtime-1',
                scope: { kind: 'session', sessionId: 'session-1' },
                path: filePath,
                reason: 'testFixture',
                evidence: { kind: 'testOnly' },
            });
            await registry.revokeScope({ pluginId: 'acme.transcript', runtimeId: 'runtime-1' });
            await expect(createService('acme.transcript', 'runtime-1', 'session-1').follow({
                path: filePath,
                startAt: 'beginning',
                onLine: () => undefined,
            })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED' });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('denies expired dynamic grants fail closed', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-dynamic-expired-');
        const filePath = join(root, 'session.jsonl');
        await writeFile(filePath, '{"expired":true}\n', 'utf8');
        const registry = createTranscriptFileFollowPathGrantRegistry();
        await registry.grant({
            pluginId: 'acme.transcript',
            runtimeId: 'runtime-1',
            scope: { kind: 'session', sessionId: 'session-1' },
            path: filePath,
            reason: 'testFixture',
            evidence: { kind: 'testOnly' },
            expiresAtMs: Date.now() - 1,
        });
        const service = createPluginTranscriptFileFollowService({
            pluginId: 'acme.transcript',
            runtimeId: 'runtime-1',
            readSessionId: () => 'session-1',
            fileFollowPathGrants: registry,
        });

        try {
            await expect(service.follow({
                path: filePath,
                startAt: 'beginning',
                onLine: () => undefined,
            })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED' });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('continues following the authorized real path after a granted symlink is swapped', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-dynamic-symlink-');
        const outsideRoot = await createTempRoot('happier-plugin-file-follow-dynamic-symlink-outside-');
        const grantedPath = join(root, 'session.jsonl');
        const outsidePath = join(outsideRoot, 'outside.jsonl');
        const linkedPath = join(root, 'current.jsonl');
        await writeFile(grantedPath, '{"safe":1}\n', 'utf8');
        await writeFile(outsidePath, '{"outside":1}\n', 'utf8');
        await symlink(grantedPath, linkedPath);
        const registry = createTranscriptFileFollowPathGrantRegistry();
        await registry.grant({
            pluginId: 'acme.transcript',
            runtimeId: 'runtime-1',
            scope: { kind: 'session', sessionId: 'session-1' },
            path: linkedPath,
            reason: 'testFixture',
            evidence: { kind: 'testOnly' },
        });
        const received: string[] = [];
        const service = createPluginTranscriptFileFollowService({
            pluginId: 'acme.transcript',
            runtimeId: 'runtime-1',
            readSessionId: () => 'session-1',
            fileFollowPathGrants: registry,
            watchFile: () => () => undefined,
            policy: {
                activeBurstPollIntervalMs: 60_000,
                activeFallbackPollIntervalMs: 60_000,
                idleFallbackPollIntervalMs: 60_000,
            },
        });

        try {
            const handle = await service.follow({
                path: linkedPath,
                startAt: 'end',
                onLine: (line) => {
                    received.push(`${line.sourcePath}:${line.line}`);
                },
            });
            await unlink(linkedPath);
            await symlink(outsidePath, linkedPath);
            await appendFile(outsidePath, '{"outside":2}\n', 'utf8');
            await handle.drainNow();
            await appendFile(grantedPath, '{"safe":2}\n', 'utf8');
            await handle.drainNow();
            await handle.close();

            expect(received).toEqual([`${await realpath(grantedPath)}:{"safe":2}`]);
        } finally {
            await rm(root, { recursive: true, force: true });
            await rm(outsideRoot, { recursive: true, force: true });
        }
    });

    it('stops delivering lines when an active dynamic grant expires', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-dynamic-expiry-close-');
        const filePath = join(root, 'session.jsonl');
        await writeFile(filePath, '', 'utf8');
        const registry = createTranscriptFileFollowPathGrantRegistry();
        await registry.grant({
            pluginId: 'acme.transcript',
            runtimeId: 'runtime-1',
            scope: { kind: 'session', sessionId: 'session-1' },
            path: filePath,
            reason: 'testFixture',
            evidence: { kind: 'testOnly' },
            expiresAtMs: Date.now() + 30,
        });
        const received: string[] = [];
        const service = createPluginTranscriptFileFollowService({
            pluginId: 'acme.transcript',
            runtimeId: 'runtime-1',
            readSessionId: () => 'session-1',
            fileFollowPathGrants: registry,
            watchFile: () => () => undefined,
            policy: {
                activeBurstPollIntervalMs: 60_000,
                activeFallbackPollIntervalMs: 60_000,
                idleFallbackPollIntervalMs: 60_000,
            },
        });

        try {
            const handle = await service.follow({
                path: filePath,
                startAt: 'end',
                onLine: (line) => {
                    received.push(line.line);
                },
            });
            await waitForTimerTick(80);
            await appendFile(filePath, '{"afterExpiry":true}\n', 'utf8');
            await handle.drainNow();
            await handle.close();

            expect(received).toEqual([]);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('delivers complete raw lines from granted paths without parsing provider rows', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-lines-');
        const filePath = join(root, 'session.jsonl');
        await writeFile(filePath, '{"one":1}\nnot-json\npartial', 'utf8');
        const received: Array<Readonly<{ line: string; sourcePath: string; sequence: number }>> = [];
        const service = createPluginTranscriptFileFollowService({
            allowedPathRoots: [root],
            watchFile: () => () => undefined,
            policy: {
                activeBurstPollIntervalMs: 60_000,
                activeFallbackPollIntervalMs: 60_000,
                idleFallbackPollIntervalMs: 60_000,
            },
        });

        try {
            const handle = await service.follow({
                path: filePath,
                startAt: 'beginning',
                onLine: (line) => {
                    received.push(line);
                },
            });
            await handle.close();

            const sourcePath = await realpath(filePath);
            expect(received).toEqual([
                { line: '{"one":1}', sourcePath, sequence: 1 },
                { line: 'not-json', sourcePath, sequence: 2 },
            ]);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('redrives a rejected plugin line through the unchanged live follow handle', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-rejected-line-');
        const filePath = join(root, 'session.jsonl');
        await writeFile(filePath, '{"seq":1}\n{"seq":2}\n{"seq":3}\n', 'utf8');
        const attempts: Array<Readonly<{ line: string; sequence: number }>> = [];
        const acknowledged: string[] = [];
        const errors: unknown[] = [];
        let rejectSecond = true;
        const service = createPluginTranscriptFileFollowService({
            allowedPathRoots: [root],
            watchFile: () => () => undefined,
            policy: {
                activeBurstPollIntervalMs: 25,
                activeFallbackPollIntervalMs: 25,
                idleFallbackPollIntervalMs: 25,
            },
        });

        try {
            const handle = await service.follow({
                path: filePath,
                startAt: 'beginning',
                onLine: async ({ line, sequence }) => {
                    attempts.push({ line, sequence });
                    if (line === '{"seq":2}' && rejectSecond) {
                        rejectSecond = false;
                        throw new Error('transient plugin delivery rejection');
                    }
                    acknowledged.push(line);
                },
                onError: (error) => {
                    errors.push(error);
                },
            });

            await vi.waitFor(() => {
                expect(acknowledged).toEqual(['{"seq":1}', '{"seq":2}', '{"seq":3}']);
            });
            await handle.close();

            expect(attempts).toEqual([
                { line: '{"seq":1}', sequence: 1 },
                { line: '{"seq":2}', sequence: 2 },
                { line: '{"seq":2}', sequence: 3 },
                { line: '{"seq":3}', sequence: 4 },
            ]);
            expect(errors).toHaveLength(1);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('notifies plugins when the followed transcript file resets', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-reset-');
        const filePath = join(root, 'session.jsonl');
        await writeFile(filePath, '{"old":true,"padding":"keeps initial file larger"}\n', 'utf8');
        const received: string[] = [];
        const resets: string[] = [];
        const service = createPluginTranscriptFileFollowService({
            allowedPathRoots: [root],
            watchFile: () => () => undefined,
            policy: {
                activeBurstPollIntervalMs: 60_000,
                activeFallbackPollIntervalMs: 60_000,
                idleFallbackPollIntervalMs: 60_000,
            },
        });

        try {
            const handle = await service.follow({
                path: filePath,
                startAt: 'end',
                onLine: (line) => {
                    received.push(line.line);
                },
                onReset: (event) => {
                    resets.push(event.reason);
                },
            });
            await writeFile(filePath, '{"new":true}\n', 'utf8');
            await handle.drainNow();
            await handle.close();

            expect(resets).toEqual(['truncated']);
            expect(received).toEqual(['{"new":true}']);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('supports explicit close, abort, and runtime disposal cleanup', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-lifecycle-');
        const explicitPath = join(root, 'explicit.jsonl');
        const abortPath = join(root, 'abort.jsonl');
        const retainedPath = join(root, 'retained.jsonl');
        await writeFile(explicitPath, '{"first":1}\n', 'utf8');
        await writeFile(abortPath, '', 'utf8');
        await writeFile(retainedPath, '', 'utf8');
        const registry = createPluginDisposableRegistry();
        const received: string[] = [];
        const service = createPluginTranscriptFileFollowService({
            allowedPathRoots: [root],
            addDisposable: registry.add,
            watchFile: () => () => undefined,
            policy: {
                activeBurstPollIntervalMs: 60_000,
                activeFallbackPollIntervalMs: 60_000,
                idleFallbackPollIntervalMs: 60_000,
            },
        });

        try {
            const explicit = await service.follow({
                path: explicitPath,
                startAt: 'beginning',
                onLine: (line) => {
                    received.push(`explicit:${line.line}`);
                },
            });
            await explicit.close();
            await appendFile(explicitPath, '{"afterClose":true}\n', 'utf8');
            await explicit.drainNow();

            const abortController = new AbortController();
            const aborted = await service.follow({
                path: abortPath,
                startAt: 'end',
                signal: abortController.signal,
                onLine: (line) => {
                    received.push(`abort:${line.line}`);
                },
            });
            abortController.abort();
            await appendFile(abortPath, '{"afterAbort":true}\n', 'utf8');
            await aborted.drainNow();

            const retained = await service.follow({
                path: retainedPath,
                startAt: 'end',
                onLine: (line) => {
                    received.push(`retained:${line.line}`);
                },
            });
            await registry.dispose();
            await appendFile(retainedPath, '{"afterDispose":true}\n', 'utf8');
            await retained.drainNow();

            expect(received).toEqual(['explicit:{"first":1}']);
        } finally {
            await registry.dispose().catch(() => undefined);
            await rm(root, { recursive: true, force: true });
        }
    });

    it('runs a bounded final drain during close when requested', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-final-drain-');
        const filePath = join(root, 'session.jsonl');
        await writeFile(filePath, '{"first":1}\n', 'utf8');
        const received: string[] = [];
        const service = createPluginTranscriptFileFollowService({
            allowedPathRoots: [root],
            watchFile: () => () => undefined,
            policy: {
                activeBurstPollIntervalMs: 60_000,
                activeFallbackPollIntervalMs: 60_000,
                idleFallbackPollIntervalMs: 60_000,
            },
        });

        try {
            const handle = await service.follow({
                path: filePath,
                startAt: 'end',
                onLine: (line) => {
                    received.push(line.line);
                },
            });
            await appendFile(filePath, '{"final":true}\n', 'utf8');
            await handle.close({ finalDrain: true, drainTimeoutMs: 1_000 });

            expect(received).toEqual(['{"final":true}']);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('closes safely from inside a line handler when final drain is requested', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-close-from-handler-');
        const filePath = join(root, 'session.jsonl');
        await writeFile(filePath, '', 'utf8');
        const received: string[] = [];
        const service = createPluginTranscriptFileFollowService({
            allowedPathRoots: [root],
            watchFile: () => () => undefined,
            policy: {
                activeBurstPollIntervalMs: 60_000,
                activeFallbackPollIntervalMs: 60_000,
                idleFallbackPollIntervalMs: 60_000,
            },
        });
        let handle: Awaited<ReturnType<typeof service.follow>>;

        try {
            handle = await service.follow({
                path: filePath,
                startAt: 'end',
                onLine: async (line) => {
                    received.push(line.line);
                    await handle.close({ finalDrain: true, drainTimeoutMs: 1_000 });
                },
            });
            await appendFile(filePath, '{"inside":true}\n{"after":true}\n', 'utf8');

            await expect(handle.drainNow({ timeoutMs: 2_000 })).resolves.toBeUndefined();
            await expect(handle.close()).resolves.toBeUndefined();
            expect(received).toEqual(['{"inside":true}']);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('honors external final-drain close while a line handler is in flight', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-external-final-drain-');
        const filePath = join(root, 'session.jsonl');
        await writeFile(filePath, '', 'utf8');
        const received: string[] = [];
        const firstLineStarted = createDeferred();
        const releaseFirstLine = createDeferred();
        const service = createPluginTranscriptFileFollowService({
            allowedPathRoots: [root],
            watchFile: () => () => undefined,
            policy: {
                activeBurstPollIntervalMs: 60_000,
                activeFallbackPollIntervalMs: 60_000,
                idleFallbackPollIntervalMs: 60_000,
                maxDrainRowsPerTick: 1,
            },
        });

        try {
            const handle = await service.follow({
                path: filePath,
                startAt: 'end',
                onLine: async (line) => {
                    received.push(line.line);
                    if (line.line === '{"first":true}') {
                        firstLineStarted.resolve();
                        await releaseFirstLine.promise;
                    }
                },
            });
            await appendFile(filePath, '{"first":true}\n{"second":true}\n', 'utf8');
            const drainPromise = handle.drainNow({ timeoutMs: 2_000 });
            await firstLineStarted.promise;
            const closePromise = handle.close({ finalDrain: true, drainTimeoutMs: 2_000 });

            await waitForTimerTick(20);
            expect(received).toEqual(['{"first":true}']);
            releaseFirstLine.resolve();
            await Promise.all([drainPromise, closePromise]);

            expect(received).toEqual(['{"first":true}', '{"second":true}']);
        } finally {
            releaseFirstLine.resolve();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('rejects unsupported strategies and invalid policy intervals with stable codes', async () => {
        const root = await createTempRoot('happier-plugin-file-follow-policy-');
        const filePath = join(root, 'session.jsonl');
        await writeFile(filePath, '', 'utf8');
        const service = createPluginTranscriptFileFollowService({ allowedPathRoots: [root] });

        try {
            await expect(service.follow({
                path: filePath,
                startAt: 'beginning',
                strategy: 'chokidar' as 'poll',
                onLine: () => undefined,
            })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_STRATEGY_UNSUPPORTED' });
            await expect(service.follow({
                path: filePath,
                startAt: 'beginning',
                policy: { pollIntervalMs: 24 },
                onLine: () => undefined,
            })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_POLICY_INVALID' });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

});
