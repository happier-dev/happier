import { checkoutHunksMatch, coversDeletion, duplicatesNewInsertion, missingHunk, missingTextHunk,
  nonTextChange, textHunks } from '../workspaces/commitCheckoutHunks.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { BOARD_PATH, commitLane, defaultBoard } from '../board/postBoardEntry.mjs';
import { allocateRegisteredScratch } from '../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs';
import { commitGateScratchRoot, installCommitIndexExitSignals, registerCommitIndexScratch } from '../workspaces/commitGateScratch.mjs';
import { COMMIT_GATE_EXIT, reportCommitPublicationSegment } from '../workspaces/commitGateStatus.mjs';

function gitAt(cwd, env) {
  return (...args) => runGit(cwd, env, args);
}

function runGit(cwd, env, args, options = {}) {
  return execFileSync('git', ['--no-optional-locks', ...args], {
    cwd, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 2 ** 31 - 1, ...options,
  });
}

const diffOptions = ['--no-renames', '--no-ext-diff', '--no-textconv', '--no-color'];

function hunkDiff(git, name, ...trees) {
  return git('diff', ...diffOptions, '--unified=0', '--no-indent-heuristic', '--inter-hunk-context=0', ...trees, '--', name);
}

async function reconcileCheckout(cwd, env, commit, { exactTree, rollingGeneratedOutputs } = {}) {
  // Load the current projection rules after the publication wait.
  const { isSdkActionDtoOutput, SDK_ROOT } = await import('../workspaces/actionDtoCommitInputs.mjs');
  const git = gitAt(cwd, env);
  const sharedEnv = { ...env };
  delete sharedEnv.GIT_INDEX_FILE;
  const sharedGit = gitAt(cwd, sharedEnv);
  const parent = git('rev-parse', `${commit}^`).trim();
  const names = git('diff', '--name-only', '--no-renames', '-z', parent, commit).split('\0').filter(Boolean);
  const patch = (from, to, ...paths) => runGit(cwd, env, ['diff', ...diffOptions, '--binary', '--full-index',
    '--src-prefix=a/', '--dst-prefix=b/', from, to, '--', ...paths], { encoding: 'buffer' });
  const diff = (from, to, name) => runGit(cwd, env, ['diff', ...diffOptions, '--unified=0', '--no-indent-heuristic',
    '--inter-hunk-context=0', from, to, '--', name], { encoding: 'buffer' }).toString('latin1');
  const apply = (input, ...flags) => runGit(cwd, env, ['-c', 'apply.ignoreWhitespace=false', 'apply', '--whitespace=nowarn', ...flags], { input });
  const headChanges = (...paths) => git('diff', ...diffOptions, '--name-only', '-z', commit, 'HEAD', '--', ...paths);

  const unresolved = [];
  const review = new Set();
  const reconciled = new Set();
  const advanceRegularPaths = () => {
    // Attribute edits can change how paths later in the packet are checked out.
    if (names.length < 2 || names.some(name => path.posix.basename(name) === '.gitattributes')) return;
    const changes = git('diff', '--raw', '--no-renames', '--diff-filter=AMD', '-z', parent, commit).split('\0');
    const candidates = [];
    const present = [];
    for (let i = 0; i < changes.length - 1; i += 2) {
      const name = changes[i + 1];
      if (isSdkActionDtoOutput(name) || !/^:(?:100644|100755|000000) (?:100644|100755|000000) /.test(changes[i])) continue;
      const stat = fs.lstatSync(path.join(cwd, name), { throwIfNoEntry: false });
      if (changes[i].endsWith(' A')) {
        if (stat) continue;
      } else {
        if (!stat?.isFile()) continue;
        present.push(name);
      }
      candidates.push(name);
    }
    if (candidates.length < 2) return;

    git('read-tree', '--empty');
    if (present.length) git('add', '--force', '--', ...present);
    const differentFromIndex = (readGit, tree) => new Set(readGit('diff', '--cached', '--ita-invisible-in-index',
      ...diffOptions, '--name-only', '-z', tree, '--', ...candidates).split('\0'));
    const notLanded = differentFromIndex(git, commit);
    for (const name of candidates) {
      if (!notLanded.has(name)) reconciled.add(name);
    }
    const notParent = differentFromIndex(git, parent);
    const staged = differentFromIndex(sharedGit, commit);
    const pending = candidates.filter(name => notLanded.has(name) && !notParent.has(name) && !staged.has(name));
    if (!pending.length) return;

    const blobs = new Map(git('ls-files', '--stage', '-z').split('\0').filter(Boolean).map(entry => {
      const tab = entry.indexOf('\t');
      return [entry.slice(tab + 1), entry.slice(0, tab).split(' ')[1]];
    }));
    // Absent additions have no blob to hash. Git apply --index checks that
    // they are still absent alongside the existing files' live preimages.
    const existing = pending.filter(name => blobs.has(name));
    const raw = existing.length ? git('hash-object', '--no-filters', '--', ...existing).trim().split('\n') : [];
    const converted = new Set(existing.filter((name, index) => raw[index] !== blobs.get(name)));
    const proven = pending.filter(name => !converted.has(name));
    if (!proven.length || headChanges(...proven)) return;

    // Read the live checkout conversion settings after the snapshot and HEAD check.
    if (git('config', '--default', 'false', '--get', 'core.autocrlf').trim() !== 'false') return;
    const attributes = runGit(cwd, env, ['check-attr', '--all', '-z', '--stdin'],
      { input: proven.join('\0') + '\0' }).split('\0');
    const attributed = new Set(attributes.filter((_, index) => index % 3 === 0));
    const unconverted = proven.filter(name => !attributed.has(name));
    if (!unconverted.length) return;
    // --index validates the live preimages against the private snapshot.
    apply(patch(parent, commit, ...unconverted), '--index');
    for (const name of unconverted) reconciled.add(name);
  };
  if (exactTree) {
    try { advanceRegularPaths(); }
    catch {
      // Re-snapshot individual paths for the existing apply and hold diagnostics.
    }
  }
  // SDK shards import shared types from the same render. Installing just the
  // clean half of a change can leave either side with dangling type names.
  const sdk = names.filter(isSdkActionDtoOutput);
  const groups = names.filter(name => !reconciled.has(name) && !isSdkActionDtoOutput(name)).map(name => [name]);
  if (sdk.length) groups.push(sdk);
  for (const paths of groups) {
    const [name] = paths;
    const sdkProjection = paths === sdk;
    // A DTO-only render keeps the map's public bindings. Its unchanged
    // consumer must not veto an update of the mutually dependent shards.
    const actions = `${SDK_ROOT}/src/actions`;
    const shards = `${actions}/dtos`;
    const shardsOnly = sdkProjection && rollingGeneratedOutputs && paths.every(item => path.posix.dirname(item) === shards);
    const scope = sdkProjection ? [shardsOnly ? shards : actions] : paths;
    const listPaths = output => output.split('\0').filter(item => item && (!sdkProjection || isSdkActionDtoOutput(item)));
    let before;
    let missingHunks = [];
    let missing;
    let dirty = '';
    let additions = [];
    let affectedPaths = paths;
    const warn = (reason, detail, hunks = missingHunks, { genuineMissingAddition = false } = {}) => {
      const ranges = hunks.map(({ oldLine, oldCount, newLine, newCount }) => ({ oldLine, oldCount, newLine, newCount }));
      for (const affected of affectedPaths) {
        if (exactTree && !genuineMissingAddition) review.add(affected);
        unresolved.push({ name: affected, reason, count: hunks.length,
          missingLines: missingHunks.some(hunk => hunk.newCount > 0),
          genuineMissingAddition: genuineMissingAddition && additions.includes(affected), before });
        console.error(`WARNING HSTACK_COMMITTED_CHECKOUT_DRIFT ${JSON.stringify({ commit, path: affected, reason, base: parent, hunks: ranges, detail })}`);
      }
    };
    try {
      const file = path.join(cwd, name);
      const parentProjection = sdkProjection ? listPaths(git('ls-tree', '-r', '--name-only', '-z', parent, '--', ...scope)) : [];
      const snapshot = () => {
        const presentPaths = sdkProjection ? [...new Set([...paths, ...parentProjection,
          ...listPaths(sharedGit('ls-files', '--cached', '--others', '-z', '--', ...scope))])] : paths;
        git('read-tree', '--empty');
        const present = presentPaths.filter(item => {
          const stat = fs.lstatSync(path.join(cwd, item), { throwIfNoEntry: false });
          return stat && !stat.isDirectory();
        });
        if (present.length) git('add', '--force', '--', ...present);
        return git('write-tree').trim();
      };
      before = snapshot();
      const staged = () => listPaths(sharedGit('diff', '--cached', '--ita-invisible-in-index', ...diffOptions, '--name-only', '-z', commit, '--', ...scope))[0];
      const matchesRawCheckout = (item) => {
        const blob = git('rev-parse', `${before}:${item}`).trim();
        return git('hash-object', '--no-filters', '--', item).trim() === blob;
      };
      // Recheck the checkout preimage and the published path before installing any proven delta.
      const applyProvenUpdate = (update, target, pending = paths) => {
        if (listPaths(headChanges(...scope)).length || before !== snapshot()) {
          warn('checkout-moved', 'HEAD or the checkout changed during reconciliation', missingHunks, { genuineMissingAddition: additions.length > 0 });
          return;
        }
        for (const item of pending) {
          const stat = fs.lstatSync(path.join(cwd, item), { throwIfNoEntry: false });
          // A directory is absent from the file snapshot. Git can otherwise
          // write earlier paths before failing to replace its contents.
          if (stat?.isDirectory() && additions.includes(item)) {
            warn('missing-addition', `Directory blocks checkout of ${item}`, missingHunks, { genuineMissingAddition: true });
            return;
          }
          if (!stat?.isFile()) continue;
          if (!matchesRawCheckout(item)) {
            warn('unproven-preimage', 'Checkout conversion could change unrelated bytes');
            return;
          }
          if (git('ls-tree', target, '--', item)) {
            const filtered = runGit(cwd, env, ['cat-file', '--filters', `--path=${item}`, `${target}:${item}`], { encoding: 'buffer' });
            const filteredBlob = runGit(cwd, env, ['hash-object', '--stdin'], { input: filtered }).trim();
            if (filteredBlob !== git('rev-parse', `${target}:${item}`).trim()) {
              warn('unproven-preimage', 'Checkout conversion could change unrelated bytes');
              return;
            }
          }
        }
        // --index also checks the live path against our private snapshot at apply.
        apply(update, '--index');
      };
      if (sdkProjection) {
        const differing = (tree, files) => listPaths(git('diff', ...diffOptions, '--name-only', '-z', tree, before, '--', ...files));
        const pending = differing(commit, scope);
        const committedShards = new Set(paths);
        affectedPaths = pending.filter(item => committedShards.has(item));
        if (!affectedPaths.length) continue;
        const conflict = staged() || differing(parent, pending)[0];
        if (conflict) {
          warn('unproven-preimage', `Held SDK Action DTO projection with draft or staged changes in ${conflict}`);
          continue;
        }
        // Packet-supplied deletions still need the author's reconciliation.
        const held = !exactTree && pending.find(item => {
          const landed = diff(parent, commit, item);
          return /^deleted file mode /m.test(landed)
            || textHunks(landed).some(hunk => !hunk.newCount);
        });
        if (held) {
          warn('unproven-deletion', `Held SDK Action DTO projection at deletion in ${held}`);
          continue;
        }
        additions = git('diff', ...diffOptions, '--name-only', '--diff-filter=A', '-z', parent, commit, '--', ...pending).split('\0').filter(Boolean);
        applyProvenUpdate(patch(parent, commit, ...pending), commit, pending);
        continue;
      }
      const checkout = diff(commit, before, name);
      if (!checkout) continue;
      const landed = diff(parent, commit, name);
      const stagedPath = exactTree && staged();
      if (exactTree) {
        dirty = diff(parent, before, name);
        if (!stagedPath && !dirty) {
          if (/^new file mode /m.test(landed)) additions.push(name);
          applyProvenUpdate(patch(parent, commit, name), commit);
          continue;
        }
        if (rollingGeneratedOutputs) {
          warn('unproven-preimage', 'Generated output has draft or staged changes');
          continue;
        }
      }
      // Publication and explicit recovery use the same proof for edits over drafts.
      const landedHunks = textHunks(landed);
      const deletions = landedHunks.filter(hunk => hunk.newCount === 0);
      const checkoutHunks = textHunks(checkout);
      missingHunks = landedHunks.filter(hunk => missingTextHunk(hunk, checkoutHunks));
      if (stagedPath) {
        warn('unproven-preimage', 'Staged content belongs to another change', landedHunks);
        continue;
      }
      if (/^new file mode /m.test(landed) || missingHunks.some(hunk => hunk.newCount > 0)) additions.push(name);
      const remainingDeletions = deletions.filter(hunk => checkoutHunks.some(edit => coversDeletion(edit, hunk)));
      // An exact parent can advance a mixed edit with a missing positive hunk.
      // A packet's deletion-only reversal still requires its owner's judgment.
      if (remainingDeletions.length && additions.length > 0 && !nonTextChange.test(landed)
        && !diff(parent, before, name) && !staged()) {
        applyProvenUpdate(patch(parent, commit, name), commit);
        continue;
      }
      // A reversal can remove text another lane still owns even if a previous
      // commit inadvertently made those bytes identical to the Git pre-image.
      if (/^deleted file mode /m.test(landed) || remainingDeletions.length) {
        warn('unproven-deletion', 'The checkout still has content at a landed deletion',
          [...new Set([...missingHunks, ...remainingDeletions])]);
        continue;
      }
      missing = missingHunk(landed, checkout);
      if (!missing) continue;
      dirty ||= diff(parent, before, name);
      apply(patch(parent, commit, name), '--cached', '--3way');
      const merged = git('write-tree').trim();
      const update = patch(before, merged, name);
      if (!update.length) {
        warn('unproven-preimage', missing);
        continue;
      }
      const updateHunks = textHunks(diff(before, merged, name));
      if (updateHunks.some(hunk => hunk.newCount === 0)) {
        warn('unproven-deletion', 'Applying the merged update would remove checkout lines');
        continue;
      }
      if (nonTextChange.test(landed) || nonTextChange.test(dirty)) {
        if (dirty) {
          warn('unproven-preimage', 'File content or mode differs from the committed pre-image');
          continue;
        }
      } else {
        const dirtyHunks = textHunks(dirty);
        if (!checkoutHunksMatch(landedHunks, dirtyHunks, updateHunks)) {
          warn('unproven-preimage', missing);
          continue;
        }
        if (duplicatesNewInsertion(dirtyHunks, updateHunks,
          () => runGit(cwd, env, ['cat-file', 'blob', `${parent}:${name}`], { encoding: 'latin1' }))) {
          warn('unproven-preimage', 'The checkout already inserted the landed block at another position');
          review.add(name);
          continue;
        }
      }
      applyProvenUpdate(update, merged);
    } catch (error) {
      const isGenuineAddition = !dirty && additions.length > 0;
      warn(isGenuineAddition ? 'missing-addition' : 'unproven-preimage',
        [missing, error.stderr?.trim() || error.message].filter(Boolean).join('. '),
        missingHunks, { genuineMissingAddition: isGenuineAddition });
    }
  }
  return { unresolved, review };
}

