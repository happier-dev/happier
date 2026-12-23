import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));

export function readConnectCensusConfig(extraOptions) {
    const { values } = parseArgs({ options: {
        'app-url': { type: 'string' },
        'home-url': { type: 'string' },
        'app-sha': { type: 'string' },
        'home-sha': { type: 'string' },
        'check-config': { type: 'boolean' },
        ...extraOptions,
    } });
    const origin = key => {
        const url = new URL(values[key] ?? '');
        const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
        if (url.href !== `${url.origin}/` || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) {
            throw new Error(`Expected an HTTPS or HTTP loopback origin for --${key}`);
        }
        return url.origin;
    };
    const revision = key => {
        const sha = values[key];
        if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error(`Expected the observed full revision for --${key}`);
        return sha;
    };
    return { values, origin, revision, checkOnly:values['check-config'] === true };
}

export const requireTestModule = createRequire(join(repoRoot, 'packages/tests/package.json'));
export const loadTestSource = path => import(pathToFileURL(join(repoRoot, path)).href);
