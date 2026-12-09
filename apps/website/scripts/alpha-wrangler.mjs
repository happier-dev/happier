import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const config = fileURLToPath(new URL('../wrangler.toml', import.meta.url));

export function alphaOrigin(environment) {
    if (environment === 'next') return 'https://next.happier.dev';
    if (environment === 'production') return 'https://happier.dev';
    throw new Error('Specify --env next or --env production');
}

export function executeAlphaD1(environment, source) {
    alphaOrigin(environment);
    const args = ['d1', 'execute', 'ALPHA_DB', '--config', config, '--remote', '--json'];
    if (environment === 'next') args.push('--env', 'next');
    // On Windows an npm .cmd shim requires a shell. Run Wrangler's JavaScript
    // entry with Node when the operator supplies it, preserving literal args.
    const cli = process.env.WRANGLER_CLI;
    const command = cli ? process.execPath : 'wrangler';
    const commandArgs = cli ? [cli, ...args, ...source] : [...args, ...source];
    let output;
    try {
        output = execFileSync(command, commandArgs, {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
    } catch (error) {
        // Wrangler diagnostics may include data from an import SQL file.
        throw new Error(`Wrangler D1 execute failed (${error.code ?? error.status ?? 'unknown'})`);
    }
    const results = JSON.parse(output);
    if (!Array.isArray(results) || results.length === 0 || !results.every(result => result.success === true)) {
        throw new Error('Wrangler D1 reported an unsuccessful query');
    }
    return results.flatMap(result => result.results ?? []);
}
