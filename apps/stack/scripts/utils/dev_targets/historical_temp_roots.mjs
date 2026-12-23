import { HOST_ADMISSION_ROOT } from '../proc/admission_socket.mjs';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { getHappierTempRootForUid, isHappierTempRootForUid, readHappierTempDirOwnerForDirectory, readHappierTempDirOwnerLiveness } from '../../../../../packages/cli-common/tempDirOwnership.mjs';
import { removeOwnedDirectorySync } from '../fs/fs.mjs';
import { linuxProcessPathnameTasks, visitLinuxProcessPathnameTask } from '../proc/process_pathnames.mjs';
import { readSourceRevisionUploadCommandPaths } from './source_revision_upload_paths.mjs';
import {
  focusedIdleDirectories, focusedIdlePoolDirectory, publishFocusedWorktree, retireHistoricalFocusedWorktree,
} from './focused_worktree_pool.mjs';

// Approved historical sweep: legitimate builds run <=3h and watchers <=2h.
// A full day is the explicit margin, not an admission or execution deadline.
const historicalAgeMs = 24 * 60 * 60 * 1000;
export { historicalAgeMs as HISTORICAL_TEMP_RETENTION_MS };
const knownRoot = /^(?:happier-|hstack-|docs-check-|yarn--)/;
// These service directories outlive individual jobs. An open Unix listener
// appears as socket:[inode] in /proc, not as a reference to its binding path.
const serviceRoot = /^(?:hstack-(?:coalesce|commit-syntax)-\d+|happier-heavyweight-admission-v3(?:-\d+)?|happier-ghops-brokers-\d+|happier-ssh-control)$/u;
const identity = info => `${info.dev}:${info.ino}`;

function inspectTree(path, countedInodes = new Set(), ownerUid = process.getuid(), device) {
  const info = lstatSync(path);
  if (device !== undefined && device !== info.dev) throw new Error('temporary root spans filesystems');
  let newestMtimeMs = info.mtimeMs;
  const key = identity(info);
  let bytes = countedInodes.has(key) ? 0 : info.blocks * 512;
  countedInodes.add(key);
  const identities = new Set([key]);
  let ownedRootActive = false;
  if (info.isDirectory()) {
    if (isHappierTempRootForUid(dirname(path), ownerUid)) {
      const owner = readHappierTempDirOwnerForDirectory(path, ownerUid);
      ownedRootActive = !owner || readHappierTempDirOwnerLiveness(owner) !== 'gone';
    }
    for (const name of readdirSync(path)) {
      const child = inspectTree(join(path, name), countedInodes, ownerUid, device);
      newestMtimeMs = Math.max(newestMtimeMs, child.newestMtimeMs);
      bytes += child.bytes;
      for (const key of child.identities) identities.add(key);
      ownedRootActive ||= child.ownedRootActive;
    }
  }
  // lstat avoids traversing symlinks outside the reclaimable root.
  return { info, newestMtimeMs, bytes, identities, ownedRootActive };
}

function processUids(status) {
  return /^Uid:[ \t]+(\d+)[ \t]+(\d+)[ \t]+(\d+)[ \t]+(\d+)[ \t]*$/m.exec(status)?.slice(1).map(Number);
}

function isSystemdUserManager(processRoot, status, comm) {
  return /^systemd\n?$/.test(comm)
    && readFileSync(join(processRoot, 'cmdline'), 'utf8').split('\0')[1] === '--user'
    && /^PPid:[ \t]+1[ \t]*$/m.test(status)
    && processUids(readFileSync(join(dirname(processRoot), '1', 'status'), 'utf8'))?.[0] === 0;
}

function isSystemProcessSupervisor(processRoot, status, ownerUid) {
  const isSsh = comm => /^(?:sshd|sshd-session)\n?$/.test(comm);
  try {
    const comm = readFileSync(join(processRoot, 'comm'), 'utf8');
    if (isSystemdUserManager(processRoot, status, comm)) return true;
    const isPam = /^\(sd-pam\)\n?$/.test(comm);
    if (!isSsh(comm) && !isPam) return false;
    const parentPid = /^PPid:[ \t]+([1-9]\d*)[ \t]*$/m.exec(status)?.[1];
    if (!parentPid) return false;
    const parent = join(dirname(processRoot), parentPid);
    const parentStatus = readFileSync(join(parent, 'status'), 'utf8');
    const parentUids = processUids(parentStatus);
    if (isPam) return parentUids?.includes(ownerUid) === true
      && isSystemdUserManager(parent, parentStatus, readFileSync(join(parent, 'comm'), 'utf8'));
    return parentUids?.[0] === 0 && isSsh(readFileSync(join(parent, 'comm'), 'utf8'));
  } catch { return false; }
}

