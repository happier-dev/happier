import { existsSync } from 'node:fs';
import { basename } from 'node:path';

import { resolveInstalledFirstPartyComponentPaths } from '@happier-dev/cli-common/firstPartyRuntime';
import { commandExistsOnPath } from '@happier-dev/cli-common/process';

import { configuration } from '@/configuration';

import { resolveInvokerName } from './resolveInvokerName';

/**
 * How to start Happier from the terminal the person is looking at. A terminal that was open before the
 * installation doesn't have Happier on its PATH yet; there the installed command's full path works.
 */
export function resolveRunnableInvoker(): string {
  const name = resolveInvokerName() ?? 'happier';
  const installed = resolveInstalledFirstPartyComponentPaths({
    componentId: 'happier-cli', channel: configuration.publicReleaseRing, processEnv: process.env,
  }).shimPaths.filter(existsSync);
  // A dev or preview install has its own command name; `happier` may be another installation there.
  const command = installed.find((path) => basename(path) === name) ?? installed[0];
  if (!command) return name;
  return commandExistsOnPath(basename(command)) ? basename(command) : command;
}
