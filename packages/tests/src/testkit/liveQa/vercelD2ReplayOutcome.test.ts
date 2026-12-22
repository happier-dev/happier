import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

function run(replay: 'passed' | 'failed', failures: string[]) {
    const outcomeModule = new URL('./vercelD2ReplayOutcome.ts', import.meta.url).href;
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
        import { reportVercelD2ReplayOutcome } from ${JSON.stringify(outcomeModule)};
        process.exitCode = reportVercelD2ReplayOutcome(${JSON.stringify(replay)}, ${JSON.stringify(failures)});
    `], { encoding: 'utf8' });
    expect(child.error).toBeUndefined();
    return { exit: child.status, output: JSON.parse(child.stdout) };
}

describe('Vercel D2 replay outcome', () => {
    it('keeps a verified replay successful and reports both failed fixture operations', () => {
        const failures = ['detach the disposable Environment target', 'erase or verify the disposable Account'];
        expect(run('passed', failures)).toEqual({
            exit: 0,
            output: { stage: 'replay result', replay: 'passed', cleanup: { status: 'failed', failures } },
        });
    });

    it('keeps a failed replay unsuccessful even when cleanup succeeds', () => {
        expect(run('failed', [])).toEqual({
            exit: 1,
            output: { stage: 'replay result', replay: 'failed', cleanup: { status: 'passed', failures: [] } },
        });
    });
});
