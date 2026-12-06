import { spawn } from 'child_process';
import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import { runScmCommand } from './runtime';

vi.mock('child_process', async (importOriginal) => ({
    ...await importOriginal<typeof import('child_process')>(),
    spawn: vi.fn(),
}));

describe('runScmCommand Git reads', () => {
    it('disables optional index locks for status', async () => {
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
        await runScmCommand({ bin: 'git', cwd, args: ['status'] });

        expect(spawn).toHaveBeenLastCalledWith('git', ['--no-optional-locks', 'status'], expect.objectContaining({ cwd }));
    });
});