function collectProcessReferences(procRoot, ownerUid, { bindingsOnly = false, pathnamesOnly = false, processIds } = {}) {
  const paths = new Set(), identities = new Set();
  // One census reads every same-UID process; most map the same runtime libraries many times. A path's
  // identity is observed once per census (descriptor links below still identify each opened inode).
  const observedPaths = new Set();
  for (const pid of processIds ?? readdirSync(procRoot).filter(name => /^\d+$/.test(name))) {
    const processRoot = join(procRoot, pid);
    let matchingOwnerUid = false;
    let status;
    try {
      status = readFileSync(join(processRoot, 'status'), 'utf8');
      // Procfs inode ownership changes with dumpability; status owns actual
      // process UIDs. Skip only known foreign users, not unknown visibility.
      const uids = processUids(status);
      matchingOwnerUid = uids?.includes(ownerUid) === true;
      if (uids && !matchingOwnerUid) continue;
      const addPath = path => {
        // Consumers need membership only. Keep the raw stat and descriptor
        // observations separate: a deleted file can share its former name.
        paths.add(path.replace(/ \(deleted\)$/, ''));
        // Sockets, pipes and anon inodes (`socket:[n]`) are kernel objects, never files in a temp root.
        if (bindingsOnly || pathnamesOnly || !path.startsWith('/') || observedPaths.has(path)) return;
        observedPaths.add(path);
        try { identities.add(identity(statSync(path))); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      };
      const addBinding = path => {
        addPath(path);
        // Keep a pathname fact as well as the observed inode: inventories are
        // replaced atomically while their serving process keeps its binding.
        let canonical;
        try { canonical = realpathSync(path); }
        catch (error) { if (error.code === 'ENOENT') return; throw error; }
        if (canonical !== path) addPath(canonical);
      };
      for (const taskRoot of linuxProcessPathnameTasks(processRoot, pid, status)) {
        try {
          // Detached children can retain scratch or served cache/asset graphs
          // without keeping descriptors open. Observe explicit non-secret paths,
          // never emit their environment or inventory contents.
          for (const binding of pathnamesOnly ? [] : readFileSync(join(taskRoot, 'environ'), 'utf8').split('\0')) {
            for (const name of ['TMPDIR', 'HAPPIER_REMOTE_EXEC_COMMAND_TEMP', 'HAPPIER_STACK_REPO_DIR', 'HAPPIER_UI_METRO_CACHE_ROOT', 'HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY', 'HAPPIER_QA_BROWSER_PROFILE', '__UNSAFE_EXPO_HOME_DIRECTORY']) {
              if (binding.startsWith(`${name}=/`)) addBinding(binding.slice(name.length + 1));
            }
            if (binding.startsWith('HAPPIER_TEST_TEMP_ROOTS=')) {
              for (const path of binding.slice('HAPPIER_TEST_TEMP_ROOTS='.length).split('\n')) {
                if (path.startsWith('/')) addBinding(path);
              }
            }
          }
          if (bindingsOnly) continue;
          for (const path of readSourceRevisionUploadCommandPaths(readFileSync(join(taskRoot, 'cmdline'), 'utf8').split('\0'))) addBinding(path);
          visitLinuxProcessPathnameTask(taskRoot, (target, link) => {
            addPath(target);
            if (link && !pathnamesOnly && target.startsWith('/')) identities.add(identity(statSync(link)));
          }, taskRoot !== processRoot);
        } catch (error) {
          if (error.code !== 'ESRCH' && existsSync(taskRoot)) throw error;
        }
      }
    } catch (error) {
      // Exiting tasks can retain /proc entries after losing their address
      // space/descriptors. ESRCH is an exited observation, not unreadable use.
      if (error.code === 'ESRCH' || !existsSync(processRoot)) continue;
      // SSH sessions, systemd user managers and their PAM helpers can be nondumpable. Their
      // children own command/temp references and are censused independently
      // (Systemic rulings 2026-12-07); every other unreadable task stays closed.
      if (matchingOwnerUid && ['EACCES', 'EPERM'].includes(error.code)
        && isSystemProcessSupervisor(processRoot, status, ownerUid)) continue;
      const unavailable = new Error(`live process ${pid} references unavailable (${error.code ?? error.message})`);
      unavailable.canRetryPrivilegedReferences = matchingOwnerUid && ['EACCES', 'EPERM'].includes(error.code);
      throw unavailable;
    }
  }
  return { paths: [...paths], identities };
}

// macOS has no procfs. lsof lists each same-UID process's cwd, open descriptors
// and mapped files (txt), the darwin form of procfs cwd/fd/maps. It names a vnode
// by whichever hard link was looked up last (observed on mac-host 2026-12-13), so
// a multi-link file also reports its inode identity; holders compare identities.
// A process ps lists but lsof does not describe leaves the census incomplete.
function collectDarwinProcessReferences(ownerUid, { allIdentities = false } = {}) {
  const run = (command, args) => {
    const result = spawnSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: Infinity });
    if (result.error || result.status !== 0) {
      throw new Error(`live process ${command} census unavailable (${result.error?.code ?? result.signal ?? result.status})`);
    }
    return result.stdout;
  };
  // Zombies hold nothing. A setuid-root /usr/bin/login (SIP-sealed) is the
  // session supervisor lsof cannot describe without root; its shells are
  // censused independently, as for the approved Linux ssh/PAM supervisors.
  const listed = run('ps', ['-U', String(ownerUid), '-o', 'pid=,uid=,stat=,comm=']).split('\n').flatMap(line => {
    const [, listedPid, effectiveUid, state, command] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? [];
    if (!listedPid) return line.trim() ? [line] : [];
    return state.startsWith('Z') || (effectiveUid === '0' && command === '/usr/bin/login') ? [] : [listedPid];
  });
  const paths = [], identities = new Set(), described = new Set();
  let file = {};
  const finish = () => {
    if (file.fd === 'NOFD') throw new Error(`live process ${file.pid} references unavailable (NOFD)`);
    if (file.name?.startsWith('/')) {
      paths.push(file.name);
      if ((allIdentities || Number(file.links) > 1) && file.device && file.inode) identities.add(`${BigInt(file.device)}:${file.inode}`);
    }
  };
  let pid;
  for (const line of run('lsof', ['-n', '-P', '-w', '+L', '-u', String(ownerUid), '-F', 'pfDikn']).split('\n')) {
    const [field, value] = [line[0], line.slice(1)];
    if (field === 'p') { finish(); file = {}; pid = value; described.add(pid); }
    else if (field === 'f') { finish(); file = { pid, fd: value }; }
    else if (field === 'D') file.device = value;
    else if (field === 'i') file.inode = value;
    else if (field === 'k') file.links = value;
    else if (field === 'n') file.name = value;
  }
  finish();
  for (const listedPid of listed) {
    if (described.has(listedPid)) continue;
    try { process.kill(Number(listedPid), 0); }
    catch (error) { if (error.code === 'ESRCH') continue; }
    throw new Error(`live process ${listedPid} references unavailable (not described by lsof)`);
  }
  return { paths, identities };
}

