import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { GEMINI_PLUGIN } from '@happier-dev/plugins-gemini/manifest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it } from 'vitest';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';

import { projectAgentPreflightSessionControlsCatalogEntry } from './agentCatalogEntryHooks';

describe('Gemini shared native state resume', () => {
    it.each(['--acp', '--experimental-acp'])('loads a retained session through a CLI that accepts only %s', async flag => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-gemini-resume-')));
        const fixture = await createPluginTestkit({ manifest: GEMINI_PLUGIN.manifest, module: { activate: GEMINI_PLUGIN.activate } });
        try {
            await writeFile(join(root, 'retained-session.json'), JSON.stringify({ sessionId: 'native-retained' }));
            const script = writeAcpTestAgentScript({ dir: root, fileName: 'gemini-fixture.mjs', source: `
                import { appendFileSync, readFileSync } from 'node:fs';
                import { createInterface } from 'node:readline';
                const [argument] = process.argv.slice(2);
                const flag = ${JSON.stringify(flag)};
                appendFileSync('invocations.txt', argument + '\\n');
                if (argument === '--help') {
                    console.log('Usage: gemini ' + flag);
                    process.exit(0);
                }
                if (argument !== flag) process.exit(2);

                let initialized = false;
                for await (const line of createInterface({ input: process.stdin })) {
                    const { id, method, params } = JSON.parse(line);
                    if (id === undefined) continue;
                    if (method === 'initialize' && params.protocolVersion === 1) {
                        initialized = true;
                        console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } }));
                    } else if (method === 'session/load' && initialized && params.cwd === process.cwd() && params.mcpServers.length === 0) {
                        appendFileSync('load-requests.txt', params.sessionId + '\\n');
                        const retained = JSON.parse(readFileSync('retained-session.json', 'utf8'));
                        const reply = params.sessionId === retained.sessionId
                            ? { result: {} } : { error: { code: -32000, message: 'Session unavailable' } };
                        console.log(JSON.stringify({ jsonrpc: '2.0', id, ...reply }));
                    } else {
                        console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid request' } }));
                    }
                }
            ` });
            const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
            const executable = writeExecutableShimSync({
                dir: root, fileName: process.platform === 'win32' ? 'gemini.cmd' : 'gemini',
                contents: process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
                    : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`,
            });
            const agent = fixture.registration('agents', 'gemini');
            const preflightSessionControls = agent?.preflightSessionControls;
            const verify = agent?.connectedAccountLaunch?.continuity?.verifyResumeReachable;
            if (!preflightSessionControls || !verify) throw new Error('Gemini resume support is unavailable');
            const projected = projectAgentPreflightSessionControlsCatalogEntry({
                agentId: 'gemini', preflightSessionControls,
                systemTools: [{ id: 'gemini-cli', title: 'Gemini fixture', executableNames: [executable] }],
                retirementSignal: new AbortController().signal, isCurrent: () => true,
            });
            const adapter = await projected.getPreflightSessionControlsProbeAdapter?.();
            if (!adapter?.withNativeInspection) throw new Error('Native resume inspection is unavailable');
            const inspect = (vendorResumeId: string) => adapter.withNativeInspection!({ cwd: root, env: {} }, nativeInspection => verify({
                vendorResumeId,
                nativeInspection,
                sessionFiles: {
                    async verifyDeclaredPaths() { return { found: false }; },
                    async findDeclaredCandidate() { return { found: false }; },
                },
            }));

            await expect(inspect('native-retained')).resolves.toEqual({ ok: true, proof: 'native_session' });
            await expect(inspect('missing-session')).resolves.toEqual({ ok: false, reason: 'gemini_resume_unreachable' });
            expect(await readFile(join(root, 'load-requests.txt'), 'utf8')).toBe('native-retained\nmissing-session\n');
            expect(await readFile(join(root, 'invocations.txt'), 'utf8')).toBe(`--help\n${flag}\n--help\n${flag}\n`);
        } finally {
            await fixture.dispose();
            await rm(root, { recursive: true, force: true });
        }
    });
});
