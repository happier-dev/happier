import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '../../packages/protocol/src/plans/happierCloudPlansCatalog.js';
import { findPlanReductions } from '../../packages/protocol/src/plans/planLowerings.js';

const base = process.argv[2];
if (!base || !/^[0-9a-f]{40}$/i.test(base)) throw new Error('Expected the source gate baseline commit SHA');
const catalogPath = fileURLToPath(new URL('../../packages/protocol/src/plans/happierCloudPlansCatalog.ts', import.meta.url));
const previousSource = execFileSync('git', ['show', `${base}:${relative(process.cwd(), catalogPath)}`], { encoding: 'utf8' });
if (previousSource !== await readFile(catalogPath, 'utf8')) {
    const previousPath = join(dirname(catalogPath), `.catalog-baseline-${randomUUID()}.test-d.ts`);
    await writeFile(previousPath, previousSource, { flag: 'wx' });
    try {
        const previous: typeof import('../../packages/protocol/src/plans/happierCloudPlansCatalog.js') =
            await import(pathToFileURL(previousPath).href);
        const reductions = findPlanReductions(previous.HAPPIER_CLOUD_PLANS_CONFIG_V1, HAPPIER_CLOUD_PLANS_CONFIG_V1);
        for (const { path, from, to } of reductions) {
            console.error(`${path}: ${from === null ? 'unlimited' : from} → ${to}. Schedule the reduction in the Home Plans editor.`);
        }
        if (reductions.length) process.exitCode = 1;
    } finally {
        await unlink(previousPath);
    }
}