async function reconcilePublishedCheckout(cwd, env, commit, options) {
  const { unresolved, review } = await reconcileCheckout(cwd, env, commit, options);
  if (!unresolved.length) return;
  reportCommitPublicationSegment('checkout-reconciliation', {
    commit, verdict: 'landed-with-checkout-holds', paths: unresolved.map(({ name, reason }) => ({ path: name, reason })),
  });
  // Reuse the held text paths' hunk proof. Never scan unrelated drafts or
  // use the timestamp to decide whether it is safe to overwrite a file.
  try {
    if (unresolved.some(item => item.missingLines)) {
      const landedAt = Number(gitAt(cwd, env)('show', '-s', '--format=%ct', commit)) * 1000;
      const paths = unresolved.filter(item => {
        if (!item.missingLines) return false;
        const stat = fs.lstatSync(path.join(cwd, item.name), { throwIfNoEntry: false });
        return stat?.isFile() && stat.mtimeMs < landedAt;
      }).map(item => item.name);
      if (paths.length) console.error(`WARNING HSTACK_STALE_SHARED_CHECKOUT ${JSON.stringify({ commit, paths })}`);
    }
  } catch (error) {
    console.error(`ERROR HSTACK_COMMITTED_CHECKOUT_REPORT_FAILED ${commit}: ${error.message}`);
  }
  const urgent = unresolved.filter(item => item.genuineMissingAddition);
  const localOnly = unresolved.filter(item => !item.genuineMissingAddition && !review.has(item.name));
  try {
    // Indexed declarations pack independent edits into one line. Report a
    // held database contract to the landing lane even on a dirty preimage.
    const { BUNDLED_MANIFEST_ASSET } = await import('../workspaces/commitPluginManifests.mjs');
    for (const { name, before, reason } of localOnly) {
      if (!before || reason === 'unproven-deletion' || !BUNDLED_MANIFEST_ASSET.test(name)) continue;
      try {
        const { decodeBundledDeclarationManifest } = await import('../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs');
        const databases = rev => decodeBundledDeclarationManifest(
          runGit(cwd, env, ['cat-file', 'blob', `${rev}:${name}`], { encoding: 'buffer' })
        ).contributes?.daemonDatabases;
        const landed = databases(commit);
        if (!isDeepStrictEqual(landed, databases(`${commit}^`)) && !isDeepStrictEqual(landed, databases(before))) {
          review.add(name);
        }
      } catch {
        // A missing or unreadable side needs its author's judgement too.
        review.add(name);
      }
    }
    if (!urgent.length && !review.size) return;
    const lane = commitLane(args => runGit(cwd, env, args), commit);
    const held = lane && review.size
      ? `${lane}, reconcile held changes in ${JSON.stringify([...review])}. Preserve local edits when layering the landed changes.`
      : '';
    if (held) console.error(`WARNING HSTACK_COMMITTED_CHECKOUT_REVIEW ${commit} ${held}`);
    if (!urgent.length && !(options?.exactTree && held)) return;
    const recipients = !urgent.length ? lane : lane && lane !== 'P03 ORCH' ? `${lane}, P03 ORCH` : 'P03 ORCH';
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const board = path.join(cwd, BOARD_PATH);
    const entry = path.join(path.dirname(env.GIT_INDEX_FILE), 'checkout-drift.md');
    const files = urgent.map(({ name, reason, count }) =>
      `- ${JSON.stringify(name)} — ${count} missing hunk${count === 1 ? '' : 's'} (${reason})`);
    fs.writeFileSync(entry, [
      `### ${stamp} UTC — TOOLING-GATE-1207-C → ${recipients} — ${urgent.length ? 'URGENT' : 'HOLD'} — Shared checkout needs landed hunks from ${commit.slice(0, 11)}`,
      '',
      `Commit \`${commit}\` landed. Preserve existing edits and apply only the missing hunks.`,
      '',
      ...files,
      held,
      '',
    ].join('\n'), { flag: 'wx', mode: 0o600 });
    const poster = fileURLToPath(new URL('../board/postBoardEntry.mjs', import.meta.url));
    const args = board === defaultBoard ? [entry] : [board, entry];
    execFileSync(process.execPath, [poster, ...args], { cwd, stdio: ['ignore', 'inherit', 'inherit'] });
  } catch (error) {
    console.error(`ERROR HSTACK_COMMITTED_CHECKOUT_REPORT_FAILED ${commit}: ${error.message}`);
  }
}

