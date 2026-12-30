import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/plugin-sdk/fs';
import { isPluginError, PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';

export const LOCAL_LAB_PASSES = 3;
export const lighthouseDependency = { kind: 'managedDependency', id: 'lighthouse' } as const;
export type LabStrategy = 'desktop' | 'mobile';

export type LocalLabMissing = 'lighthouse_missing' | 'chrome_missing';

const lighthouseUnavailable = new Set([
    'plugin_managed_dependency_install_failed',
    'plugin_managed_dependency_install_unverified',
    'plugin_managed_dependency_executable_unavailable',
    'plugin_managed_dependency_platform_unsupported',
    'plugin_managed_dependency_architecture_unsupported',
    'plugin_managed_dependency_source_unsupported',
    'plugin_managed_dependency_unsupported',
]);

async function runPass(exec: ExecService, browser: string, url: URL, strategy: LabStrategy,
    directory: string, pass: number, signal: AbortSignal): Promise<unknown> {
    const report = join(directory, `report-${pass}.json`);
    const { termination } = await exec.run({
        executable: lighthouseDependency,
        args: [
            url.href, '--output=json', '--output-path=' + report, '--only-categories=performance',
            '--chrome-flags=--headless', '--quiet', '--no-enable-error-reporting',
            ...(strategy === 'desktop' ? ['--preset=desktop'] : []),
        ],
        cwd: directory,
        env: { CHROME_PATH: browser, TMPDIR: directory, TEMP: directory, TMP: directory },
    }, { signal });
    signal.throwIfAborted();
    if (termination.requestedBy.kind !== 'none' || termination.observed.kind !== 'exit'
        || termination.observed.exitCode !== 0) {
        throw new PluginError({ code: 'seo_local_lab_failed' });
    }
    try {
        return JSON.parse(await readFile(report, { encoding: 'utf8', signal })) as unknown;
    } catch {
        signal.throwIfAborted();
        throw new PluginError({ code: 'invalid_provider_response' });
    }
}

export async function collectLocalLighthouse(url: URL, strategy: LabStrategy, signal: AbortSignal,
    { exec, logger }: Pick<PluginServices, 'exec' | 'logger'>):
    Promise<{ reports: unknown[] } | { missing: LocalLabMissing }> {
    if (!exec.prepareManagedBrowser) return { missing: 'chrome_missing' };
    let browser: string;
    try {
        browser = await exec.prepareManagedBrowser({ signal });
    } catch (error) {
        if (isPluginError(error) && error.code === 'plugin_exec_managed_browser_unavailable') return { missing: 'chrome_missing' };
        throw error;
    }

    // Chrome creates a Unix socket under TMPDIR, so keep our part of that path short.
    const directory = await createHappierTempDir({ purpose: 'seo-lab' });
    try {
        const reports: unknown[] = [];
        for (let pass = 0; pass < LOCAL_LAB_PASSES; pass++) {
            signal.throwIfAborted();
            reports.push(await runPass(exec, browser, url, strategy, directory, pass, signal));
        }
        return { reports };
    } catch (error) {
        if (isPluginError(error) && lighthouseUnavailable.has(error.code)) return { missing: 'lighthouse_missing' };
        throw error;
    } finally {
        // Exec settles only after process cleanup. The launcher's profiles are inside this directory.
        await removeHappierTempDirAsync(directory).catch(() => {
            logger.warn('Could not remove the temporary Local Chrome run directory.');
        });
    }
}