// The collector entry exits with this code when same-UID procfs denial can be
// completed by one read-only privileged observation.
const PRIVILEGED_RETRY_EXIT = 3;

function readReferenceObservation(stdout) {
  // Only paths, inode identities and explicitly selected non-secret temp
  // bindings leave the collector. Never log its output or environment bytes.
  let references;
  try { references = JSON.parse(stdout); }
  catch { throw new Error('process reference observation returned an invalid result'); }
  if (!references || Object.keys(references).sort().join(',') !== 'identities,paths'
    || !Array.isArray(references.paths) || !references.paths.every(path => typeof path === 'string')
    || !Array.isArray(references.identities) || !references.identities.every(key => typeof key === 'string' && /^\d+:\d+$/.test(key))) {
    throw new Error('process reference observation returned an invalid result');
  }
  return { paths: references.paths, identities: new Set(references.identities) };
}

function runReferenceCollector(command, args, input) {
  return new Promise(resolve => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout = [], stderr = [];
    child.stdout.on('data', chunk => stdout.push(chunk));
    child.stderr.on('data', chunk => stderr.push(chunk));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.once('error', error => resolve({ status: null, stdout: '', stderr: error.code ?? error.message }));
    child.once('close', (status, signal) => resolve({ status, signal,
      stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') }));
  });
}

/**
 * The host census reads every same-UID process and may need one privileged
 * observation. It runs in a child so the caller's event loop (for example the
 * Stack launcher serving its Home proxy) keeps answering while it runs.
 */
/** One procfs census in this process, as the collector entry reports it. */
function collectHere(ownerUid, { bindingsOnly, pathnamesOnly, processIds }) {
  try {
    const references = collectProcessReferences('/proc', ownerUid, { bindingsOnly, pathnamesOnly, processIds });
    return { status: 0, references };
  } catch (error) {
    return { status: error.canRetryPrivilegedReferences ? PRIVILEGED_RETRY_EXIT : 1, stderr: error.message };
  }
}

// A collector entry already runs in its own process and collects there.
async function processReferences(procRoot, ownerUid, { bindingsOnly = false, pathnamesOnly = false, bindingFree = false, processIds } = {}, { inThisProcess = false } = {}) {
  // macOS has a native cwd/descriptor/mapping census but no readable process
  // environments. Only callers whose candidates can never be a scratch binding
  // (bindingFree) or that need pathnames alone use it; others stay unavailable.
  if (procRoot === '/proc' && process.platform === 'darwin' && !bindingsOnly && (pathnamesOnly || bindingFree)) {
    return collectDarwinProcessReferences(ownerUid, { allIdentities: !pathnamesOnly });
  }
  if (procRoot !== '/proc' || process.platform !== 'linux') {
    return collectProcessReferences(procRoot, ownerUid, { bindingsOnly, pathnamesOnly, processIds });
  }
  const operation = bindingsOnly ? '--observe-temp-bindings'
    : pathnamesOnly ? '--observe-process-pathnames' : '--observe-process-references';
  const args = [fileURLToPath(import.meta.url), operation, String(ownerUid)];
  const input = processIds === undefined ? '' : JSON.stringify(processIds);
  const own = inThisProcess ? collectHere(ownerUid, { bindingsOnly, pathnamesOnly, processIds })
    : await runReferenceCollector(process.execPath, args, input);
  if (own.status === 0) return own.references ?? readReferenceObservation(own.stdout);
  // Nondumpable same-UID processes still hold real references. Acquire one
  // complete read-only observation with existing noninteractive authorization.
  // Unknown UID/visibility remains closed, and deletion keeps the caller's UID.
  if (own.status === PRIVILEGED_RETRY_EXIT && ownerUid === process.getuid()) {
    const privileged = await runReferenceCollector('sudo', ['-n', '--', process.execPath, ...args], input);
    if (privileged.status === 0) return readReferenceObservation(privileged.stdout);
  }
  const reason = own.stderr.trim().split('\n').pop();
  throw new Error(reason || `live process census unavailable (${own.signal ?? own.status})`);
}

// Reuse the same host observation for regenerable upload files as for scratch roots.
export { processReferences as observeHistoricalTempProcessReferences };

/** Whether a live reader uses any path under `directory`. A darwin census also
 * names multi-link inodes; any hard link to one inside the tree pins it. */
export function isHistoricalTreeReferenced(directory, references) {
  if (references.paths.some(path => path === directory || path.startsWith(directory + sep))) return true;
  if (!references.identities?.size) return false;
  const pending = [directory];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) { pending.push(path); continue; }
      if (!entry.isFile()) continue;
      const info = lstatSync(path, { bigint: true });
      if (info.nlink > 1n && references.identities.has(`${info.dev}:${info.ino}`)) return true;
    }
  }
  return false;
}

