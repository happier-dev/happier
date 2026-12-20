import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reclaimToolCachesMain } from '../../../../../scripts/workspaces/reclaimToolCaches.mjs';
import { reclaimLaneEvidence } from './lane_evidence_retention.mjs';
import { trimTsxTransformCache } from './registered_scratch.mjs';
import { runWorkerDiskBudgetCommand } from './worker_disk_budget.mjs';
import { summarizeMaintenanceResult, writeWorkerMaintenanceRecord } from './worker_maintenance_record.mjs';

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
    return { removedBytes, unavailable: processObservation.unavailable ?? '' };
  } catch (error) {
    console.error(`[lane-evidence-retention] ${error.message}`);
    process.exitCode ||= 1;
    return { error: error.message };
  }
}

// One record per run, read beside disk health by `dev-targets status`.
async function runMaintenance() {
  const sections = { disk: await runWorkerDiskBudgetCommand(['--maintenance']) };
  try {
    sections.tsxTransforms = trimTsxTransformCache(tmpdir());
  } catch (error) {
    console.error(`[tsx-transform-cache] ${error.message}`);
    sections.tsxTransforms = { error: error.message };
  }
  try {
    const { apply, ...toolCaches } = await reclaimToolCachesMain(['--apply']);
    console.log(JSON.stringify({ apply, ...toolCaches }));
    Object.assign(sections, toolCaches);
  } catch (error) {
    console.error(`[tool-cache-retention] ${error.message}`);
    process.exitCode ||= 1;
    sections.toolCaches = { error: error.message };
  }
  sections.laneEvidence = await runEvidenceRetention({ inventory: false, apply: true });
  const reclaimed = {};
  const failures = [];
  for (const [name, value] of Object.entries(sections)) {
    if (value === undefined) continue;
    const { reclaimedBytes, incomplete } = summarizeMaintenanceResult(value);
    reclaimed[name] = reclaimedBytes;
    failures.push(...incomplete.map(reason => `${name}: ${reason}`));
  }
  if (failures.length) process.exitCode ||= 1;
  // Only what the owners already measured: no extra walk of the home or temp trees
  // (a whole-home du on nl1 ran over 37 minutes under IO pressure, 2026-12-13).
  writeWorkerMaintenanceRecord({ finishedAt: new Date().toISOString(), failures, reclaimedBytes: reclaimed,
    filesystems: sections.disk?.filesystems ?? [] });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  if (args[0] === '--evidence-only' && (args.length === 1 || (args.length === 2 && args[1] === '--apply'))) {
    await runEvidenceRetention({ inventory: true, apply: args[1] === '--apply' });
  } else if (args.length === 0) {
    await runMaintenance();
  } else {
    console.error('usage: run_worker_maintenance.mjs [--evidence-only [--apply]]');
    process.exitCode = 2;
  }
}
