import { existsSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { readJsonIfExists, writeJsonAtomic } from '../../utils/fs/json.mjs';
import { failureLine } from '../../utils/proc/childErrorLine.mjs';

import { resolveStackSourceRuntimeDir } from './runtime_paths.mjs';

const COMPONENTS = ['server', 'daemon', 'ui'];

function rollbackPath(stackBaseDir) {
  return join(resolveStackSourceRuntimeDir(stackBaseDir), 'rollback.json');
}

function selectionPath(stackBaseDir, component) {
  return join(resolveStackSourceRuntimeDir(stackBaseDir), `selected-${component}.json`);
}

export function sourceRecordReferencePaths(selection) {
  return [selection?.entrypoint, selection?.uiDir, selection?.exportDir, selection?.runtimeDir,
    selection?.stackControl?.root, selection?.guestPayload?.root]
    .filter(path => typeof path === 'string');
}

/**
 * Runs inside native dispatch before any checkout code can be imported. It is
 * shipped as source text, so it uses only its arguments; callers pass
 * `sourceRoot` from `resolveStackSourceRuntimeDir`.
 */
export function readPlacedStackControl({ sourceRoot, component, rollback }, { readFileSync, existsSync, join }) {
  function read(name) {
    try { return JSON.parse(readFileSync(join(sourceRoot, name), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  const components = component === 'daemon' ? ['daemon', 'server'] : ['server', 'daemon'];
  if (rollback) {
    const incumbent = read('rollback.json')?.selections;
    for (const role of components) if (incumbent?.[role]?.stackControl) return incumbent[role].stackControl;
    // The first committed-control replacement can roll back a preexisting
    // runtime. Its admitted tooling drives that legacy selection too.
  }
  for (const role of components) {
    const selected = read(`selected-${role}.json`)?.stackControl;
    // A terminal stop releases the shared bundle through existing retention.
    // The following start can still encounter its old selection record.
    if (selected && existsSync(selected.root)) return selected;
  }
  return null;
}

function readSourceReferenceRecord(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw Object.assign(new Error('Source retention record unavailable'), { code: 'ERETENTIONRECORD' });
  }
}

export function readSourceSelectionPaths(stackBaseDir) {
  return COMPONENTS.flatMap(component => sourceRecordReferencePaths(readSourceReferenceRecord(selectionPath(stackBaseDir, component))));
}

function unavailable(reason) {
  return Object.assign(new Error(`[reload] the incumbent revision cannot be restarted: ${reason}`),
    { code: 'ESOURCEROLLBACKUNAVAILABLE', reason });
}

/** Called right before a reload activates its replacement selection: the
 * selection it replaces is the incumbent's revision, retained until settled.
 * A shared-database stack's replacement may re-establish its profile on its
 * own server's Home identity, so the incumbent's Home binding is kept too. */
export async function recordSourceSelectionRollback({ stackBaseDir, env = null }) {
  const selections = {};
  for (const component of COMPONENTS) selections[component] = await readJsonIfExists(selectionPath(stackBaseDir, component));
  const homeBindings = env ? await readIncumbentHomeBindings({ stackBaseDir, env }) : [];
  await writeJsonAtomic(rollbackPath(stackBaseDir), { selections, ...(homeBindings.length ? { homeBindings } : {}) });
}

async function readIncumbentHomeBindings({ stackBaseDir, env }) {
  const [{ readStackServerProfileHomeBinding }, { getCliHomeDirFromEnvOrDefault }, { resolveStackActiveServerId },
    { listStackCliIdentities, resolveCliHomeDirForIdentity }] = await Promise.all([
    import('../../utils/stack/server_profile_reconciliation.mjs'),
    import('../../utils/stack/dirs.mjs'),
    import('../../utils/auth/stable_scope_id.mjs'),
    import('../../utils/stack/cli_identities.mjs'),
  ]);
  const cliHomeDir = getCliHomeDirFromEnvOrDefault({ stackBaseDir, env });
  // Every CLI identity of this stack reconciles its own profile against the same server.
  return (await listStackCliIdentities({ cliHomeDir })).map(identity => readStackServerProfileHomeBinding({ env,
    homeDir: resolveCliHomeDirForIdentity({ cliHomeDir, identity }),
    serverId: resolveStackActiveServerId({ env, cliIdentity: identity }) })).filter(Boolean);
}

/** The incumbent ran no such component on this host when its selection was recorded as null.
 * Its restart does not start that component; without a rollback record nothing is known absent. */
export async function isSourceSelectionRollbackComponentAbsent({ stackBaseDir, component }) {
  const selections = (await readJsonIfExists(rollbackPath(stackBaseDir)))?.selections;
  return Boolean(selections) && Object.hasOwn(selections, component) && selections[component] === null;
}

export async function readSourceSelectionRollbackFailure({ stackBaseDir }) {
  return (await readJsonIfExists(rollbackPath(stackBaseDir)))?.failure ?? null;
}

/** Paths a pending rollback still needs; the retention and tree-release owners keep them. */
export function readSourceSelectionRollbackPaths(stackBaseDir) {
  const record = readSourceReferenceRecord(rollbackPath(stackBaseDir));
  return Object.values(record?.selections ?? {}).flatMap(sourceRecordReferencePaths);
}

/** Restore the selections changed by activation after its replacement failed readiness.
 * Validate all entries that would change before writing any of them. With the error of
 * the replacement, the record also says which revision failed and why. */
export async function restoreSourceSelectionRollback({ stackBaseDir, error = null }) {
  const record = await readJsonIfExists(rollbackPath(stackBaseDir));
  if (!record?.selections) throw unavailable('no recorded incumbent selection');
  const changes = [];
  let failed = null;
  for (const component of COMPONENTS) {
    const path = selectionPath(stackBaseDir, component);
    const selection = record.selections[component] ?? null;
    const current = await readJsonIfExists(path);
    // A controller can have stale local selections for a component placed on a dev target.
    if (JSON.stringify(current) === JSON.stringify(selection)) continue;
    failed ??= current?.sourceCapture?.revision;
    if (selection) {
      // Web selections store an entrypoint relative to the export directory.
      const entrypoint = component === 'ui'
        ? selection.uiDir && join(selection.uiDir, selection.entrypoint ?? 'index.html')
        : selection.entrypoint;
      if (!entrypoint || !existsSync(entrypoint)) {
        throw unavailable(`the incumbent ${component} revision was released`);
      }
    }
    changes.push({ component, path, selection });
  }
  if (error) await writeJsonAtomic(rollbackPath(stackBaseDir), { ...record, failure: { revision: failed ?? null,
    code: error.code ?? null, message: failureLine(error) } });
  const restored = [];
  for (const { component, path, selection } of changes) {
    if (selection) await writeJsonAtomic(path, selection);
    else await rm(path, { force: true });
    restored.push(component);
  }
  if (record.homeBindings?.length) {
    const { restoreStackServerProfileHomeBinding } = await import('../../utils/stack/server_profile_reconciliation.mjs');
    for (const binding of record.homeBindings) {
      if (await restoreStackServerProfileHomeBinding(binding)) restored.push(`home:${binding.serverId}`);
    }
  }
  return restored;
}

/** The replacement is ready (or the restart settled otherwise): release the pin. */
export async function settleSourceSelectionRollback({ stackBaseDir, repoDir, reclaim = true }) {
  await rm(rollbackPath(stackBaseDir), { force: true });
  if (!reclaim) return;
  // Releasing the incumbent is the natural boundary for publication's same
  // retention owner, including reloads that reuse an already built product.
  try {
    const { reclaimSourceBundles } = await import('../../build/build_source_runtime.mjs');
    await reclaimSourceBundles({ stacksRoot: dirname(stackBaseDir), repoDir, dryRun: false });
  } catch (error) {
    console.error(`[source-bundle] rollback settled; reclamation failed (${error.code ?? error.message})`);
  }
}
