import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reclaimToolCachesMain } from '../../../../../scripts/workspaces/reclaimToolCaches.mjs';
import { runWorkerDiskBudgetCommand } from './worker_disk_budget.mjs';

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await runWorkerDiskBudgetCommand(['--maintenance']);
  try {
    console.log(JSON.stringify(await reclaimToolCachesMain(['--apply'])));
  } catch (error) {
    console.error(`[tool-cache-retention] ${error.message}`);
    process.exitCode ||= 1;
  }
}
