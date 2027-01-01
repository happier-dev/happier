import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function runBetterOfficeCli(args: readonly string[], stdin?: Uint8Array) {
    const entry = process.env.PRICE_TEST_BETTEROFFICE;
    if (!entry) throw new Error('Set PRICE_TEST_BETTEROFFICE to the pinned BetterOffice CLI 0.2.0 entrypoint.');
    const child = exec(process.execPath, [entry, ...args], { encoding: 'buffer' });
    child.child.stdin?.end(stdin);
    let output: { stdout: Buffer; stderr: Buffer };
    let exitCode = 0;
    try {
        output = await child;
    } catch (error) {
        const failure = error as { code?: unknown; stdout: Buffer; stderr: Buffer };
        if (typeof failure.code !== 'number') throw error;
        exitCode = failure.code;
        output = failure;
    }
    return {
        stdout: output.stdout, stderr: output.stderr,
        stdoutTruncated: false, stderrTruncated: false,
        termination: { observed: { kind: 'exit', exitCode }, requestedBy: { kind: 'none' } },
    } as const;
}
