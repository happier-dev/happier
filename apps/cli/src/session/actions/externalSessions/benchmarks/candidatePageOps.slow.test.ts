import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { AgentExternalSessionsManagedEndpointRead } from '@happier-dev/plugin-sdk/sessions/external';
import {
    activate as activateClaudePlugin,
    PLUGIN_MANIFEST as CLAUDE_PLUGIN_MANIFEST,
} from '@happier-dev/plugins-claude';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    ExternalSessionProviderFailureError,
    type ExternalSessionCandidatesPage,
} from '@/session/external/providerOps';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';

import { executeExternalSessionCandidateQuery } from '../candidateQuery';

const roots: string[] = [];
const unavailableManagedEndpointRead: AgentExternalSessionsManagedEndpointRead = async () => {
    throw new Error('unavailable');
};
const unavailableInvocationExec = createUnavailablePluginServices().exec;
// Packaged process execution is outside these transcript-only fixtures.
const unavailableInvocationRipgrep = { run: async () => { throw new Error('Packaged ripgrep unavailable in transcript fixture'); } };

describe('MEASURE candidate page operations', () => {
    afterEach(async () => {
        vi.unstubAllEnvs();
        await Promise.all(roots.splice(0).map(async (root) => {
            await rm(root, { recursive: true, force: true });
        }));
    });

    it('counts native calls for first, continued, and reopened 50-row Browse pages', async () => {
        const activeServerDir = await mkdtemp(join(tmpdir(), 'measure-server-'));
        const configDir = realpathSync(await mkdtemp(join(tmpdir(), 'measure-claude-')));
        roots.push(activeServerDir, configDir);
        const projectCount = 8;
        const perProject = 125;
        const baseSeconds = 1_700_000_000;
        for (let project = 0; project < projectCount; project += 1) {
            const projectDir = join(configDir, 'projects', `project-${String(project).padStart(2, '0')}`);
            await mkdir(projectDir, { recursive: true });
            for (let index = 0; index < perProject; index += 1) {
                const ordinal = (project * perProject) + index;
                const path = join(projectDir, `session-${String(ordinal).padStart(5, '0')}.jsonl`);
                await writeFile(
                    path,
                    `${JSON.stringify({ type: 'user', message: { role: 'user', content: `Session ${ordinal} first user message` } })}\n`,
                    'utf8',
                );
                await utimes(path, baseSeconds + ordinal, baseSeconds + ordinal);
            }
        }
        // A real ~/.claude carries history.jsonl, which the Claude title owner
        // scans backward for a custom/ai title before it touches the session
        // file. Omitting it makes every title read look free.
        await writeFile(
            join(configDir, 'history.jsonl'),
            `${Array.from({ length: 4_000 }, (_unused, entry) => JSON.stringify({
                display: `history prompt ${entry} ${'x'.repeat(120)}`,
                pastedContents: {},
                timestamp: (baseSeconds + entry) * 1000,
            })).join('\n')}\n`,
            'utf8',
        );
        vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

        const activation = await createPluginTestkit({
            manifest: CLAUDE_PLUGIN_MANIFEST,
            module: { activate: activateClaudePlugin },
        });
        const contribution = activation.registration('agents', 'claude')?.externalSessions;
        await activation.dispose();
        if (!contribution) throw new Error('no contribution');
        const source = { kind: 'claudeConfig', configDir } as const;

        let listCalls = 0;
        const leafListCandidates: Parameters<typeof executeExternalSessionCandidateQuery>[0]['listCandidates'] = async (request) => {
            listCalls += 1;
            const result = await contribution.listCandidates({
                source,
                ...(request.cursor ? { cursor: request.cursor } : {}),
                ...(request.searchTerm ? { searchTerm: request.searchTerm } : {}),
                ...(request.searchMode ? { searchMode: request.searchMode } : {}),
                ...(request.readCandidateIndexState ? { readCandidateIndexState: request.readCandidateIndexState } : {}),
                maxItems: request.limit,
                maxSerializedBytes: 1_048_576,
                signal: new AbortController().signal,
                deadlineAtMs: Date.now() + 15_000,
                managedEndpointRead: unavailableManagedEndpointRead,
                exec: unavailableInvocationExec,
                ripgrep: unavailableInvocationRipgrep,
            });
            if (!result.ok) {
                throw new ExternalSessionProviderFailureError({
                    code: result.code,
                    operation: 'listCandidates',
                    message: result.message ?? 'failed',
                    retryable: result.retryable ?? false,
                });
            }
            return result.value as ExternalSessionCandidatesPage;
        };
        const query = (cursor?: string) => executeExternalSessionCandidateQuery({
            activeServerDir,
            agentSourceCustody: { kind: 'development', registeredRootId: 'fixture-source-root' },
            agentIdentity: { pluginId: 'happier.claude', localId: 'claude' },
            source,
            ...(cursor ? { cursor } : {}),
            limit: 50,
            listCandidates: leafListCandidates,
        });

        const firstStart = performance.now();
        const first = await query();
        const firstMs = performance.now() - firstStart;
        expect(first.candidates).toHaveLength(50);
        expect(listCalls).toBe(1);
        expect(first.nextCursor).toEqual(expect.any(String));

        const continuedStart = performance.now();
        const continued = await query(first.nextCursor ?? undefined);
        const continuedMs = performance.now() - continuedStart;
        expect(continued.candidates).toHaveLength(50);
        expect(listCalls).toBe(2);

        const reopenedStart = performance.now();
        const reopened = await query();
        const reopenedMs = performance.now() - reopenedStart;
        expect(reopened.candidates).toEqual(first.candidates);
        expect(listCalls).toBe(3);
        // eslint-disable-next-line no-console
        console.log(`BROWSE PAGES: corpus=${projectCount * perProject} nativeCalls=${listCalls} firstMs=${firstMs.toFixed(1)} continuationMs=${continuedMs.toFixed(1)} reopenedMs=${reopenedMs.toFixed(1)}`);
    }, 600_000);

    it('attributes the per-row title read to history.jsonl', async () => {
        const configDir = realpathSync(await mkdtemp(join(tmpdir(), 'measure-title-')));
        roots.push(configDir);
        const projectDir = join(configDir, 'projects', 'project-00');
        await mkdir(projectDir, { recursive: true });
        for (let index = 0; index < 200; index += 1) {
            const path = join(projectDir, `session-${String(index).padStart(5, '0')}.jsonl`);
            await writeFile(
                path,
                `${JSON.stringify({ type: 'user', message: { role: 'user', content: `Session ${index} first user message` } })}\n`,
                'utf8',
            );
            await utimes(path, 1_700_000_000 + index, 1_700_000_000 + index);
        }
        vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
        const activation = await createPluginTestkit({
            manifest: CLAUDE_PLUGIN_MANIFEST,
            module: { activate: activateClaudePlugin },
        });
        const contribution = activation.registration('agents', 'claude')?.externalSessions;
        await activation.dispose();
        if (!contribution) throw new Error('no contribution');
        const source = { kind: 'claudeConfig', configDir } as const;

        // The whole 200-row corpus through the real crawl chunk, four chunks of 50.
        const crawl = async (label: string) => {
            const start = performance.now();
            let cursor: string | undefined;
            let rows = 0;
            let titled = 0;
            for (let chunk = 0; chunk < 4; chunk += 1) {
                const result = await contribution.listCandidates({
                    source,
                    ...(cursor ? { cursor } : {}),
                    maxItems: 50,
                    maxSerializedBytes: 1_048_576,
                    signal: new AbortController().signal,
                    deadlineAtMs: Date.now() + 60_000,
                    managedEndpointRead: unavailableManagedEndpointRead,
                    exec: unavailableInvocationExec,
                    ripgrep: unavailableInvocationRipgrep,
                });
                if (!result.ok) throw new Error(`listCandidates failed: ${result.code}`);
                const page = result.value as ExternalSessionCandidatesPage;
                rows += page.candidates.length;
                titled += page.candidates.filter((row) => typeof row.title === 'string').length;
                if (!page.nextCursor) break;
                cursor = page.nextCursor;
            }
            const elapsed = performance.now() - start;
            // eslint-disable-next-line no-console
            console.log(`CRAWL ${label}: rows=${rows} titled=${titled} wallMs=${elapsed.toFixed(1)} perRowMs=${(elapsed / Math.max(1, rows)).toFixed(3)}`);
        };

        await crawl('no history.jsonl');
        const historyPath = join(configDir, 'history.jsonl');
        await writeFile(
            historyPath,
            `${Array.from({ length: 4_000 }, (_unused, entry) => JSON.stringify({
                display: `history prompt ${entry} ${'x'.repeat(120)}`,
                pastedContents: {},
                timestamp: 1_700_000_000_000 + entry,
            })).join('\n')}\n`,
            'utf8',
        );
        // eslint-disable-next-line no-console
        console.log(`HISTORY BYTES: ${(await stat(historyPath)).size}`);
        await crawl('with history.jsonl');
    }, 600_000);
});
