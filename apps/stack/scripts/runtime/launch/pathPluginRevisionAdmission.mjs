import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { PluginIdSchema } from '@happier-dev/protocol/plugins/plugin-id';
import { PluginGitCommitV1Schema } from '@happier-dev/protocol/plugins/source-spec';
import { listStackCliIdentities, resolveCliHomeDirForIdentity } from '../../utils/stack/cli_identities.mjs';
import { getCliHomeDirFromEnvOrDefault } from '../../utils/stack/dirs.mjs';
import { runCaptureResult } from '../../utils/proc/proc.mjs';
import { sourceBuildNodeArgs } from '../../utils/proc/sourceBuildNodeArgs.mjs';

const pinsKey = 'HAPPIER_STACK_PATH_PLUGIN_PINS';

async function readInstalledPathPlugins({ repoDir, stackBaseDir, env, signal }) {
  const cliHomeDir = getCliHomeDirFromEnvOrDefault({ stackBaseDir, env });
  const identities = await listStackCliIdentities({ cliHomeDir });
  const homes = (await Promise.all(identities.map(async identity => {
    const path = resolveCliHomeDirForIdentity({ cliHomeDir, identity });
    try { await stat(path); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    return { identity, path };
  }))).filter(Boolean);
  if (!homes.length) return [];

  const scriptPath = join(repoDir, 'apps/cli/scripts/readStackPathPluginRevisions.ts');
  const readerEnv = { ...env };
  delete readerEnv.TSX_TSCONFIG_PATH; // The source loader selects the CLI entry's compiler config.
  const result = await runCaptureResult(process.execPath, sourceBuildNodeArgs({ repoDir, scriptPath,
    args: [JSON.stringify(homes)] }), { cwd: repoDir, env: readerEnv, signal, ownedProcessGroup: true });
  signal.throwIfAborted();
  if (!result.ok) throw new Error('CLI registry reader failed');
  return JSON.parse(result.out);
}

function parsePins(value) {
  const pins = new Map();
  if (!value?.trim()) return pins;
  for (const entry of value.split(',')) {
    const [pluginId, revision, extra] = entry.trim().split('=');
    if (extra !== undefined || pins.has(pluginId) || !PluginIdSchema.safeParse(pluginId).success
      || !PluginGitCommitV1Schema.safeParse(revision).success) {
      throw Object.assign(new Error(`[reload] ${pinsKey} requires comma-separated plugin-id=full-commit entries`), {
        code: 'source_reload_path_plugin_pins_invalid', phase: 'path-plugin-revisions',
      });
    }
    pins.set(pluginId, revision);
  }
  return pins;
}

/** Decide once, on the host whose daemon will serve these installed generations. */
export async function admitPathPluginRevisions({ repoDir, stackBaseDir, cut, env, signal }, read = readInstalledPathPlugins) {
  const pins = parsePins(env[pinsKey]);
  let installs;
  try {
    installs = await read({ repoDir, stackBaseDir, env, signal });
  } catch (cause) {
    signal.throwIfAborted();
    throw Object.assign(new Error('[reload] cannot read the daemon host’s installed path plugin revisions', { cause }), {
      code: 'source_reload_path_plugin_inventory_unavailable', phase: 'path-plugin-revisions',
    });
  }
  const pathPlugins = installs.map(({ identity, pluginId, revision }) => ({
    identity, pluginId, revision, cut, pinned: revision != null && pins.get(pluginId) === revision,
  }));
  const pluginFailures = pathPlugins.filter(plugin => !plugin.pinned && (!plugin.revision || plugin.revision !== cut))
    .map(({ identity, pluginId, revision, cut }) => ({ pluginId, diagnostic: {
      code: revision ? 'path_plugin_revision_mismatch' : 'path_plugin_revision_unknown',
      message: `identity=${identity} revision=${revision ?? 'unknown'} cut=${cut ?? 'unknown'}`,
    } }));
  if (pluginFailures.length) {
    throw Object.assign(new Error(`[reload] path plugin revisions refuse READY. ${pluginFailures.map(({ pluginId, diagnostic }) =>
      `${pluginId} ${diagnostic.message}`).join(', ')}. Reinstall from the stack cut or pin the installed commit in ${pinsKey}.`), {
      code: 'source_reload_path_plugin_mismatch', phase: 'path-plugin-revisions', pluginFailures,
    });
  }
  return pathPlugins;
}
