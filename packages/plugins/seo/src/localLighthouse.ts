import childProcess from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/plugin-sdk/fs';
import { PluginError } from '@happier-dev/plugin-sdk';

export const LOCAL_LAB_PASSES = 3;
export type LabStrategy = 'desktop' | 'mobile';

export type LocalLabMissing = 'lighthouse_missing' | 'chrome_missing';

async function runPass(url: URL, strategy: LabStrategy, directory: string, pass: number, signal: AbortSignal) {
    const report = join(directory, `report-${pass}.json`);
    const binary = process.env.HAPPIER_SEO_LIGHTHOUSE_BINARY?.trim() || (process.platform === 'win32' ? 'lighthouse.exe' : 'lighthouse');
    // Lighthouse discovers Chrome with its own launcher, including the host's CHROME_PATH override.
    const child = childProcess.spawn(binary, [
        url.href, '--output=json', '--output-path=' + report, '--only-categories=performance',
        '--chrome-flags=--headless', '--quiet', '--no-enable-error-reporting',
        ...(strategy === 'desktop' ? ['--preset=desktop'] : []),
    ], { cwd: directory, signal, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });

    let launchError: NodeJS.ErrnoException | undefined;
    let missingChrome = false;
    let diagnosticTail = '';
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        const diagnostic = diagnosticTail + chunk;
        // Chrome launch failures are reported by Lighthouse on stderr. Never expose raw page or process output.
        missingChrome ||= /ERR_LAUNCHER_(?:NOT_INSTALLED|PATH_NOT_SET)|No Chrome installations found|CHROME_PATH environment variable must be set/u.test(diagnostic);
        diagnosticTail = diagnostic.slice(-128);
    });
    const exitCode = await new Promise<number | null>(resolve => {
        child.on('error', (error: NodeJS.ErrnoException) => { launchError = error; });
        child.once('close', resolve);
    });
    signal.throwIfAborted();
    if (missingChrome) return { missing: 'chrome_missing' } as const;
    if (launchError?.code === 'ENOENT' || launchError?.code === 'EACCES') return { missing: 'lighthouse_missing' } as const;
    if (exitCode !== 0 || launchError) throw new PluginError({ code: 'seo_local_lab_failed' });
    try {
        return { report: JSON.parse(await readFile(report, { encoding: 'utf8', signal })) as unknown };
    } catch {
        signal.throwIfAborted();
        throw new PluginError({ code: 'invalid_provider_response' });
    }
}

export async function collectLocalLighthouse(url: URL, strategy: LabStrategy, signal: AbortSignal):
    Promise<{ reports: unknown[] } | { missing: LocalLabMissing }> {
    const directory = await createHappierTempDir({ purpose: 'happier-seo-lighthouse' });
    try {
        const reports: unknown[] = [];
        for (let pass = 0; pass < LOCAL_LAB_PASSES; pass++) {
            signal.throwIfAborted();
            const result = await runPass(url, strategy, directory, pass, signal);
            if (result.missing) return { missing: result.missing };
            reports.push(result.report);
        }
        return { reports };
    } finally {
        // A temporary-file cleanup failure must not replace the measurement or its typed error.
        await removeHappierTempDirAsync(directory).catch(() => undefined);
    }
}
