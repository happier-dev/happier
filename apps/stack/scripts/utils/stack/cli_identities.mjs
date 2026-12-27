import { readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { getCanonicalHomeDirFromEnv } from '../paths/canonical_home.mjs';

const IDENTITY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function parseCliIdentityOrThrow(raw) {
  const v = (raw ?? '').toString().trim();
  if (!v || v === 'default') return 'default';
  if (!IDENTITY_RE.test(v)) {
    throw new Error(
      `[stack] invalid --identity=${JSON.stringify(v)}. ` +
        `Expected: "default" or a short name matching ${IDENTITY_RE} (max 64 chars).`
    );
  }
  return v;
}

export function resolveCliHomeDirForIdentity({ cliHomeDir, identity }) {
  const id = parseCliIdentityOrThrow(identity);
  if (id === 'default') return cliHomeDir;

  // Keep identities adjacent to the stack's default cli home dir:
  //   <...>/<stack>/cli              (default)
  //   <...>/<stack>/cli-identities/<id>
  //
  // If the stack overrides cliHomeDir to a custom path, we keep the same layout
  // relative to that path's parent directory.
  const parentDir = dirname(cliHomeDir);
  // Passthrough commands export the selected home to nested stack commands.
  // Resolve those homes (or the identities directory itself) without re-scoping.
  const identitiesDir = basename(cliHomeDir) === 'cli-identities'
    ? cliHomeDir
    : basename(parentDir) === 'cli-identities'
      ? parentDir
      : join(parentDir, 'cli-identities');
  return join(identitiesDir, id);
}

/**
 * Named CLI identities of any Stack on a POSIX host share one UID-scoped V8
 * compile cache instead of filling one per identity Home. The env and directory
 * names predate non-QA Stacks; the CLI consumer still reads them.
 */
export function configureStackCliIdentitySharedFolders({ env, cliHomeDir, cliIdentity = env.HAPPIER_STACK_CLI_IDENTITY }) {
  const uid = process.getuid?.();
  const identity = String(cliIdentity ?? '').trim();
  delete env.HAPPIER_STACK_QA_CLI_COMPILE_CACHE_DIR;
  // Inherited from another identity's daemon; a folder somebody set stays.
  if (basename(env.HAPPIER_MANAGED_TOOLS_ROOT ?? '') === 'cli-identity-tools') delete env.HAPPIER_MANAGED_TOOLS_ROOT;
  if (process.platform === 'win32' || uid === undefined) return;
  if (!cliHomeDir || !identity || identity === 'default' || basename(cliHomeDir) !== identity
      || basename(dirname(cliHomeDir)) !== 'cli-identities') return;
  env.HAPPIER_STACK_QA_CLI_COMPILE_CACHE_DIR = join(
    getCanonicalHomeDirFromEnv(env), 'cache', `qa-node-compile-cache-${uid}`,
  );
  // The agents' tools take about 550 MB: one copy for all named identities of a Stack.
  env.HAPPIER_MANAGED_TOOLS_ROOT ??= join(dirname(dirname(cliHomeDir)), 'cli-identity-tools');
}

/** Identity homes survive runtime-state replacement; intent alone is not an inventory. */
export async function listStackCliIdentities({ cliHomeDir, runtimeState } = {}) {
  const identities = new Set(['default', ...Object.keys(runtimeState?.daemon?.desiredStateByIdentity ?? {})]);
  if (cliHomeDir) {
    let entries;
    try {
      entries = await readdir(join(dirname(cliHomeDir), 'cli-identities'), { withFileTypes: true });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      entries = [];
    }
    for (const entry of entries) {
      if (entry.isDirectory() && IDENTITY_RE.test(entry.name)) identities.add(entry.name);
    }
  }
  return [...identities];
}