function hasUser(directory, tree, references) {
  return references.paths.some(path => path === directory || path.startsWith(directory + sep))
    || [...tree.identities].some(key => references.identities.has(key));
}

/** Match live pathname bindings and inode identities through aliases. An
 * unavailable target is unknown; callers must retain it. */
export function isHistoricalTempPathReferenced(path, references) {
  return references.paths.includes(path) || references.paths.includes(realpathSync(path))
    || references.identities.has(identity(statSync(path)));
}

function removeHistoricalCandidate(directory, expected) {
  if (!retireHistoricalFocusedWorktree(directory, expected)) removeOwnedDirectorySync(directory, { force: false });
}

export async function reapHistoricalTempRoots(tempParent, procRoot = '/proc', {
  candidateNames, ownerUid = process.getuid(), minimumAgeMs = historicalAgeMs, dryRun = false, retainCandidate, processIds, singleDevice = false,
  registeredDirectories, bindingFree = false, removeCandidate = removeHistoricalCandidate,
} = {}) {
  const result = { reclaimedBytes: 0, reclaimedRoots: 0, retainedRoots: 0, observationUnavailable: null,
    reclaimableBytes: 0, reclaimableRoots: 0, reclaimedNames: [], reclaimedDirectories: [] };
  const parent = realpathSync(tempParent);
  const device = singleDevice ? lstatSync(parent).dev : undefined;
  const cutoff = minimumAgeMs === null ? Infinity : Date.now() - minimumAgeMs;
  const candidates = [];
  const isChildName = name => typeof name === 'string' && name && name !== '.' && name !== '..' && !/[\\/\0]/.test(name);
  const names = candidateNames ?? (registeredDirectories ? [] : readdirSync(parent).filter(name => {
    // This is a shared container, not one completed job. Its tree children
    // expire independently while current reports keep the container fresh.
    if (name === 'happier-commit-tree') return false;
    if (!knownRoot.test(name)) return false;
    if (isChildName(name)) return true;
    result.retainedRoots++;
    return false;
  }));
  // Lifecycle owners may nominate exact regenerable staging children. Never
  // let a nominated name escape its owning parent or become a broad root.
  if (names.some(name => !isChildName(name))) {
    throw new Error('historical cleanup candidate must be a direct child name');
  }
  const directories = registeredDirectories ?? names.filter(name => name !== 'happier-commit-tree').map(name => join(parent, name));
  const focusedPool = focusedIdlePoolDirectory(parent, ownerUid);
  const expandFocusedPool = focusedPool && !registeredDirectories && (!candidateNames || candidateNames.includes(basename(focusedPool)));
  if (expandFocusedPool) {
    for (const directory of focusedIdleDirectories(parent, ownerUid)) {
      if (dirname(directory) === focusedPool) directories.push(directory);
    }
  }
  const commitTrees = join(parent, 'happier-commit-tree', 'trees');
  const expandCommitTrees = !registeredDirectories && (!candidateNames || candidateNames.includes('happier-commit-tree'));
  if (expandCommitTrees) {
    try {
      const container = lstatSync(dirname(commitTrees));
      if (container.isDirectory() && container.uid === ownerUid) {
        const trees = lstatSync(commitTrees);
        if (trees.isDirectory() && trees.uid === ownerUid) {
          for (const name of readdirSync(commitTrees)) {
            if (isChildName(name) && name.startsWith('tree-')) directories.push(join(commitTrees, name));
          }
        }
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const namespaces = [parent, registeredDirectories && getHappierTempRootForUid(parent, ownerUid)];
  if (expandCommitTrees) namespaces.push(commitTrees);
  if (focusedPool && (expandFocusedPool || registeredDirectories)) namespaces.push(focusedPool);
  for (const directory of directories) {
    if (!isChildName(basename(directory)) || !namespaces.includes(dirname(directory))) {
      throw new Error('historical cleanup candidate must be a child of its owning parent or scratch namespace');
    }
    try {
      // A shared SDK namespace is never a historical job root. Its creators'
      // markers own lifetime, including live JS-only publication references.
      if (directory === focusedPool || isHappierTempRootForUid(directory, ownerUid) || serviceRoot.test(basename(directory))) {
        result.retainedRoots++;
        continue;
      }
      const info = lstatSync(directory);
      if (!info.isDirectory() || info.uid !== ownerUid || info.mtimeMs >= cutoff) continue;
      const tree = inspectTree(directory, new Set(), ownerUid, device);
      if (tree.ownedRootActive) { result.retainedRoots++; continue; }
      if (tree.newestMtimeMs < cutoff) candidates.push({ directory, tree });
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      result.retainedRoots++;
      console.error(`[preferred-execution] retaining historical temporary root ${directory}: ${error.code ?? error.message}`);
    }
  }
  if (!candidates.length) return result;
  let references;
  try { references = await processReferences(procRoot, ownerUid, { processIds, bindingFree }); }
  catch (error) {
    result.retainedRoots += candidates.length;
    result.observationUnavailable = error.message;
    console.error(`[preferred-execution] historical temporary sweep retained ${candidates.length} roots: ${error.message}`);
    return result;
  }
  const qualified = [];
  for (const { directory, tree } of candidates) {
    try {
      if (hasUser(directory, tree, references)) { result.retainedRoots++; continue; }
      // Qualify every tree before the final shared process census, so none
      // of the potentially expensive tree walks delay the deletion pass.
      const current = inspectTree(directory, new Set(), ownerUid, device);
      if (identity(current.info) !== identity(tree.info) || current.info.uid !== ownerUid
        || current.newestMtimeMs >= cutoff || current.ownedRootActive) {
        result.retainedRoots++;
        continue;
      }
      qualified.push({ directory, tree: current });
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      result.retainedRoots++;
      console.error(`[preferred-execution] retaining historical temporary root ${directory}: ${error.code ?? error.message}`);
    }
  }
  if (!qualified.length) return result;
  let currentReferences;
  try { currentReferences = await processReferences(procRoot, ownerUid, { processIds, bindingFree }); }
  catch (error) {
    result.retainedRoots += qualified.length;
    result.observationUnavailable = error.message;
    console.error(`[preferred-execution] historical temporary sweep retained ${qualified.length} remaining roots: ${error.message}`);
    return result;
  }
  for (const { directory, tree: current } of qualified) {
    try {
      // A root replaced or refreshed during the census/deletion pass never
      // inherits the qualified tree's deletion authority.
      const info = lstatSync(directory);
      if (!info.isDirectory() || identity(info) !== identity(current.info)
        || info.uid !== ownerUid || info.mtimeMs >= cutoff) {
        result.retainedRoots++;
        continue;
      }
      // Lifecycle owners can reuse this qualified tree's identity/size when
      // their final pin check and retirement need separate narrow custody.
      if (hasUser(directory, current, currentReferences) || retainCandidate?.(directory, currentReferences, current)) {
        result.retainedRoots++;
        continue;
      }
      result.reclaimableRoots++;
      result.reclaimableBytes += current.bytes;
      if (dryRun) continue;
      const retainedCheckout = removeCandidate(directory, info) === true;
      result.reclaimedRoots++;
      result.reclaimedDirectories.push(directory);
      result.reclaimedNames.push(basename(directory));
      if (retainedCheckout) {
        result.reclaimableBytes -= current.bytes;
        console.error(`[preferred-execution] retired command temporary root ${directory}; retained focused checkout`);
      } else {
        result.reclaimedBytes += current.bytes;
        console.error(`[preferred-execution] reclaimed historical temporary root ${directory} (${current.bytes} allocated bytes)`);
      }
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      result.retainedRoots++;
      console.error(`[preferred-execution] retaining historical temporary root ${directory}: ${error.code ?? error.message}`);
    }
  }
  return result;
}

function readProcessCensus() {
  const processIds = readFileSync(0, 'utf8').split('\n').filter(line => line.trim()).map(line => {
    // macOS lists nobody with uid -2.
    const match = /^(\d+)\s+\d+\s+\S+\s+-?\d+$/.exec(line.trim());
    if (!match) throw new Error('process custody census unavailable');
    return match[1];
  });
  if (!processIds.length) throw new Error('process custody census unavailable');
  return processIds;
}

export async function reapCompletedCommandTempRoot(directory, { completedScope } = {}) {
  // Custody supplies the lifetime boundary. Build artifacts can preserve
  // future timestamps, so only historical discovery applies an age cutoff.
  if (!knownRoot.test(basename(directory))) throw new Error('Owned temporary root required');
  return reapHistoricalTempRoots(dirname(directory), '/proc', {
    candidateNames: [basename(directory)], minimumAgeMs: null,
    // Focused source can be returned to a later command. Re-enumerate actual
    // tasks on both passes so a new alien holder can retain that checkout.
    processIds: completedScope && process.platform === 'linux' ? undefined : readProcessCensus(),
    removeCandidate(candidate) {
      let retainedCheckout;
      try {
        retainedCheckout = publishFocusedWorktree(candidate, completedScope, process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT || HOST_ADMISSION_ROOT);
      } catch (error) {
        console.error(`[preferred-execution] focused checkout publication unavailable (${error.code ?? error.name})`);
      }
      removeOwnedDirectorySync(candidate, { force: false });
      return retainedCheckout;
    },
    // macOS exposes no process environments. Custody has already proved the
    // command's process group gone; the lsof census still retains any cwd,
    // descriptor or mapping holder. A detached descendant holding only an
    // inherited TMPDIR binding is the accepted macOS gap.
    bindingFree: process.platform === 'darwin',
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void (async () => {
  if (process.argv[2] === '--test-temp-users') {
    try {
      // Reuse the native custody census. The observer is born after this
      // snapshot and never becomes a consumer merely by inheriting bindings.
      // A direct test names its own cgroup. Every process that can hold the run's bindings is in it.
      const scope = process.env.HAPPIER_TEST_PROCESS_SCOPE;
      const processIds = process.argv.includes('--census') ? readProcessCensus()
        : scope ? readFileSync(join('/sys/fs/cgroup', scope, 'cgroup.procs'), 'utf8').split('\n').filter(Boolean) : undefined;
      const references = await processReferences('/proc', process.getuid(),
        { bindingsOnly: !process.argv.includes('--references'), processIds }, { inThisProcess: true });
      const users = new Set();
      for (const path of references.paths) {
        // Native cleanup consumers match exact roots; a binding below a root
        // retains its ancestors too. Never emit unrelated environment values.
        for (let directory = path; ; directory = dirname(directory)) {
          if (!/[\r\n]/.test(directory)) users.add(directory);
          if (dirname(directory) === directory) break;
        }
      }
      process.stdout.write([...users].join('\n') + '\n');
    } catch (error) {
      console.error(`[preferred-execution] temporary custody observation unavailable: ${error.message}`);
      process.exitCode = 2;
    }
  } else if (process.argv[2] === '--remove-owned-temp-root') {
    // Native custody already proved creator/group and inherited-binding
    // teardown. Keep that lifetime authority there; share only filesystem removal.
    const directory = process.argv[3];
    if (process.argv.length !== 4 || !knownRoot.test(basename(directory))) throw new Error('Owned temporary root required');
    try {
      const info = lstatSync(directory);
      if (!info.isDirectory() || info.uid !== process.getuid()) throw new Error('Owned temporary directory required');
      removeOwnedDirectorySync(directory);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  } else if (['--observe-process-references', '--observe-temp-bindings', '--observe-process-pathnames'].includes(process.argv[2])) {
    const ownerUid = Number(process.argv[3]);
    if (process.argv.length !== 4 || !Number.isSafeInteger(ownerUid) || ownerUid < 0) throw new Error('process reference owner UID unavailable');
    const bindingsOnly = process.argv[2] === '--observe-temp-bindings';
    const pathnamesOnly = process.argv[2] === '--observe-process-pathnames';
    const request = readFileSync(0, 'utf8').trim();
    const processIds = request ? JSON.parse(request) : undefined;
    if (processIds !== undefined && (!Array.isArray(processIds) || !processIds.length
      || !processIds.every(pid => typeof pid === 'string' && /^\d+$/.test(pid)))) throw new Error('process custody census unavailable');
    const { status, references, stderr } = collectHere(ownerUid, { bindingsOnly, pathnamesOnly, processIds });
    if (status === 0) process.stdout.write(JSON.stringify({ paths: references.paths, identities: [...references.identities] }) + '\n');
    else {
      console.error(stderr);
      process.exitCode = status;
    }
  } else console.error(JSON.stringify(await reapHistoricalTempRoots(process.argv[2])));
})().catch((error) => { console.error(error); process.exitCode = 1; });
