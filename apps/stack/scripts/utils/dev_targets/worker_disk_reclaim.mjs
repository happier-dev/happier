import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { reclaimSourceBundles } from '../../build/build_source_runtime.mjs';
import { resolveStacksStorageRoot } from '../stack/repo_stack_identity.mjs';
import { resolveRemoteStackStorageDir } from './stack_paths.mjs';
import { observeWorkerFilesystem, WORKER_DISK_RECLAIM_TARGET_BYTES } from './worker_disk_budget.mjs';

// Removes builds of Stacks that nothing uses any more, the oldest first, until this worker has room again.
// `scripts/landed/check.mjs` starts it on every worker once an hour.
const targets = join(homedir(), '.happier/dev-targets');
const free = () => observeWorkerFilesystem(homedir()).availableBytes;
const satisfied = () => free() >= WORKER_DISK_RECLAIM_TARGET_BYTES;
const before = free();
let roots = 0;
for (const stacksRoot of [...(existsSync(targets) ? readdirSync(targets) : []).map(name => resolveRemoteStackStorageDir(join(targets, name))), resolveStacksStorageRoot({})]) {
  if (!existsSync(stacksRoot) || satisfied()) continue;
  const { sharedRoots = [], revisions } = await reclaimSourceBundles({ stacksRoot, dryRun: false, satisfied });
  roots += sharedRoots.length + (revisions?.bases.length ?? 0) + (revisions?.guestPayloads?.length ?? 0) + (revisions?.installs?.roots.length ?? 0);
}
console.log(`removed ${roots} unused builds, ${((free() - before) / 1e9).toFixed(1)} GB; ${Math.round(free() / 1e9)} GB free`);
