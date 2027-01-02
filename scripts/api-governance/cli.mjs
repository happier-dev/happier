import { spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluginSdkPreparedScriptEnv } from '../workspaces/pluginSdkPreparedScriptEnv.mjs';

export function parseApiGovernanceCliArgs(args, cwd = process.cwd()) {
  let profileId;
  let packageRoot;
  let write = false;
  let check = false;
  let json = false;
  let sourcePrepared = false;
  let publishedVersion;
  let previousPublishedInventoryPath;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--profile') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--profile requires a value');
      profileId = value;
      index += 1;
      continue;
    }
    if (argument === '--package-root') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--package-root requires a value');
      packageRoot = resolve(cwd, value);
      index += 1;
      continue;
    }
    if (argument === '--write') {
      write = true;
      continue;
    }
    if (argument === '--check') {
      check = true;
      continue;
    }
    if (argument === '--json') {
      json = true;
      continue;
    }
    if (argument === '--source-prepared') {
      sourcePrepared = true;
      continue;
    }
    if (argument === '--published-version') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--published-version requires a value');
      publishedVersion = value;
      index += 1;
      continue;
    }
    if (argument === '--previous-published-inventory') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--previous-published-inventory requires a value');
      previousPublishedInventoryPath = resolve(cwd, value);
      index += 1;
      continue;
    }
    throw new Error(`Unknown API governance argument: ${argument}`);
  }
  if (profileId === undefined) throw new Error('--profile is required');
  if (write && check) throw new Error('--write and --check are mutually exclusive');
  if (previousPublishedInventoryPath !== undefined && publishedVersion === undefined) {
    throw new Error('--previous-published-inventory requires --published-version');
  }
  return Object.freeze({
    profileId,
    packageRoot,
    write,
    check,
    json,
    sourcePrepared,
    publishedVersion,
    previousPublishedInventoryPath,
  });
}

export async function main(args = process.argv.slice(2)) {
  const options = parseApiGovernanceCliArgs(args);
  // Start the declaration projection with the budget shared by the prepared
  // workspace and publication commands.
  const worker = fileURLToPath(new URL('./cliWorker.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [worker, JSON.stringify(options)], {
    env: pluginSdkPreparedScriptEnv(process.env),
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.signal ? 128 + constants.signals[result.signal] : result.status;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
