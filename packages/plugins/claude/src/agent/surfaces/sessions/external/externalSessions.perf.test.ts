import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const fsStats = vi.hoisted(() => ({
    lstatCalls: 0,
    statJsonlCalls: 0,
    realpathCalls: 0,
    openCalls: 0,
    openInFlight: 0,
    peakOpenInFlight: 0,
    lstatJsonlInFlight: 0,
    peakLstatJsonlInFlight: 0,
    bytesReadTotal: 0,
    bytesReadAtOffsetZero: 0,
    delayOpenMs: 0,
    delayLstatJsonlMs: 0,
    trackedFilePath: null as string | null,
}));

function resetFsStats() {
    fsStats.lstatCalls = 0;
    fsStats.statJsonlCalls = 0;
    fsStats.realpathCalls = 0;
    fsStats.openCalls = 0;
    fsStats.openInFlight = 0;
    fsStats.peakOpenInFlight = 0;
    fsStats.lstatJsonlInFlight = 0;
    fsStats.peakLstatJsonlInFlight = 0;
    fsStats.bytesReadTotal = 0;
    fsStats.bytesReadAtOffsetZero = 0;
    fsStats.delayOpenMs = 0;
    fsStats.delayLstatJsonlMs = 0;
    fsStats.trackedFilePath = null;
}

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    const lstat: typeof actual.lstat = (async (...args: Parameters<typeof actual.lstat>) => {
        fsStats.lstatCalls += 1;
        const isJsonl = String(args[0]).endsWith('.jsonl');
        if (isJsonl) {
            fsStats.lstatJsonlInFlight += 1;
            fsStats.peakLstatJsonlInFlight = Math.max(fsStats.peakLstatJsonlInFlight, fsStats.lstatJsonlInFlight);
        }
        try {
            if (isJsonl && fsStats.delayLstatJsonlMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, fsStats.delayLstatJsonlMs));
            }
            return await actual.lstat(...args);
        } finally {
            if (isJsonl) fsStats.lstatJsonlInFlight -= 1;
        }
    }) as typeof actual.lstat;

    const stat: typeof actual.stat = (async (...args: Parameters<typeof actual.stat>) => {
        if (String(args[0]).endsWith('.jsonl')) {
            fsStats.statJsonlCalls += 1;
        }
        return await actual.stat(...args);
    }) as typeof actual.stat;

    const realpath: typeof actual.realpath = (async (...args: Parameters<typeof actual.realpath>) => {
        fsStats.realpathCalls += 1;
        return await actual.realpath(...args);
    }) as typeof actual.realpath;

    const open: typeof actual.open = async (...args) => {
        const filePath = String(args[0]);
        const isJsonl = filePath.endsWith('.jsonl');
        if (isJsonl) {
            fsStats.openCalls += 1;
            fsStats.openInFlight += 1;
            fsStats.peakOpenInFlight = Math.max(fsStats.peakOpenInFlight, fsStats.openInFlight);
        }
        try {
            if (isJsonl && fsStats.delayOpenMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, fsStats.delayOpenMs));
            }
            const handle = await actual.open(...args);
            if (!isJsonl || (fsStats.trackedFilePath && fsStats.trackedFilePath !== filePath)) {
                return handle;
            }
            const boundRead = handle.read.bind(handle) as (...readArgs: unknown[]) => Promise<{ bytesRead: number }>;
            return new Proxy(handle, {
                get(target, prop, receiver) {
                    if (prop === 'read') {
                        return async (...readArgs: unknown[]) => {
                            const position = typeof readArgs[3] === 'number' ? readArgs[3] : null;
                            const result = await boundRead(...readArgs);
                            fsStats.bytesReadTotal += result.bytesRead;
                            if (position === 0) {
                                fsStats.bytesReadAtOffsetZero += result.bytesRead;
                            }
                            return result;
                        };
                    }
                    const value = Reflect.get(target, prop, receiver) as unknown;
                    return typeof value === 'function' ? value.bind(target) : value;
                },
            });
        } finally {
            if (isJsonl) fsStats.openInFlight -= 1;
        }
    };

    return {
        ...actual,
        default: { ...actual.default, lstat, stat, realpath, open },
        lstat,
        stat,
        realpath,
        open,
    };
});

