import { spawnSync } from 'node:child_process';
import { delimiter, join } from 'node:path';
import { expect, it } from 'vitest';

import { githubCliPathEnvironment } from './githubCliFallback';

it.skipIf(process.platform === 'win32')('keeps default system tools available when a child is given managed GitHub CLI', () => {
    const managedBin = join('/fixture', 'managed', 'bin');
    const env = githubCliPathEnvironment({}, join(managedBin, 'gh'));

    expect(spawnSync('sh', ['-c', 'printf available'], { env, encoding: 'utf8' }).stdout).toBe('available');
    expect(env.PATH.split(delimiter)).toContain(managedBin);
});
