import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { BOARD_PATH, commitLane, defaultBoard } from '../board/postBoardEntry.mjs';
import { allocateRegisteredScratch } from '../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs';
import { commitGateScratchRoot, installCommitIndexExitSignals, registerCommitIndexScratch } from '../workspaces/commitGateScratch.mjs';
import { COMMIT_GATE_EXIT } from '../workspaces/commitGateStatus.mjs';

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

function textHunks(diff) {
  return [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\n]*\n(.*?)(?=^@@ |$(?![\s\S]))/gms)]
    .map(([, oldLine, oldCount, newLine, newCount, body]) => ({
      oldLine: Number(oldLine), oldCount: Number(oldCount ?? 1),
      newLine: Number(newLine), newCount: Number(newCount ?? 1), body,
      added: body.split('\n').filter((line) => line.startsWith('+')).map((line) => line.slice(1)),
      removed: body.split('\n').filter((line) => line.startsWith('-')).map((line) => line.slice(1)),
    }));
}

// Both diffs share HEAD as their reference: the right side of the landed diff
// is the left side of the checkout diff. Compare only those lines and modes.
function missingHunk(landed, checkout) {
  if (!landed || !checkout) return null;
  const mode = /^(?:new file|deleted file|old|new) mode |^Binary files .* differ$/m;
  if (mode.test(landed) && (mode.test(checkout) || /^Binary files .* differ$/m.test(landed))) {
    return 'file content or mode differs from the landed change';
  }
  const checkoutHunks = textHunks(checkout);
  for (const hunk of textHunks(landed)) {
    const missing = missingTextHunk(hunk, checkoutHunks);
    if (missing) return missing;
  }
  return null;
}

function missingTextHunk(hunk, checkoutHunks) {
  for (const edit of checkoutHunks) {
    const line = Math.max(hunk.newLine, edit.oldLine);
    if (hunk.newCount && edit.oldCount && line < Math.min(hunk.newLine + hunk.newCount, edit.oldLine + edit.oldCount)) {
      return `${line}: missing landed hunk`;
    }
    if (!hunk.newCount && coversDeletion(edit, hunk) && edit.added.some(line => hunk.removed.includes(line))) {
      return `${hunk.newLine}: restored text removed by the landed hunk`;
    }
  }
  return null;
}

const nonTextChange = /^(?:new file|deleted file|old|new) mode |^Binary files .* differ$/m;

function oldStart(hunk) {
  return hunk.oldLine - Number(hunk.oldCount > 0);
}

function coversDeletion(edit, deletion) {
  const start = oldStart(edit);
  return start <= deletion.newLine && deletion.newLine <= start + edit.oldCount;
}

// Translate a landed hunk only through disjoint working-tree edits. Then check
// the actual merge delta against those exact old coordinates and bytes.
function checkoutHunksMatch(landed, dirty, update) {
  const expected = [];
  for (const hunk of landed) {
    const start = oldStart(hunk);
    const end = start + hunk.oldCount;
    let offset = 0;
    let present = false;
    for (const edit of dirty) {
      const editStart = oldStart(edit);
      if (editStart === start && edit.oldCount === hunk.oldCount) {
        if (edit.body !== hunk.body) return false;
        present = true;
        break;
      }
      if (editStart + edit.oldCount <= start) {
        offset += edit.newCount - edit.oldCount;
      } else if (editStart >= end && editStart !== start) {
        break;
      } else {
        return false;
      }
    }
    if (!present) expected.push({ oldLine: hunk.oldLine + offset, body: hunk.body });
  }
  return update.length === expected.length && update.every((hunk, i) =>
    hunk.oldLine === expected[i].oldLine && hunk.body === expected[i].body);
}

// A clean three-way merge can still insert a draft twice. Compare only whole
// new blocks in disjoint insertions, not replacements or punctuation alone.
function duplicatesNewInsertion(dirty, update, readParent) {
  const insertions = dirty.filter(edit => !edit.oldCount).map(edit => '\n' + edit.body);
  if (!insertions.length) return false;
  let parent;
  for (const hunk of update) {
    if (hunk.oldCount || !insertions.some(body => body.includes('\n' + hunk.body))) continue;
    const block = hunk.added.join('\n');
    if (!/[\p{L}\p{N}]/u.test(Buffer.from(block, 'latin1').toString('utf8'))) continue;
    parent ??= '\n' + readParent() + '\n';
    if (!parent.includes('\n' + block + '\n')) return true;
  }
  return false;
}

