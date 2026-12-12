import { appendFileSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { getProjectPath } from '@/backends/claude/utils/path';

describe('repairClaudeTranscriptAfterInterrupt', () => {
    it('repairs transcripts without relying on full-file reads (tail-read)', async () => {
        vi.resetModules();
        vi.doMock('node:fs/promises', async (importOriginal) => {
            const original = (await importOriginal()) as typeof import('node:fs/promises');
            return {
                ...original,
                // If the implementation still uses readFile(), it will fail to repair and this test should fail.
                readFile: vi.fn(async () => {
                    throw new Error('readFile disabled by test');
                }),
            };
        });

        const baseDir = await mkdtemp(join(tmpdir(), 'happier-claude-repair-tail-read-'));
        const claudeConfigDir = join(baseDir, 'claude-config');
        const workDir = join(baseDir, 'work');
        await mkdir(claudeConfigDir, { recursive: true });
        await mkdir(workDir, { recursive: true });
        const projectDir = getProjectPath(workDir, claudeConfigDir);
        await mkdir(projectDir, { recursive: true });
        const transcriptPath = join(projectDir, 'sess_1.jsonl');

        await writeFile(
            transcriptPath,
            JSON.stringify({
                type: 'assistant',
                uuid: 'asst_1',
                isSidechain: false,
                sessionId: 'sess_1',
                message: {
                    role: 'assistant',
                    content: [
                        {
                            type: 'tool_use',
                            id: ' toolu_1\n',
                            name: 'Bash',
                            input: { command: 'sleep 1000' },
                        },
                    ],
                },
            }) + '\n',
            'utf8',
        );

        const { repairClaudeTranscriptAfterInterrupt } = await import('./repairClaudeTranscriptAfterInterrupt');

        await repairClaudeTranscriptAfterInterrupt({
            sessionId: 'sess_1',
            transcriptPath,
            workDir,
            claudeConfigDir,
        });

        const updated = await readFile(transcriptPath, 'utf8');
        expect(updated).toContain('\"type\":\"tool_result\"');
        const appended = updated
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line))
            .find((entry) => entry?.message?.content?.some((block: any) => block?.type === 'tool_result'));
        expect(appended?.message?.content?.[0]?.tool_use_id).toBe(' toolu_1\n');
        expect(updated).toContain('Interrupted');
    });

    it('repairs the original project transcript after a workspace change, exactly once', async () => {
        vi.resetModules();
        const baseDir = await mkdtemp(join(tmpdir(), 'happier-claude-repair-chained-'));
        const claudeConfigDir = join(baseDir, 'claude-config');
        const workDir = join(baseDir, 'work');
        await mkdir(claudeConfigDir, { recursive: true });
        await mkdir(workDir, { recursive: true });
        const projectDir = join(claudeConfigDir, 'projects', 'C--Users-me');
        await mkdir(projectDir, { recursive: true });
        const transcriptPath = join(projectDir, 'sess_1.jsonl');

        const original = [
            {
                parentUuid: 'user_0',
                type: 'assistant',
                uuid: 'asst_1',
                isSidechain: false,
                sessionId: 'sess_1',
                cwd: workDir,
                timestamp: '2026-10-19T12:00:00.000Z',
                message: {
                    id: 'msg_1',
                    role: 'assistant',
                    content: [
                        { type: 'tool_use', id: 'toolu_completed', name: 'Bash', input: { command: 'pwd' } },
                        { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'sleep 1000' } },
                        { type: 'tool_use', id: 'toolu_2', name: 'Bash', input: { command: 'sleep 2000' } },
                    ],
                },
            },
            {
                parentUuid: 'asst_1',
                type: 'user',
                uuid: 'user_1',
                isSidechain: false,
                sessionId: 'sess_1',
                cwd: workDir,
                timestamp: '2026-10-19T12:00:01.000Z',
                message: {
                    role: 'user',
                    content: [{ type: 'tool_result', tool_use_id: 'toolu_completed', content: workDir, is_error: false }],
                },
            },
        ].map((entry) => `${JSON.stringify(entry)}\n`).join('');
        await writeFile(transcriptPath, original, 'utf8');

        const { repairClaudeTranscriptAfterInterrupt } = await import('./repairClaudeTranscriptAfterInterrupt');
        await repairClaudeTranscriptAfterInterrupt({ sessionId: 'sess_1', transcriptPath, workDir, claudeConfigDir });

        const repaired = await readFile(transcriptPath, 'utf8');
        expect(repaired.startsWith(original)).toBe(true);
        const lines = repaired.split('\n').filter(Boolean);
        expect(lines).toHaveLength(3);
        const appended = JSON.parse(lines[2] as string);
        // Claude Code rejects the whole transcript ("No conversation found") when an entry is not
        // linked into the conversation chain with its session identity.
        expect(appended).toMatchObject({
            type: 'user',
            parentUuid: 'asst_1',
            isSidechain: false,
            sessionId: 'sess_1',
            cwd: workDir,
            message: {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_1', content: 'Interrupted', is_error: true },
                    { type: 'tool_result', tool_use_id: 'toolu_2', content: 'Interrupted', is_error: true },
                ],
            },
        });
        expect(appended.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
        expect(Number.isNaN(Date.parse(appended.timestamp))).toBe(false);

        await repairClaudeTranscriptAfterInterrupt({ sessionId: 'sess_1', transcriptPath, workDir, claudeConfigDir });
        expect(await readFile(transcriptPath, 'utf8')).toBe(repaired);
    });

    it.each([
        { recordedId: 'sess_unrelated', repairsTail: false },
        { recordedId: 'sess_expected', repairsTail: true },
    ])('repairs an incomplete tail only when its native records prove ownership ($recordedId)', async ({ recordedId, repairsTail }) => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-repair-unrelated-'));
        const claudeConfigDir = join(root, 'claude-config');
        const workDir = join(root, 'selected-workspace');
        const transcriptDir = getProjectPath(join(root, 'recorded-workspace'), claudeConfigDir);
        const transcriptPath = join(transcriptDir, 'sess_expected.jsonl');
        const completedRecord = `${JSON.stringify({ type: 'user', uuid: 'first-message', sessionId: recordedId })}\n`;
        const original = `${completedRecord}{"type":`;
        try {
            await mkdir(transcriptDir, { recursive: true });
            await writeFile(transcriptPath, original, 'utf8');

            const { repairClaudeTranscriptAfterInterrupt } = await import('./repairClaudeTranscriptAfterInterrupt');
            await repairClaudeTranscriptAfterInterrupt({ sessionId: 'sess_expected', transcriptPath, workDir, claudeConfigDir });

            expect(await readFile(transcriptPath, 'utf8')).toBe(repairsTail ? completedRecord : original);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('ignores tool_use blocks echoed by non-conversation entries such as api-request-blob', async () => {
        vi.resetModules();
        const baseDir = await mkdtemp(join(tmpdir(), 'happier-claude-repair-request-blob-'));
        const claudeConfigDir = join(baseDir, 'claude-config');
        const workDir = join(baseDir, 'work');
        await mkdir(claudeConfigDir, { recursive: true });
        await mkdir(workDir, { recursive: true });
        const projectDir = getProjectPath(workDir, claudeConfigDir);
        await mkdir(projectDir, { recursive: true });
        const transcriptPath = join(projectDir, 'sess_1.jsonl');

        const toolUse = { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } };
        // Shape observed in Claude Code 2.1.303 transcripts: the completed tool turn is followed by an
        // api-request-blob that re-records the earlier assistant message for the next API request.
        const original = [
            { parentUuid: 'user_0', type: 'assistant', uuid: 'asst_1', isSidechain: false, sessionId: 'sess_1', message: { role: 'assistant', content: [toolUse] } },
            {
                parentUuid: 'asst_1',
                type: 'user',
                uuid: 'user_1',
                isSidechain: false,
                sessionId: 'sess_1',
                message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok', is_error: false }] },
            },
            { type: 'api-request-blob', hash: 'h1', sessionId: 'sess_1', message: { role: 'assistant', content: [toolUse] } },
            { parentUuid: 'user_1', type: 'assistant', uuid: 'asst_2', isSidechain: false, sessionId: 'sess_1', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } },
        ]
            .map((entry) => `${JSON.stringify(entry)}\n`)
            .join('');
        await writeFile(transcriptPath, original, 'utf8');

        const { repairClaudeTranscriptAfterInterrupt } = await import('./repairClaudeTranscriptAfterInterrupt');
        await repairClaudeTranscriptAfterInterrupt({ sessionId: 'sess_1', transcriptPath, workDir, claudeConfigDir });

        expect(await readFile(transcriptPath, 'utf8')).toBe(original);
    });

    it('waits briefly for an in-flight tool_result to land and avoids appending a duplicate interrupted tool_result', async () => {
        const previousTimeout = process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_TIMEOUT_MS;
        const previousPoll = process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_POLL_INTERVAL_MS;
        process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_TIMEOUT_MS = '250';
        process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_POLL_INTERVAL_MS = '10';
        try {
            vi.resetModules();
            const baseDir = await mkdtemp(join(tmpdir(), 'happier-claude-repair-wait-dupe-'));
            const claudeConfigDir = join(baseDir, 'claude-config');
            const workDir = join(baseDir, 'work');
            await mkdir(claudeConfigDir, { recursive: true });
            await mkdir(workDir, { recursive: true });
            const projectDir = getProjectPath(workDir, claudeConfigDir);
            await mkdir(projectDir, { recursive: true });
            const transcriptPath = join(projectDir, 'sess_1.jsonl');

            const toolUse = `${JSON.stringify({
                type: 'assistant',
                uuid: 'asst_1',
                isSidechain: false,
                sessionId: 'sess_1',
                message: {
                    role: 'assistant',
                    content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'sleep 1000' } }],
                },
            })}\n`;
            const toolResult = `${JSON.stringify({
                parentUuid: 'asst_1',
                type: 'user',
                uuid: 'user_1',
                isSidechain: false,
                sessionId: 'sess_1',
                message: {
                    role: 'user',
                    content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'Real tool result', is_error: false }],
                },
            })}\n`;
            await writeFile(transcriptPath, toolUse, 'utf8');

            const { repairClaudeTranscriptAfterInterrupt } = await import('./repairClaudeTranscriptAfterInterrupt');
            const providerWrite = (async () => {
                await new Promise((resolve) => setTimeout(resolve, 75));
                await appendFile(transcriptPath, toolResult, 'utf8');
            })();
            try {
                await repairClaudeTranscriptAfterInterrupt({ sessionId: 'sess_1', transcriptPath, workDir, claudeConfigDir });
            } finally {
                await providerWrite;
            }

            expect(await readFile(transcriptPath, 'utf8')).toBe(toolUse + toolResult);
        } finally {
            if (previousTimeout === undefined) {
                delete process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_TIMEOUT_MS;
            } else {
                process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_TIMEOUT_MS = previousTimeout;
            }
            if (previousPoll === undefined) {
                delete process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_POLL_INTERVAL_MS;
            } else {
                process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_POLL_INTERVAL_MS = previousPoll;
            }
        }
    });

    it('waits briefly for an in-flight trailing JSONL line to settle before truncating', async () => {
        const previousTimeout = process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_TIMEOUT_MS;
        const previousPoll = process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_POLL_INTERVAL_MS;
        process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_TIMEOUT_MS = '250';
        process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_POLL_INTERVAL_MS = '10';
        try {
            vi.resetModules();
            const baseDir = await mkdtemp(join(tmpdir(), 'happier-claude-repair-tail-settle-'));
            const claudeConfigDir = join(baseDir, 'claude-config');
            const workDir = join(baseDir, 'work');
            await mkdir(claudeConfigDir, { recursive: true });
            await mkdir(workDir, { recursive: true });
            const projectDir = getProjectPath(workDir, claudeConfigDir);
            await mkdir(projectDir, { recursive: true });
            const transcriptPath = join(projectDir, 'sess_1.jsonl');

            const firstLine = `${JSON.stringify({
                type: 'assistant',
                uuid: 'asst_1',
                isSidechain: false,
                sessionId: 'sess_1',
                message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
            })}\n`;
            const fullSecondLine = `${JSON.stringify({
                parentUuid: 'asst_1',
                type: 'user',
                uuid: 'late1',
                isSidechain: false,
                sessionId: 'sess_1',
                message: { role: 'user', content: [{ type: 'text', text: 'PARTIAL' }] },
            })}\n`;
            const splitIndex = fullSecondLine.indexOf('PARTIAL') + 'PART'.length;
            await writeFile(transcriptPath, firstLine + fullSecondLine.slice(0, splitIndex), 'utf8');

            const { repairClaudeTranscriptAfterInterrupt } = await import('./repairClaudeTranscriptAfterInterrupt');
            const providerWrite = (async () => {
                await new Promise((resolve) => setTimeout(resolve, 75));
                await appendFile(transcriptPath, fullSecondLine.slice(splitIndex), 'utf8');
            })();
            try {
                await repairClaudeTranscriptAfterInterrupt({ sessionId: 'sess_1', transcriptPath, workDir, claudeConfigDir });
            } finally {
                await providerWrite;
            }

            expect(await readFile(transcriptPath, 'utf8')).toBe(firstLine + fullSecondLine);
        } finally {
            if (previousTimeout === undefined) {
                delete process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_TIMEOUT_MS;
            } else {
                process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_TIMEOUT_MS = previousTimeout;
            }
            if (previousPoll === undefined) {
                delete process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_POLL_INTERVAL_MS;
            } else {
                process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_POLL_INTERVAL_MS = previousPoll;
            }
        }
    });

    it('does not write outside the Claude project directory when sessionId contains path traversal', async () => {
        const baseDir = await mkdtemp(join(tmpdir(), 'happier-claude-repair-path-traversal-'));
        const claudeConfigDir = join(baseDir, 'claude-config');
        const workDir = join(baseDir, 'work');
        await mkdir(claudeConfigDir, { recursive: true });
        await mkdir(workDir, { recursive: true });

        const projectPath = join(claudeConfigDir, 'projects');
        await mkdir(projectPath, { recursive: true });

        // This sessionId would escape the project directory when joined into `${sessionId}.jsonl`.
        const sessionId = '../../evil';
        const evilPath = join(claudeConfigDir, 'evil.jsonl');

        await writeFile(
            evilPath,
            JSON.stringify({
                type: 'assistant',
                uuid: 'asst_1',
                isSidechain: false,
                sessionId: 'sess_1',
                message: {
                    role: 'assistant',
                    content: [
                        {
                            type: 'tool_use',
                            id: 'toolu_1',
                            name: 'Bash',
                            input: { command: 'sleep 1000' },
                        },
                    ],
                },
            }) + '\n',
            'utf8',
        );

        const { repairClaudeTranscriptAfterInterrupt } = await import('./repairClaudeTranscriptAfterInterrupt');

        await repairClaudeTranscriptAfterInterrupt({
            sessionId,
            transcriptPath: null,
            workDir,
            claudeConfigDir,
        });

        const updated = await readFile(evilPath, 'utf8');
        expect(updated).not.toContain('\"type\":\"tool_result\"');
        expect(updated).not.toContain('Interrupted');
    });

    it('does not write to an explicit transcriptPath outside the Claude project directory', async () => {
        const baseDir = await mkdtemp(join(tmpdir(), 'happier-claude-repair-explicit-outside-'));
        const claudeConfigDir = join(baseDir, 'claude-config');
        const workDir = join(baseDir, 'work');
        await mkdir(claudeConfigDir, { recursive: true });
        await mkdir(workDir, { recursive: true });

        const projectDir = getProjectPath(workDir, claudeConfigDir);
        await mkdir(projectDir, { recursive: true });

        const outsideTranscriptPath = join(baseDir, 'outside.jsonl');
        await writeFile(
            outsideTranscriptPath,
            JSON.stringify({
                type: 'assistant',
                uuid: 'asst_1',
                isSidechain: false,
                sessionId: 'sess_1',
                message: {
                    role: 'assistant',
                    content: [
                        {
                            type: 'tool_use',
                            id: 'toolu_1',
                            name: 'Bash',
                            input: { command: 'sleep 1000' },
                        },
                    ],
                },
            }) + '\n',
            'utf8',
        );

        vi.resetModules();
        const { repairClaudeTranscriptAfterInterrupt } = await import('./repairClaudeTranscriptAfterInterrupt');
        await repairClaudeTranscriptAfterInterrupt({
            sessionId: 'sess_1',
            transcriptPath: outsideTranscriptPath,
            workDir,
            claudeConfigDir,
        });

        const updated = await readFile(outsideTranscriptPath, 'utf8');
        expect(updated).not.toContain('\"type\":\"tool_result\"');
        expect(updated).not.toContain('Interrupted');
    });

    it('skips repair when the transcript is still actively being written (requires a settled file)', async () => {
        const previousTimeout = process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_TIMEOUT_MS;
        const previousPoll = process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_POLL_INTERVAL_MS;
        process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_TIMEOUT_MS = '50';
        process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_POLL_INTERVAL_MS = '10';
        try {
            const baseDir = await mkdtemp(join(tmpdir(), 'happier-claude-repair-settle-skip-'));
            const claudeConfigDir = join(baseDir, 'claude-config');
            const workDir = join(baseDir, 'work');
            await mkdir(claudeConfigDir, { recursive: true });
            await mkdir(workDir, { recursive: true });

            const projectDir = getProjectPath(workDir, claudeConfigDir);
            await mkdir(projectDir, { recursive: true });
            const transcriptPath = join(projectDir, 'sess_1.jsonl');

            await writeFile(
                transcriptPath,
                `${JSON.stringify({
                    type: 'assistant',
                    uuid: 'asst_1',
                    isSidechain: false,
                    sessionId: 'sess_1',
                    message: {
                        role: 'assistant',
                        content: [
                            {
                                type: 'tool_use',
                                id: 'toolu_1',
                                name: 'Bash',
                                input: { command: 'sleep 1000' },
                            },
                        ],
                    },
                })}\n`,
                'utf8',
            );

            vi.resetModules();
            const { repairClaudeTranscriptAfterInterrupt } = await import('./repairClaudeTranscriptAfterInterrupt');
            let tick = 0;
            const interval = setInterval(() => {
                tick += 1;
                appendFileSync(transcriptPath, `${JSON.stringify({
                    type: 'system',
                    uuid: `tick_${tick}`,
                    isSidechain: false,
                    sessionId: 'sess_1',
                    message: { role: 'system', content: [{ type: 'text', text: 'busy' }] },
                })}\n`, 'utf8');
            }, 5);
            try {
                await repairClaudeTranscriptAfterInterrupt({ sessionId: 'sess_1', transcriptPath, workDir, claudeConfigDir });
            } finally {
                clearInterval(interval);
            }

            const updated = await readFile(transcriptPath, 'utf8');
            expect(updated).toContain('"uuid":"tick_1"');
            expect(updated).not.toContain('"type":"tool_result"');
        } finally {
            if (previousTimeout === undefined) {
                delete process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_TIMEOUT_MS;
            } else {
                process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_TIMEOUT_MS = previousTimeout;
            }
            if (previousPoll === undefined) {
                delete process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_POLL_INTERVAL_MS;
            } else {
                process.env.HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_POLL_INTERVAL_MS = previousPoll;
            }
        }
    });
});
