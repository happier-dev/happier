import { spawn } from 'child_process';
import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import { runScmCommand } from './runtime';

vi.mock('child_process', () => ({ spawn: vi.fn() }));

describe('runScmCommand Git reads', () => {
    it.each([
        { args: ['status', '--porcelain=v2'], globalArgs: ['--no-optional-locks'] },
        { args: ['diff', '--numstat', '-z'], globalArgs: ['--no-optional-locks', '-c', 'diff.autoRefreshIndex=false'] },
    ])('disables optional index writes for $args', async ({ args, globalArgs }) => {
        vi.mocked(spawn).mockImplementationOnce(() => {
            const child = Object.assign(new EventEmitter(), {
                stdout: new EventEmitter(),
                stderr: new EventEmitter(),
                stdin: null,
            });
            queueMicrotask(() => child.emit('close', 0));
            return child as unknown as ReturnType<typeof spawn>;
        });

        const cwd = process.cwd();
        await runScmCommand({ bin: 'git', cwd, args });

        expect(spawn).toHaveBeenLastCalledWith('git', [...globalArgs, ...args], expect.objectContaining({ cwd }));
    });
});