import { createClaudeExternalSessionsContribution } from './contribution.js';
import { discoverClaudeJsonlSessions, pageClaudeJsonlSessionFiles } from './files.js';
import { readClaudeJsonlSessionTitleWithIndex } from './metadata.js';
import { listClaudeExternalSessionCandidates } from './candidates.js';
import { pageClaudeExternalSessionTranscript, readAfterClaudeExternalSessionTranscript } from './transcript.js';

const roots: string[] = [];

afterEach(async () => {
    vi.restoreAllMocks();
    resetFsStats();
    while (roots.length > 0) {
        const root = roots.pop();
        if (root) await rm(root, { recursive: true, force: true });
    }
});

function invocation(maxSerializedBytes = 2 * 1024 * 1024) {
    return {
        signal: new AbortController().signal,
        deadlineAtMs: Date.now() + 30_000,
        maxSerializedBytes,
    };
}

describe('Claude external sessions performance contracts', () => {
    it('avoids quadratic JSON.stringify amplification during backward pageTranscript and forward readAfterTranscript', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-perf-transcript-'));
        roots.push(root);
        const configDir = join(root, '.claude');
        const projectId = 'perf-proj';
        const remoteSessionId = 'perf-session';
        const projectDir = join(configDir, 'projects', projectId);
        await mkdir(projectDir, { recursive: true });

        const lineCount = 150;
        const lines: string[] = [];
        let prevUuid: string | null = null;
        for (let i = 0; i < lineCount; i += 1) {
            const uuid = `msg-${String(i).padStart(4, '0')}`;
            lines.push(JSON.stringify({
                type: i % 2 === 0 ? 'user' : 'assistant',
                uuid,
                parentUuid: prevUuid,
                timestamp: `2026-06-08T00:00:${String(i % 60).padStart(2, '0')}.000Z`,
                message: {
                    role: i % 2 === 0 ? 'user' : 'assistant',
                    content: [{ type: 'text', text: `line ${i} ${'a'.repeat(800)}` }],
                },
            }));
            prevUuid = uuid;
        }
        await writeFile(join(projectDir, `${remoteSessionId}.jsonl`), `${lines.join('\n')}\n`, 'utf8');

        const contribution = createClaudeExternalSessionsContribution({ env: { CLAUDE_CONFIG_DIR: configDir } });
        const source = { kind: 'claudeConfig' as const, configDir, projectId };

        let stringifyCalls = 0;
        let stringifyBytes = 0;
        const origStringify = JSON.stringify;
        const stringifySpy = vi.spyOn(JSON, 'stringify').mockImplementation(((...args: Parameters<typeof JSON.stringify>) => {
            const result = origStringify(...args);
            stringifyCalls += 1;
            if (typeof result === 'string') stringifyBytes += Buffer.byteLength(result, 'utf8');
            return result;
        }) as typeof JSON.stringify);

        const t0 = performance.now();
        const backward = await contribution.pageTranscript({
            ...invocation(2 * 1024 * 1024),
            source,
            remoteSessionId,
            direction: 'older',
            maxItems: lineCount,
        });
        const backwardMs = performance.now() - t0;
        const backwardStringifyCalls = stringifyCalls;
        const backwardStringifyBytes = stringifyBytes;

        expect(backward.ok).toBe(true);
        if (!backward.ok) throw new Error('expected ok');
        expect(backward.value.items).toHaveLength(lineCount);
        const backwardResponseBytes = Buffer.byteLength(origStringify(backward), 'utf8');

        // Forward readAfterTranscript over all 150 lines from offset 0
        const startCursor = Buffer.from(origStringify({
            v: 1,
            kind: 'claudeForward',
            fileRelPath: `projects/${projectId}/${remoteSessionId}.jsonl`,
            offsetBytes: 0,
        }), 'utf8').toString('base64url');

        stringifyCalls = 0;
        stringifyBytes = 0;
        const t1 = performance.now();
        const forward = await contribution.readAfterTranscript({
            ...invocation(2 * 1024 * 1024),
            source,
            remoteSessionId,
            cursor: startCursor,
            maxItems: lineCount,
        });
        const forwardMs = performance.now() - t1;
        const forwardStringifyCalls = stringifyCalls;
        const forwardStringifyBytes = stringifyBytes;

        stringifySpy.mockRestore();

        expect(forward.ok).toBe(true);
        if (!forward.ok || forward.value.outcome !== 'advanced') throw new Error('expected advanced');
        expect(forward.value.items).toHaveLength(lineCount);
        const forwardResponseBytes = Buffer.byteLength(origStringify(forward), 'utf8');

        console.log(
            `[perf:claude:transcript] backward: calls=${backwardStringifyCalls} bytes=${backwardStringifyBytes} respBytes=${backwardResponseBytes} ratio=${(backwardStringifyBytes / backwardResponseBytes).toFixed(2)}x ms=${backwardMs.toFixed(1)} | ` +
            `forward: calls=${forwardStringifyCalls} bytes=${forwardStringifyBytes} respBytes=${forwardResponseBytes} ratio=${(forwardStringifyBytes / forwardResponseBytes).toFixed(2)}x ms=${forwardMs.toFixed(1)}`,
        );

        expect(backwardStringifyBytes).toBeLessThan(backwardResponseBytes * 4);
        expect(forwardStringifyBytes).toBeLessThan(forwardResponseBytes * 4);

        // Verify tight byte budget cutoff stays exact and never exceeds maxSerializedBytes.
        const tightBudget = Math.floor(backwardResponseBytes / 3);
        const bounded = await contribution.pageTranscript({
            ...invocation(tightBudget),
            source,
            remoteSessionId,
            direction: 'older',
            maxItems: lineCount,
        });
        expect(bounded.ok).toBe(true);
        if (!bounded.ok) throw new Error('expected bounded ok');
        expect(bounded.value.items.length).toBeGreaterThan(0);
        expect(bounded.value.items.length).toBeLessThan(lineCount);
        expect(bounded.value.hasMore).toBe(true);
        expect(bounded.value.nextCursor).toEqual(expect.any(String));
        expect(Buffer.byteLength(origStringify(bounded), 'utf8')).toBeLessThanOrEqual(tightBudget);
    });

    it('authorizes each project once and discovers files with bounded concurrency > 4 and minimal syscalls', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-perf-files-'));
        roots.push(root);
        const configDir = join(root, '.claude');
        const projectCount = 8;
        const filesPerProject = 10;
        const totalFiles = projectCount * filesPerProject;

        for (let p = 0; p < projectCount; p += 1) {
            const projectDir = join(configDir, 'projects', `proj-${String(p).padStart(2, '0')}`);
            await mkdir(projectDir, { recursive: true });
            for (let f = 0; f < filesPerProject; f += 1) {
                const filePath = join(projectDir, `sess-${p}-${f}.jsonl`);
                await writeFile(filePath, '{"type":"user","message":{"content":"hi"}}\n', 'utf8');
                const ts = new Date(1_700_000_000_000 + (p * filesPerProject + f) * 1000);
                await utimes(filePath, ts, ts);
            }
        }

        resetFsStats();
        fsStats.delayLstatJsonlMs = 5;
        const t0 = performance.now();
        const paged = await pageClaudeJsonlSessionFiles({
            source: { kind: 'claudeConfig', configDir },
            env: {},
            limit: 10,
            order: 'recent',
        });
        const pageMs = performance.now() - t0;
        const pageLstat = fsStats.lstatCalls;
        const pageRealpath = fsStats.realpathCalls;
        const pagePeak = fsStats.peakLstatJsonlInFlight;

        expect(paged.entries).toHaveLength(10);
        expect(paged.entries[0]?.remoteSessionId).toBe(`sess-${projectCount - 1}-${filesPerProject - 1}`);

        resetFsStats();
        fsStats.delayLstatJsonlMs = 5;
        const t1 = performance.now();
        const discovered = await discoverClaudeJsonlSessions({
            source: { kind: 'claudeConfig', configDir },
            env: {},
        });
        const discoverMs = performance.now() - t1;
        const discoverLstat = fsStats.lstatCalls;
        const discoverRealpath = fsStats.realpathCalls;
        const discoverStatJsonl = fsStats.statJsonlCalls;
        const discoverPeak = fsStats.peakLstatJsonlInFlight;

        expect(discovered).toHaveLength(totalFiles);

        console.log(
            `[perf:claude:files] page(recent): lstat=${pageLstat} realpath=${pageRealpath} peak=${pagePeak} ms=${pageMs.toFixed(1)} | ` +
            `discover: lstat=${discoverLstat} realpath=${discoverRealpath} statJsonl=${discoverStatJsonl} peak=${discoverPeak} ms=${discoverMs.toFixed(1)}`,
        );

        // 2 root realpaths (configDir + projects) + 8 project realpaths = 10 (not 82!)
        expect(pageRealpath).toBeLessThanOrEqual(projectCount + 4);
        // 8 project lstats + 80 file lstats = 88 (not 160!)
        expect(pageLstat).toBeLessThanOrEqual(totalFiles + projectCount + 4);
        expect(pagePeak).toBeGreaterThan(4);
        expect(pagePeak).toBeLessThanOrEqual(16);

        expect(discoverRealpath).toBeLessThanOrEqual(projectCount + 4);
        expect(discoverStatJsonl).toBe(0);
        expect(discoverPeak).toBeGreaterThan(4);
        expect(discoverPeak).toBeLessThanOrEqual(16);
    });

    it('stops cold head metadata scan after incremental small chunk instead of reading 1MB and parsing 2048 lines', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-perf-metadata-'));
        roots.push(root);
        const filePath = join(root, 'big-session.jsonl');
        const transcript = [
            `${JSON.stringify({ type: 'user', cwd: '/repo/app', timestamp: '2026-06-08T00:00:00.000Z', message: { content: 'Fix perf bug' } })}\n`,
            ...Array.from({ length: 2_500 }, (_, i) => `${JSON.stringify({ type: 'progress', idx: i, data: 'x'.repeat(1_024) })}\n`),
            `${JSON.stringify({ type: 'ai-title', sessionId: 'big-session', aiTitle: 'AI perf title' })}\n`,
            `${JSON.stringify({ type: 'custom-title', sessionId: 'big-session', customTitle: 'Custom perf title' })}\n`,
        ].join('');
        await writeFile(filePath, transcript, 'utf8');

        resetFsStats();
        fsStats.trackedFilePath = filePath;
        let parseCalls = 0;
        const origParse = JSON.parse;
        const parseSpy = vi.spyOn(JSON, 'parse').mockImplementation(((...args: Parameters<typeof JSON.parse>) => {
            parseCalls += 1;
            return origParse(...args);
        }) as typeof JSON.parse);

        const t0 = performance.now();
        const result = await readClaudeJsonlSessionTitleWithIndex({
            filePath,
            remoteSessionId: 'big-session',
        });
        const elapsedMs = performance.now() - t0;
        parseSpy.mockRestore();

        expect(result).toMatchObject({
            title: 'Custom perf title',
            cwd: '/repo/app',
            indexState: {
                customTitle: 'Custom perf title',
                aiTitle: 'AI perf title',
                fallbackTitle: 'Fix perf bug',
                cwd: '/repo/app',
            },
        });

        console.log(
            `[perf:claude:metadata] headBytesAtZero=${fsStats.bytesReadAtOffsetZero} totalBytesRead=${fsStats.bytesReadTotal} jsonParseCalls=${parseCalls} ms=${elapsedMs.toFixed(1)}`,
        );

        // Head scan should read <= 32KB (16KB initial chunk), not 1MB!
        expect(fsStats.bytesReadAtOffsetZero).toBeLessThanOrEqual(32 * 1024);
        // Should parse only a handful of lines (tail title records + small head chunk), not 2048!
        expect(parseCalls).toBeLessThan(100);
    });

    it('hydrates cold candidate metadata with bounded concurrency up to 16 while preserving deterministic order', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-perf-candidates-'));
        roots.push(root);
        const configDir = join(root, '.claude');
        const projectDir = join(configDir, 'projects', 'proj-cold');
        await mkdir(projectDir, { recursive: true });
        const count = 32;
        for (let i = 0; i < count; i += 1) {
            const filePath = join(projectDir, `session-${String(i).padStart(3, '0')}.jsonl`);
            await writeFile(
                filePath,
                `${JSON.stringify({ type: 'user', cwd: `/repo/${i}`, message: { content: `Task ${i}` } })}\n`,
                'utf8',
            );
            const ts = new Date(1_700_000_000_000 + i * 1_000);
            await utimes(filePath, ts, ts);
        }

        resetFsStats();
        fsStats.delayOpenMs = 8;
        const t0 = performance.now();
        const listed = await listClaudeExternalSessionCandidates({
            source: { kind: 'claudeConfig', configDir },
            env: {},
            limit: count,
        });
        const elapsedMs = performance.now() - t0;

        expect(listed.candidates).toHaveLength(count);
        expect(listed.candidates[0]).toMatchObject({ remoteSessionId: 'session-031', title: 'Task 31', cwd: '/repo/31' });
        expect(listed.candidates[count - 1]).toMatchObject({ remoteSessionId: 'session-000', title: 'Task 0', cwd: '/repo/0' });

        console.log(
            `[perf:claude:candidates] count=${count} peakOpenInFlight=${fsStats.peakOpenInFlight} ms=${elapsedMs.toFixed(1)}`,
        );

        expect(fsStats.peakOpenInFlight).toBeGreaterThanOrEqual(8);
        expect(fsStats.peakOpenInFlight).toBeLessThanOrEqual(16);
    });

    it('avoids re-reading the file from disk for branch selection on live tail readAfter when reachedEnd', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-perf-tail-'));
        roots.push(root);
        const configDir = join(root, '.claude');
        const projectId = 'tail-proj';
        const remoteSessionId = 'tail-session';
        const projectDir = join(configDir, 'projects', projectId);
        await mkdir(projectDir, { recursive: true });
        const filePath = join(projectDir, `${remoteSessionId}.jsonl`);

        const lines: string[] = [];
        let prevUuid: string | null = null;
        for (let i = 0; i < 200; i += 1) {
            const uuid = `hist-${String(i).padStart(4, '0')}`;
            lines.push(JSON.stringify({
                type: 'assistant',
                uuid,
                parentUuid: prevUuid,
                timestamp: '2026-06-08T00:00:00.000Z',
                message: { content: [{ type: 'text', text: `history ${i} ${'z'.repeat(1_024)}` }] },
            }));
            prevUuid = uuid;
        }
        await writeFile(filePath, `${lines.join('\n')}\n`, 'utf8');

        const source = { kind: 'claudeConfig' as const, configDir, projectId };
        const tailPage = await pageClaudeExternalSessionTranscript({
            source,
            env: {},
            providerSessionId: remoteSessionId,
            direction: 'older',
            maxBytes: 256 * 1024,
            maxItems: 5,
        });
        expect(tailPage.tailCursor).toEqual(expect.any(String));

        // Append a sidechain line + one active branch line
        await appendFile(
            filePath,
            [
                JSON.stringify({
                    type: 'assistant',
                    uuid: 'sidechain-1',
                    parentUuid: prevUuid,
                    isSidechain: true,
                    timestamp: '2026-06-08T00:01:00.000Z',
                    message: { content: [{ type: 'text', text: 'sidechain ignored' }] },
                }),
                JSON.stringify({
                    type: 'assistant',
                    uuid: 'live-1',
                    parentUuid: prevUuid,
                    timestamp: '2026-06-08T00:01:01.000Z',
                    message: { content: [{ type: 'text', text: 'live tail message' }] },
                }),
            ].join('\n') + '\n',
            'utf8',
        );

        resetFsStats();
        fsStats.trackedFilePath = filePath;
        const t0 = performance.now();
        const after = await readAfterClaudeExternalSessionTranscript({
            source,
            env: {},
            providerSessionId: remoteSessionId,
            cursor: tailPage.tailCursor!,
            maxBytes: 256 * 1024,
            maxItems: 50,
        });
        const elapsedMs = performance.now() - t0;

        expect(after.items).toHaveLength(1);
        expect(JSON.stringify(after.items[0])).toContain('live tail message');
        expect(JSON.stringify(after.items)).not.toContain('sidechain ignored');

        console.log(
            `[perf:claude:tailBranch] openCalls=${fsStats.openCalls} bytesReadTotal=${fsStats.bytesReadTotal} ms=${elapsedMs.toFixed(1)}`,
        );

        // Only anchor hash (<= 64KB) + forward read of 2 new lines (~400B) + new forward cursor anchor;
        // must NOT re-read the 200KB+ file backward for readClaudeExternalTranscriptBranch!
        expect(fsStats.bytesReadTotal).toBeLessThan(140 * 1024);
        // Specifically: anchor validation + forward read + nextCursor anchor = 3 opens (not 4 with branch walk!)
        expect(fsStats.openCalls).toBeLessThanOrEqual(3);
    });
});
