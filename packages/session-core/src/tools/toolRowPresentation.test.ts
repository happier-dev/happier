import { describe, expect, it } from 'vitest';
import type { ToolCall } from '../messages/index.js';
import { firstToolFailureLine, resolveToolRowPresentation } from './toolRowPresentation.js';

describe('tool row presentation', () => {
    it('uses a Script’s declared purpose and falls back to its canonical title', () => {
        const tool: ToolCall = { name: 'Script', input: { code: 'return 1;', title: '  Collect results  ' },
            description: null, state: 'running', result: null, createdAt: 1, startedAt: 1, completedAt: null };
        expect(resolveToolRowPresentation(tool).title).toBe('Collect results');
        expect(resolveToolRowPresentation({ ...tool, input: { code: 'return 1;', title: ' ' } }).title).toBe('Script');
    });

    it('shows the invoked Claude skill in the title before a result arrives', () => {
        const tool: ToolCall = { name: 'Skill', input: { skill: ' claude-conversations ', args: 'search recent sessions' },
            description: null, state: 'running', result: null, createdAt: 1, startedAt: 1, completedAt: null };
        expect(resolveToolRowPresentation(tool).title).toBe('Skill: claude-conversations');
        expect(resolveToolRowPresentation({ ...tool, input: { skill: ' ' } }).title).toBe('Skill');
    });

    it.each(['cancelled', 'interrupted'])('presents a native %s tool as stopped rather than failed', status => {
        const tool: ToolCall = { name: 'Bash', input: { command: 'sleep 30' }, description: null,
            state: 'error', result: { status, failureReason: 'cancelled by tool cancellation' },
            createdAt: 1, startedAt: 1, completedAt: 2 };
        expect(resolveToolRowPresentation(tool).statusKind).toBe('stopped');
        expect(resolveToolRowPresentation({ ...tool, result: { status: 'failed' } }).statusKind).toBe('error');
    });

    it('names a denied shell call by its command and keeps denial ahead of completed transport state', () => {
        const tool: ToolCall = { name: 'Bash', input: { command: 'pwd' }, description: 'execute',
            state: 'completed', result: null, createdAt: 1, startedAt: 1, completedAt: 2,
            permission: { id: 'permission', status: 'denied' } };
        expect(resolveToolRowPresentation(tool)).toMatchObject({ title: 'Run pwd', statusKind: 'permission_blocked' });
    });

    it('preserves the retained command denial without private AgentState or an Action approval', () => {
        // R54 Verdant server:cmvnkwbz9008gmcwqpaef961f, bounded live row projection.
        // The app adds permission.status=denied from AgentState; public recipients never receive it.
        const tool: ToolCall = { name: 'Bash', input: { command: '/bin/bash -lc pwd', cwd: '/repo' },
            description: null, state: 'completed', createdAt: 1, startedAt: 1, completedAt: 2,
            result: { type: 'commandExecution', id: 'exec-retained', command: '/bin/bash -lc pwd',
                source: 'agent', status: 'declined', aggregatedOutput: '', exitCode: null, durationMs: null,
                _happier: { v: 2, protocol: 'acp', provider: 'codex', rawToolName: 'Bash', canonicalToolName: 'Bash' } } };
        expect(resolveToolRowPresentation(tool)).toEqual({ title: 'Run pwd', statusKind: 'permission_blocked' });
        expect(resolveToolRowPresentation({ ...tool, permission: { id: 'exec-retained', status: 'denied' } }))
            .toEqual(resolveToolRowPresentation(tool));
        expect(resolveToolRowPresentation({ ...tool, result: { type: 'other', status: 'declined' } }).statusKind).toBe('completed');
        expect(resolveToolRowPresentation({ ...tool, result: { type: 'commandExecution', status: 'completed', stdout: 'Permission denied' } }).statusKind).toBe('completed');
        expect(resolveToolRowPresentation({ ...tool, result: { type: 'commandExecution', status: 'declined', isError: true } }).statusKind).toBe('error');
    });
});

describe('first line of a tool failure', () => {
    it.each([
        ['Invalid arguments for tool "read":\n- filePath: Required\n- limit: Expected number', 'Invalid arguments for tool "read": filePath: Required'],
        ['Invalid arguments for tool "read":\r\n\r\n  filePath: Required', 'Invalid arguments for tool "read": filePath: Required'],
        ['Invalid arguments for tool "read":', 'Invalid arguments for tool "read"'],
        ['  File not found: a.txt\nat read', 'File not found: a.txt'],
        ['', ''],
    ])('says what follows an announcing colon, or drops the colon: %j', (text, line) => {
        expect(firstToolFailureLine(text)).toBe(line);
    });
});