export async function reconcileExactTreeCheckout({ repo, commit, rollingGeneratedOutputs = false }) {
  const temp = allocateRegisteredScratch('commit-scratch', commitGateScratchRoot(), 'happier-commit-');
  const removeScratch = registerCommitIndexScratch(temp);
  const env = { ...process.env, GIT_LITERAL_PATHSPECS: '1', GIT_INDEX_FILE: path.join(temp, 'index') };
  try {
    await reconcilePublishedCheckout(repo, env, commit, { exactTree: true, rollingGeneratedOutputs });
  } finally {
    removeScratch();
  }
}

function kickRollingChecks(cwd) {
  // Several checkouts can land. `happier.rolling=false` leaves the checks and generated files to the other one.
  if (checkoutSetting(cwd, '--bool', '--get', 'happier.rolling')[0] === 'false') return;
  // A queued launcher can retain modules from before the tooling was updated.
  const typecheck = fileURLToPath(new URL('../workspaces/commitPackageTypecheck.mjs', import.meta.url));
  execFileSync(process.execPath, [typecheck, '--kick'], { cwd, stdio: ['ignore', 2, 'inherit'] });
}

function checkoutSetting(cwd, ...args) {
  try {
    return execFileSync('git', ['config', '--local', ...args], { cwd, encoding: 'utf8' }).trim().split('\n');
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

/** Each `happier.peerCheckout` is another clone people edit in. It follows origin after every landing here. */
export function updatePeerCheckouts(cwd) {
  const env = { ...process.env };
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_LITERAL_PATHSPECS']) delete env[name];
  for (const peer of checkoutSetting(cwd, '--get-all', 'happier.peerCheckout')) {
    try {
      execFileSync(process.execPath, [path.join(peer, 'scripts/git/commitFromPrivateIndex.mjs'), '--catch-up'],
        { cwd: peer, env, stdio: ['ignore', 2, 'inherit'] });
    } catch (error) {
      console.error(`WARNING ${peer} did not follow origin: ${error.message}. Run there: node scripts/git/commitFromPrivateIndex.mjs --catch-up`);
    }
  }
}

// Temporary positional interface for commit-partial.sh. Only the argument
// format and legacy diagnostics differ. All packets use the same private index.
function partialOptions([message, list, ...patches]) {
  if (!message || !list) throw new Error('Usage: commit-partial.sh <msgfile> <wholefilelist|-> <patch>...');
  const { APPLY_FLAGS, P03_CP_FROZEN, DRY } = process.env;
  if (APPLY_FLAGS?.includes('--unidiff-zero')) throw new Error('Context patches required, --unidiff-zero is forbidden');
  const frozen = P03_CP_FROZEN && fs.statSync(P03_CP_FROZEN, { throwIfNoEntry: false })?.size;
  const paths = frozen || list === '-' ? [] : fs.readFileSync(list, 'utf8').split(/\r?\n/).filter(Boolean);
  const files = (frozen ? [P03_CP_FROZEN] : patches).map(file => path.resolve(file));
  const expected = new Set(paths);
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    if (!/^diff --git /m.test(text)) {
      throw new Error(file + ': patch has no `diff --git` header; generate it with `git diff`');
    }
    for (const [, name] of text.matchAll(/^diff --git a\/(.*) b\//gm)) expected.add(name);
  }
  const flags = !frozen && APPLY_FLAGS?.trim() ? APPLY_FLAGS.trim().split(/\s+/) : [];
  return { messageFile: path.resolve(message), paths, dry: Boolean(DRY), partial: { files, flags, expected } };
}

export async function commitFromPrivateIndex({
  cwd = process.cwd(), paths = [], messageFile, patchFile, partial, syncCommit, dry = false, queueFirst = false, laneBase = process.env.P03_CP_PACKET_BASE,
  supersedeExact = [], merged = [],
}) {
  if (patchFile && paths.length) throw new Error('Use either --patch-file or working-tree paths');
  if (dry && syncCommit) throw new Error('--dry cannot be combined with --sync-commit');
  let supersession;
  if (supersedeExact.length) {
    if (!patchFile || syncCommit || process.platform !== 'linux') {
      throw new Error('--supersede-exact requires --patch-file on the Linux controller');
    }
    if (!supersedeExact.every(id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(id))) {
      throw new Error('--supersede-exact requires an exact request ID');
    }
    const { readExactSupersessionKey, supersedePublishedExactRequest } =
      await import('../../apps/stack/scripts/utils/dev_targets/controller_coalescing.mjs');
    const file = process.env.HAPPIER_EXACT_SUPERSESSION_KEY_FILE;
    supersession = { key: readExactSupersessionKey(file && path.resolve(cwd, file)), supersedePublishedExactRequest };
  }
  const temp = allocateRegisteredScratch('commit-scratch', commitGateScratchRoot(), 'happier-commit-');
  let removeScratch = registerCommitIndexScratch(temp);
  const env = { ...process.env, GIT_LITERAL_PATHSPECS: '1', GIT_INDEX_FILE: path.join(temp, 'index') };
  const git = (...args) => gitAt(cwd, env)(...args).trim();
  try {
    const root = git('rev-parse', '--show-toplevel');
    cwd = root;
    if (syncCommit) {
      const commit = git('rev-parse', '--verify', `${syncCommit}^{commit}`);
      const committed = gitAt(cwd, env)('diff-tree', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', commit).split('\0').filter(Boolean);
      if (committed.some((name) => name === '.project' || name.startsWith('.project/'))) throw new Error('Never stage .project paths');
      if (committed.length) {
        const base = git('rev-parse', '--verify', `${commit}^`);
        const { syncPublishedIndex } = await import('../workspaces/commitSharedIndex.mjs');
        const count = await syncPublishedIndex({ repo: cwd, base, commit });
        console.error(`shared index: realigned ${count} entries`);
      }
      return commit;
    }
    const patches = partial?.files ?? (patchFile ? [patchFile] : []);
    if (!messageFile || (!paths.length && !patches.length)) throw new Error('Provide a message file and exact paths or a patch');
    for (const name of paths) {
      if (name === '.project' || name.startsWith('.project/')) throw new Error('Never stage .project paths. Use exact repository-relative files outside .project');
      if (path.isAbsolute(name) || name.split(/[\\/]/).some((part) => part === '..')) throw new Error('Use exact repository-relative files outside .project');
      if (fs.existsSync(path.join(cwd, name)) && fs.lstatSync(path.join(cwd, name)).isDirectory()) throw new Error('Expand directories to exact files');
    }
    for (const key of ['user.name', 'user.email']) {
      if (!git('config', '--get', key)) throw new Error(`Missing Git ${key}`);
    }
    const ref = partial ? git('symbolic-ref', 'HEAD') : 'HEAD';
    const head = git('rev-parse', ref);
    if (partial && paths.length) {
      const tracked = gitAt(cwd, env)('ls-tree', '--name-only', '-z', head, '--', ...paths);
      for (const name of tracked.split('\0').filter(Boolean)) {
        if (fs.lstatSync(path.join(cwd, name), { throwIfNoEntry: false })) {
          throw new Error(`Refused whole-file entry for tracked file ${name}. Supply only your hunks by patch.`);
        }
      }
    }
    const authoredAt = laneBase ? git('rev-parse', '--verify', '--end-of-options', `${laneBase}^{commit}`) : head;
    const base = patches.length || partial ? authoredAt : head;
    git('read-tree', base);
    if (authoredAt !== head) {
      try {
        git('merge-base', '--is-ancestor', authoredAt, head);
      } catch (error) {
        if (error.status !== 1) throw error;
        throw new Error(`Packet base ${authoredAt} is not an ancestor of HEAD ${head}`);
      }
      const diff = gitAt(cwd, env);
      for (const name of paths) {
        const landed = hunkDiff(diff, name, authoredAt, head);
        const missing = /^deleted file mode /m.test(landed) && fs.lstatSync(path.join(cwd, name), { throwIfNoEntry: false })
          ? 'the checkout would restore a file deleted after the paths base'
          : missingHunk(landed, hunkDiff(diff, name, head));
        if (missing) throw new Error(`Stale checkout at ${name}:${missing}. Paths base ${authoredAt}, HEAD ${head}`);
      }
    }
    if (paths.length) git('add', '--', ...paths);
    for (const file of patches) {
      const flags = partial ? ['--recount', ...partial.flags] : [];
      git('apply', '--cached', '--check', ...flags, '--', file);
      git('apply', '--cached', ...flags, '--', file);
    }
    if (partial) gitAt(cwd, { ...env, GIT_LITERAL_PATHSPECS: '0' })('diff', '--cached', '--check', base, '--', '.', ':(exclude)patches/*.patch');
    else git('diff', '--cached', '--check', base);
    const committed = gitAt(cwd, env)('diff', '--cached', '--name-only', '--no-renames', '-z', base).split('\0').filter(Boolean);
    if (!committed.length) throw new Error('Refusing an empty commit');
    if (committed.some((name) => name === '.project' || name.startsWith('.project/'))) throw new Error('Never stage .project paths');
    if (partial && (partial.expected.size !== committed.length || committed.some(name => !partial.expected.has(name)))) {
      throw new Error('Unexpected paths in partial packet');
    }

    const packet = { base, tree: git('write-tree') };
    const { checkoutHoldFindings, settleCheckoutHolds } = await import('../workspaces/commitCheckoutHolds.mjs');
    const undone = checkoutHoldFindings({ repo: cwd, ...packet, paths: committed, merged });
    if (undone.length) throw new Error(`Landing would undo a landed change:\n${undone.join('\n')}`);
    const commitPacket = (base, tree) => gitAt(cwd, env)('commit-tree', tree, '-p', base, '-F', messageFile).trim();
    const candidate = commitPacket(packet.base, packet.tree);
    // The frozen candidate owns the packet from here. End ingress scratch
    // custody before admission can wait for another publisher.
    removeScratch();
    removeScratch = undefined;
    const { withCommittedCommitGate } = await import('../workspaces/commitGateBootstrap.mjs');
    let tooling;
    const revision = partial ? gitAt(fileURLToPath(new URL('../..', import.meta.url)), process.env)('rev-parse', 'HEAD').trim() : undefined;
    const result = await withCommittedCommitGate({ repo: cwd, ref, revision }, (loaded, verifyTooling, publication) => {
      tooling = loaded;
      return tooling.finalizeFrozenCommit({ repo: cwd, ref, candidate, label: partial ? 'commit-partial' : 'commitFromPrivateIndex', dry, queueFirst, verifyTooling, publication });
    }).catch(error => {
      if (partial) error.exitCode ??= COMMIT_GATE_EXIT.unavailable;
      throw error;
    });
    if (result.gate?.verdict === 'incomplete') {
      throw Object.assign(new Error(tooling.formatCommitGateIncomplete(result.gate)), { exitCode: tooling.COMMIT_GATE_EXIT.incomplete });
    }
    if (result.gate) throw new Error(tooling.formatCommitGateRefusal(result.gate));
    const { commit, tree } = result;
    if (partial) tooling.reportCommitGateCandidate(result, dry);
    if (dry) return commit;
    console.error(`Committed ${commit}`);
    settleCheckoutHolds({ repo: cwd, commit, paths: committed, merged });
    await reconcileExactTreeCheckout({ repo: cwd, commit }).catch(error => console.error(`ERROR HSTACK_COMMITTED_CHECKOUT_REPORT_FAILED ${commit}: ${error.message}`));
    updatePeerCheckouts(cwd);
    // The rolling HEAD typecheck covers the commit without waiting for its verdict (owner ruling 2026-11-15).
    try {
      if (partial && process.env.P03_COMMIT_KICK?.trim()) {
        const [command, ...args] = process.env.P03_COMMIT_KICK.trim().split(/\s+/);
        execFileSync(command, args, { cwd, stdio: 'inherit' });
      } else kickRollingChecks(cwd);
    } catch (error) {
      console.error(`rolling HEAD typecheck kick failed for ${commit}: ${error.message}`);
    }
    // Finish local reconciliation even if an optional resident notice stalls.
    if (supersession) {
      try {
        const primary = gitAt(cwd, process.env)('worktree', 'list', '--porcelain', '-z').split('\0', 1)[0].slice('worktree '.length);
        const { key, supersedePublishedExactRequest } = supersession;
        for (const requestId of new Set(supersedeExact)) {
          try {
            const state = await supersedePublishedExactRequest(primary, { requestId, key, tree, commit });
            console.error(`[exact-tree] request=${requestId} supersession=${state} commit=${commit}`);
          } catch (error) {
            console.error(`ERROR HSTACK_EXACT_SUPERSESSION_UNAVAILABLE ${commit} request=${requestId}: ${error.message}`);
          }
        }
      } catch (error) {
        console.error(`ERROR HSTACK_EXACT_SUPERSESSION_UNAVAILABLE ${commit}: ${error.message}`);
      }
    }
    return commit;
  } finally {
    removeScratch?.();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args[0] === '--reconcile-commit') {
    const [, revision, scratch] = args;
    if (args.length !== 3) throw new Error('Provide the landed commit and its private packet directory');
    const cwd = process.cwd();
    const env = { ...process.env, GIT_LITERAL_PATHSPECS: '1', GIT_INDEX_FILE: path.join(scratch, 'reconcile.index') };
    const commit = gitAt(cwd, env)('rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`).trim();
    const exactPreimage = process.env.P03_CP_EXACT_PREIMAGE === '1';
    await reconcilePublishedCheckout(cwd, env, commit, { exactTree: exactPreimage });
  } else if (args[0] === '--catch-up' && args.length === 1) {
    installCommitIndexExitSignals();
    const cwd = process.cwd();
    const { withCommittedCommitGate } = await import('../workspaces/commitGateBootstrap.mjs');
    const moved = await withCommittedCommitGate({ repo: cwd }, gate => gate.catchUpFromOrigin({ repo: cwd }));
    if (moved) kickRollingChecks(cwd);
  } else {
    const options = { paths: [], supersedeExact: [], merged: [] };
    const partial = args[0] === '--partial';
    if (partial) process.stdout.on('error', error => { if (error.code !== 'EPIPE') throw error; });
    else for (let i = 0; i < args.length; i += 1) {
      if (args[i] === '--message-file') options.messageFile = path.resolve(args[++i]);
      else if (args[i] === '--patch-file') options.patchFile = path.resolve(args[++i]);
      else if (args[i] === '--supersede-exact') options.supersedeExact.push(args[++i]);
      else if (args[i] === '--merged') options.merged.push(args[++i]);
      else if (args[i] === '--base') options.laneBase = args[++i];
      else if (args[i] === '--queue-first') options.queueFirst = true;
      else if (args[i] === '--dry' || args[i] === '--dry-run') options.dry = true;
      else if (args[i] === '--sync-commit') options.syncCommit = args[++i];
      else if (args[i] === '--') { options.paths = args.slice(i + 1); break; }
      else throw new Error('Usage: node scripts/git/commitFromPrivateIndex.mjs --message-file FILE [--base SHA] [--dry-run] [--queue-first] [--merged FILE] (--patch-file PATCH [--supersede-exact REQUEST] | -- <exact files>); recovery: --sync-commit SHA; follow origin: --catch-up');
    }
    installCommitIndexExitSignals();
    try {
      const commit = await commitFromPrivateIndex(partial ? partialOptions(args.slice(1)) : options);
      if (!partial) console.log(commit);
    } catch (error) {
      console.error(error.message);
      process.exitCode = error.exitCode ?? 1;
    }
  }
}