async function reconcileCheckout(cwd, env, commit, { exactTree, patchPaths, renderedPaths } = {}) {
  // Load projection rules after the publication wait. A rolling compiler
  // that landed during the wait can depend on newly exported rules.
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

  const unresolved = [];
  const review = new Set();
  // SDK shards import shared types from the same render. Installing just the
  // clean half of a change can leave either side with dangling type names.
  const sdk = names.filter(isSdkActionDtoOutput);
  const groups = names.filter(name => !isSdkActionDtoOutput(name)).map(name => [name]);
  if (sdk.length) groups.push(sdk);
  for (const paths of groups) {
    const [name] = paths;
    const sdkProjection = paths === sdk;
    const scope = sdkProjection ? [`${SDK_ROOT}/src/actions`] : paths;
    const listPaths = output => output.split('\0').filter(item => item && (!sdkProjection || isSdkActionDtoOutput(item)));
    let before;
    let missingHunks = [];
    let missing;
    let dirty = '';
    let additions = [];
    const warn = (reason, detail, hunks = missingHunks, { genuineMissingAddition = false } = {}) => {
      const ranges = hunks.map(({ oldLine, oldCount, newLine, newCount }) => ({ oldLine, oldCount, newLine, newCount }));
      for (const affected of genuineMissingAddition ? additions : [name]) {
        unresolved.push({ name: affected, reason, count: hunks.length, hunks: ranges, detail, genuineMissingAddition, before });
        console.error(`WARNING HSTACK_COMMITTED_CHECKOUT_DRIFT ${JSON.stringify({ commit, path: affected, reason, hunks: ranges, detail })}`);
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
      // An explicit frozen tree can update a whole file when the live checkout
      // still has its exact pre-image and the shared index has the landed entry.
      const applyProvenUpdate = (update, target, pending = paths) => {
        if (listPaths(git('diff', ...diffOptions, '--name-only', '-z', commit, 'HEAD', '--', ...scope)).length || before !== snapshot()) {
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
        if (!pending.length) continue;
        const conflict = staged() || differing(parent, pending)[0];
        if (conflict) {
          warn('unproven-preimage', `Held SDK Action DTO projection with draft or staged changes in ${conflict}`);
          continue;
        }
        // Packet-supplied deletions still need the author's reconciliation.
        const held = !exactTree && pending.find(item => {
          const landed = diff(parent, commit, item);
          return /^deleted file mode /m.test(landed)
            || (!renderedPaths?.has(item) && textHunks(landed).some(hunk => !hunk.newCount));
        });
        if (held) {
          warn('unproven-deletion', `Held SDK Action DTO projection at deletion in ${held}`);
          if (patchPaths?.has(held)) review.add(held);
          continue;
        }
        additions = git('diff', ...diffOptions, '--name-only', '--diff-filter=A', '-z', parent, commit, '--', ...pending).split('\0').filter(Boolean);
        applyProvenUpdate(patch(parent, commit, ...pending), commit, pending);
        continue;
      }
      const checkout = diff(commit, before, name);
      if (!checkout) continue;
      const landed = diff(parent, commit, name);
      if (exactTree) {
        dirty = diff(parent, before, name);
        if (dirty || staged()) {
          warn('unproven-preimage', 'Checkout or staged content belongs to another change');
          continue;
        }
        if (/^new file mode /m.test(landed)) additions.push(name);
        applyProvenUpdate(patch(parent, commit, name), commit);
        continue;
      }
      const landedHunks = textHunks(landed);
      const deletions = landedHunks.filter(hunk => hunk.newCount === 0);
      const checkoutHunks = textHunks(checkout);
      missingHunks = landedHunks.filter(hunk => missingTextHunk(hunk, checkoutHunks));
      if (/^new file mode /m.test(landed) || missingHunks.some(hunk => hunk.newCount > 0)) additions.push(name);
      const remainingDeletions = deletions.filter(hunk => checkoutHunks.some(edit => coversDeletion(edit, hunk)));
      // Only a gate-rendered replacement can remove rows from an untouched
      // projection. Never infer ownership from a generated-looking filename.
      if (remainingDeletions.length && renderedPaths?.has(name) && !nonTextChange.test(landed)
        && !diff(parent, before, name) && !staged()) {
        applyProvenUpdate(patch(parent, commit, name), commit);
        continue;
      }
      // A reversal can remove text another lane still owns even if a previous
      // commit inadvertently made those bytes identical to the Git pre-image.
      if (/^deleted file mode /m.test(landed) || remainingDeletions.length) {
        warn('unproven-deletion', 'The checkout still has content at a landed deletion',
          [...new Set([...missingHunks, ...remainingDeletions])]);
        // A separate draft can hide the same missing addition as a clean
        // parent. Ask the patch owner without authorizing any checkout write.
        if (patchPaths?.has(name) && additions.length && !nonTextChange.test(landed)) {
          try {
            if (!staged() && fs.lstatSync(file).isFile() && matchesRawCheckout(name)) {
              review.add(name);
            }
          } catch (error) {
            console.error(`WARNING HSTACK_COMMITTED_CHECKOUT_REPORT_FAILED ${commit}: ${error.message}`);
          }
        }
        continue;
      }
      missing = missingHunk(landed, checkout);
      if (!missing) continue;
      dirty = diff(parent, before, name);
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
      // A three-way conflict leaves the patch unapplied. Include it in the
      // author's existing notice while preserving the competing draft.
      if (dirty && additions.length && patchPaths?.has(name)) review.add(name);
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
  const urgent = unresolved.filter(item => item.genuineMissingAddition);
  const localOnly = unresolved.filter(item => !item.genuineMissingAddition);
  if (localOnly.length) {
    try {
      const gitDir = gitAt(cwd, env)('rev-parse', '--path-format=absolute', '--git-common-dir').trim();
      const timestamp = new Date().toISOString();
      const lines = localOnly.map(({ name, reason, count, hunks, detail }) =>
        `${JSON.stringify({ timestamp, commit, path: name, reason, count, hunks, detail })}\n`).join('');
      fs.appendFileSync(path.join(gitDir, 'checkout-drift.jsonl'), lines, { mode: 0o600 });
    } catch (error) {
      console.error(`WARNING HSTACK_COMMITTED_CHECKOUT_DRIFT_LOG_FAILED ${commit}: ${error.message}`);
    }
  }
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
    if (!urgent.length && !lane) return;
    const recipients = !urgent.length ? lane : lane && lane !== 'P03 ORCH' ? `${lane}, P03 ORCH` : 'P03 ORCH';
    const stamp = execFileSync('date', ['-u', '+%Y-%m-%d %H:%M'], { encoding: 'utf8' }).trim();
    const board = path.join(cwd, BOARD_PATH);
    const entry = path.join(path.dirname(env.GIT_INDEX_FILE), 'checkout-drift.md');
    const files = urgent.map(({ name, reason, count }) =>
      `- ${JSON.stringify(name)} — ${count} missing hunk${count === 1 ? '' : 's'} (${reason})`);
    const subject = urgent.length ? 'URGENT — Shared checkout needs landed hunks' : 'ASK — Review held checkout changes';
    fs.writeFileSync(entry, [
      `### ${stamp} UTC — TOOLING-GATE-1207-C → ${recipients} — ${subject} from ${commit.slice(0, 11)}`,
      '',
      `Commit \`${commit}\` landed.`,
      ...(urgent.length ? [
        'The files below need reconciliation with the live checkout. Preserve the existing edits and apply only the landed hunks.',
        '',
        ...files,
      ] : []),
      ...(lane && review.size ? [
        '',
        `${lane}, reconcile your missing hunks in the live checkout and verify them against the landed commit.`,
        "A file that still matches the commit's parent is missing those changes.",
        'Preserve foreign edits and intentional origin-only reversals. Escalate conflicts without an owner to P03 ORCH.',
        '`--sync-commit` realigns only the shared index.',
        '',
        'For held plugin declarations, reconcile the daemon database contract with the local source using the bundled plugin generator before restarting.',
        '',
        ...[...review].map(name => `- ${JSON.stringify(name)}`),
      ] : []),
      '',
    ].join('\n'), { flag: 'wx', mode: 0o600 });
    const poster = fileURLToPath(new URL('../board/postBoardEntry.mjs', import.meta.url));
    const args = board === defaultBoard ? [entry] : [board, entry];
    execFileSync(process.execPath, [poster, ...args], { cwd, stdio: ['ignore', 'inherit', 'inherit'] });
  } catch (error) {
    console.error(`ERROR HSTACK_COMMITTED_CHECKOUT_REPORT_FAILED ${commit}: ${error.message}`);
  }
}

export async function reconcileExactTreeCheckout({ repo, commit }) {
  const temp = allocateRegisteredScratch('commit-scratch', commitGateScratchRoot(), 'happier-commit-');
  const removeScratch = registerCommitIndexScratch(temp);
  const env = { ...process.env, GIT_LITERAL_PATHSPECS: '1', GIT_INDEX_FILE: path.join(temp, 'index') };
  try {
    await reconcilePublishedCheckout(repo, env, commit, { exactTree: true });
  } finally {
    removeScratch();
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
  cwd = process.cwd(), paths = [], messageFile, patchFile, partial, syncCommit, dry = false, laneBase = process.env.P03_CP_PACKET_BASE,
}) {
  if (patchFile && paths.length) throw new Error('Use either --patch-file or working-tree paths');
  if (dry && syncCommit) throw new Error('--dry cannot be combined with --sync-commit');
  const temp = allocateRegisteredScratch('commit-scratch', commitGateScratchRoot(), 'happier-commit-');
  const removeScratch = registerCommitIndexScratch(temp);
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
    const commitPacket = (base, tree) => gitAt(cwd, env)('commit-tree', tree, '-p', base, '-F', messageFile).trim();
    const candidate = commitPacket(packet.base, packet.tree);
    // The gate consumes the candidate object. Reconciliation starts with an empty index.
    try {
      fs.unlinkSync(env.GIT_INDEX_FILE);
    } catch (error) {
      console.error(`WARNING HSTACK_COMMIT_SCRATCH_CLEANUP_FAILED: ${error.message}`);
    }
    const { withCommittedCommitGate } = await import('../workspaces/commitGateBootstrap.mjs');
    let tooling;
    const revision = partial ? gitAt(fileURLToPath(new URL('../..', import.meta.url)), process.env)('rev-parse', 'HEAD').trim() : undefined;
    const result = await withCommittedCommitGate({ repo: cwd, ref, revision }, (loaded, verifyTooling, publication) => {
      tooling = loaded;
      return tooling.finalizeFrozenCommit({ repo: cwd, ref, candidate, label: partial ? 'commit-partial' : 'commitFromPrivateIndex', dry, verifyTooling, publication });
    }).catch(error => {
      if (partial) error.exitCode ??= COMMIT_GATE_EXIT.unavailable;
      throw error;
    });
    if (result.gate?.verdict === 'incomplete') {
      throw Object.assign(new Error(tooling.formatCommitGateIncomplete(result.gate)), { exitCode: tooling.COMMIT_GATE_EXIT.incomplete });
    }
    if (result.gate) throw new Error(tooling.formatCommitGateRefusal(result.gate));
    const { commit } = result;
    if (partial) tooling.reportCommitGateCandidate(result, dry);
    if (dry) return commit;
    console.error(`Committed ${commit}`);
    await reconcilePublishedCheckout(cwd, env, commit, {
      exactTree: partial && process.env.P03_CP_EXACT_PREIMAGE === '1',
      patchPaths: patchFile ? new Set(committed) : undefined,
      renderedPaths: result.renderedPaths,
    }).catch(error => console.error(`ERROR HSTACK_COMMITTED_CHECKOUT_REPORT_FAILED ${commit}: ${error.message}`));
    // HEAD moved: the rolling HEAD typecheck (owner ruling 2026-11-15) covers this commit; it never waits.
    try {
      if (partial && process.env.P03_COMMIT_KICK?.trim()) {
        const [command, ...args] = process.env.P03_COMMIT_KICK.trim().split(/\s+/);
        execFileSync(command, args, { cwd, stdio: 'inherit' });
      } else {
        const { kickRollingHeadTypecheck } = await import('../workspaces/commitPackageTypecheck.mjs');
        console.error(kickRollingHeadTypecheck({ repo: cwd }));
      }
    } catch (error) {
      console.error(`rolling HEAD typecheck kick failed for ${commit}: ${error.message}`);
    }
    return commit;
  } finally {
    removeScratch();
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
  } else {
    const options = { paths: [] };
    const partial = args[0] === '--partial';
    if (partial) process.stdout.on('error', error => { if (error.code !== 'EPIPE') throw error; });
    else for (let i = 0; i < args.length; i += 1) {
      if (args[i] === '--message-file') options.messageFile = path.resolve(args[++i]);
      else if (args[i] === '--patch-file') options.patchFile = path.resolve(args[++i]);
      else if (args[i] === '--base') options.laneBase = args[++i];
      else if (args[i] === '--dry') options.dry = true;
      else if (args[i] === '--sync-commit') options.syncCommit = args[++i];
      else if (args[i] === '--') { options.paths = args.slice(i + 1); break; }
      else throw new Error('Usage: node scripts/git/commitFromPrivateIndex.mjs --message-file FILE [--base SHA] [--dry] (--patch-file PATCH | -- <exact files>); recovery: --sync-commit SHA');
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
