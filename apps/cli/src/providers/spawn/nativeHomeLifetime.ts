import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const retainedHomePrefix = 'provider-native-home-';
const ownershipFile = '.happier-provider-config.json';

/** Such a folder holds the Session's conversation and can't be rebuilt. */
export function isProviderNativeHome(path: string): boolean {
  return basename(path).startsWith(retainedHomePrefix);
}

type ProviderConfigOwnership = Readonly<{ agentId: string; generationRoot: string; configPaths: readonly string[] }>;

function retainedHomePath(materializationBaseDir: string, agentId: string, sessionId: string): string {
  const identity = createHash('sha256').update(JSON.stringify([agentId, sessionId])).digest('hex');
  return join(materializationBaseDir, `${retainedHomePrefix}${identity}`);
}

function linkDirectory(target: string, path: string): void {
  symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
}

function readConfigOwnership(home: string): ProviderConfigOwnership | null {
  try {
    // Private lifecycle metadata written here, never native input.
    return JSON.parse(readFileSync(join(home, ownershipFile), 'utf8')) as ProviderConfigOwnership;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

/** A native journal belongs to the Session, while its Provider config belongs to
 * one launch. The existing unique launch root is only an alias to this home. */
export function retainProviderNativeHome(input: Readonly<{
  generationRoot: string;
  materializationBaseDir: string;
  sessionId: string;
  agentId: string;
  configPaths: readonly string[];
}>): string {
  const home = retainedHomePath(input.materializationBaseDir, input.agentId, input.sessionId);
  // The home behind this name may have been deleted on the Storage page.
  if (!existsSync(home)) rmSync(home, { force: true });
  mkdirSync(home, { recursive: true, mode: 0o700 });
  rmSync(input.generationRoot, { recursive: true });
  linkDirectory(home, input.generationRoot);
  const previous = readConfigOwnership(home);
  const ownership: ProviderConfigOwnership = { agentId: input.agentId, generationRoot: input.generationRoot, configPaths: input.configPaths };
  // Publish ownership before changing config, so a preceding launch's delayed
  // release cannot remove this launch's replacement settings.
  const staging = join(home, `.provider-config-${basename(input.generationRoot)}.json`);
  writeFileSync(staging, JSON.stringify(ownership), { encoding: 'utf8', mode: 0o600 });
  renameSync(staging, join(home, ownershipFile));
  // Config is rebuilt from its declared source each generation. Clear the
  // predecessor's files, including credentials no longer in the new file list.
  for (const path of previous?.configPaths ?? []) rmSync(join(home, path), { recursive: true, force: true });
  return home;
}

/** A start in a terminal prepares its Provider before its Session has an id. Once
 * it has one, later preparations for that Session find the same home by it. */
export function nameProviderNativeHomeAfterSession(generationRoot: string, sessionId: string): void {
  const home = realpathSync(generationRoot);
  const ownership = basename(home).startsWith(retainedHomePrefix) ? readConfigOwnership(home) : null;
  if (!ownership) return;
  const named = retainedHomePath(dirname(home), ownership.agentId, sessionId);
  if (!existsSync(named)) linkDirectory(home, named);
}

/** Called by the same cleanup owner in both parent and handed-off child. */
export function cleanupRetainedProviderNativeHome(generationRoot: string, realRoot: string): boolean {
  if (!basename(realRoot).startsWith(retainedHomePrefix)) return false;
  const markerPath = join(realRoot, ownershipFile);
  const ownership = readConfigOwnership(realRoot);
  if (ownership?.generationRoot === generationRoot) {
    for (const path of ownership.configPaths) rmSync(join(realRoot, path), { recursive: true, force: true });
    rmSync(markerPath, { force: true });
  }
  // Removing the generation alias never traverses into the native home.
  rmSync(generationRoot, { recursive: true, force: true });
  return true;
}
