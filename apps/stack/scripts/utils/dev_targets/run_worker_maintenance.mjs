import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reclaimToolCachesMain } from '../../../../../scripts/workspaces/reclaimToolCaches.mjs';
import { reclaimLaneEvidence } from './lane_evidence_retention.mjs';
import { runWorkerDiskBudgetCommand } from './worker_disk_budget.mjs';

async function runEvidenceRetention({ inventory, apply }) {
  try {
    const result = await reclaimLaneEvidence({
      repo: process.cwd(),
      apply,
      writeInventory: inventory ? value => console.log(JSON.stringify({ inventory: value })) : undefined,
      recordRemoval: inventory ? removed => console.log(JSON.stringify({ removed })) : undefined,
    });
    if (!result) {
      if (inventory) throw new Error('evidence retention requires the Linux controller checkout and its lane board');
      return;
    }
    const { removedBytes, removedPaths, processObservation } = result;
    console.log(JSON.stringify({ laneEvidence: { removedBytes, removedPaths, processObservation } }));
    if (processObservation.unavailable) process.exitCode ||= 1;
  } catch (error) {
    console.error(`[lane-evidence-retention] ${error.message}`);
    process.exitCode ||= 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  if (args[0] === '--evidence-only' && (args.length === 1 || (args.length === 2 && args[1] === '--apply'))) {
    await runEvidenceRetention({ inventory: true, apply: args[1] === '--apply' });
  } else if (args.length === 0) {
    await runWorkerDiskBudgetCommand(['--maintenance']);
    try {
      console.log(JSON.stringify(await reclaimToolCachesMain(['--apply'])));
    } catch (error) {
      console.error(`[tool-cache-retention] ${error.message}`);
      process.exitCode ||= 1;
    }
    await runEvidenceRetention({ inventory: false, apply: true });
  } else {
    console.error('usage: run_worker_maintenance.mjs [--evidence-only [--apply]]');
    process.exitCode = 2;
  }
}
