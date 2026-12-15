#!/usr/bin/env node
// @ts-check

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CLI_BINARY_TARGETS } from '../../../packages/cli-common/src/componentArtifacts/targets.ts';

/** @type {Record<string, string>} */
const packagedCliRunners = {
  'linux-x64': 'ubuntu-24.04',
  'linux-arm64': 'ubuntu-24.04-arm',
  'darwin-x64': 'macos-15-intel',
  'darwin-arm64': 'macos-15',
  'windows-x64': 'windows-2022',
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const output = resolvePreReleaseCheckPlan({
      eventName: process.env.EVENT_NAME ?? '',
      refName: process.env.REF_NAME ?? '',
      uiE2ePaths: JSON.parse(process.env.UI_E2E_PATHS_JSON || '[]'),
      changedPaths: JSON.parse(process.env.CHANGED_PATHS_JSON || '[]'),
      workspaceUiChanged: process.env.WORKSPACE_UI_CHANGED === 'true',
      sharedOrUnknownInputsChanged: process.env.SHARED_OR_UNKNOWN_INPUTS_CHANGED === 'true',
    });
    if (process.env.GITHUB_OUTPUT) {
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        `${Object.entries(output).map(([key, value]) => `${key}=${value}`).join('\n')}\n`,
        'utf8',
      );
    } else {
      process.stdout.write(`${JSON.stringify(output)}\n`);
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

/** Source CI owns selection; release callers keep their explicit selectors.
 * @param {{eventName: string; refName?: string; uiE2ePaths?: string[]; changedPaths: string[]; workspaceUiChanged?: boolean; sharedOrUnknownInputsChanged?: boolean}} input
 */
export function resolvePreReleaseCheckPlan({
  eventName, refName = '', changedPaths, uiE2ePaths = [], workspaceUiChanged = false, sharedOrUnknownInputsChanged = false,
}) {
  const hotfixPush = eventName === 'push' && refName.startsWith('hotfix/');
  /** @param {string} path */
  const isCliPath = (path) => path.startsWith('apps/cli/');
  const cliOnlyHotfix = hotfixPush && changedPaths.length > 0 && changedPaths.every(isCliPath);
  const packagedCliMatrix = CLI_BINARY_TARGETS
    // The Darwin signing job executes the native ARM64 archive.
    .filter(({ os, arch }) => !(cliOnlyHotfix && os === 'darwin' && arch === 'arm64'))
    .map(({ os, arch }) => {
      const target = `${os}-${arch}`;
      const runner = packagedCliRunners[target];
      if (!runner) throw new Error(`Packaged CLI CI has no runner for ${target}`);
      return { target, runner };
    });
  const common = eventName === 'schedule' || changedPaths.some((path) =>
    /^(?:package\.json|(?:pnpm-lock|pnpm-workspace)\.yaml|yarn\.lock|\.node-version|\.github\/workflows\/tests\.yml)$/.test(path)
    || /^(?:\.github\/actions\/|scripts\/ci\/|scripts\/workspaces\/)/.test(path)
    || path === 'scripts/pipeline/release/resolve-source-validation-plan.mjs');
  return {
    ui_e2e: uiE2ePaths.some((path) => !hotfixPush || !isCliPath(path)),
    packaged_cli_matrix: JSON.stringify({ include: packagedCliMatrix }),
    run_self_host_schtasks: common || changedPaths.some((path) =>
      /^(?:apps\/stack\/|scripts\/install\/|packages\/cli-common\/(?:native\/windows\/|src\/(?:service|process)\/))/.test(path)),
    run_packaged_cli: common || changedPaths.some((path) =>
      /^(?:apps\/cli\/|packages\/|scripts\/pipeline\/release\/|scripts\/install\/)/.test(path)),
    run_mobile_native: common || sharedOrUnknownInputsChanged || changedPaths.some((path) =>
      /^(?:apps\/ui\/(?!src-tauri\/)|scripts\/pipeline\/expo\/|scripts\/mobile\/)/.test(path)
      || (workspaceUiChanged && path.startsWith('packages/'))),
  };
}
