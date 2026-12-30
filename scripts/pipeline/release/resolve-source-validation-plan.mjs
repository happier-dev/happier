#!/usr/bin/env node
// @ts-check

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isNativeBuildInput } from '../expo/native-build-cache-inputs.mjs';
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
      devPush: process.env.DEV_PUSH === 'true',
      cliOnlyHotfix: process.env.CLI_ONLY_HOTFIX === 'true',
      pullRequest: process.env.PULL_REQUEST === 'true',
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
 * @param {{cliOnlyHotfix?: boolean; pullRequest?: boolean; devPush?: boolean; changedPaths: string[]; workspaceUiChanged?: boolean; sharedOrUnknownInputsChanged?: boolean}} input
 */
export function resolvePreReleaseCheckPlan({
  changedPaths, devPush = false, cliOnlyHotfix = false, pullRequest = false, workspaceUiChanged = false, sharedOrUnknownInputsChanged = false,
}) {
  const common = changedPaths.some((path) =>
    /^(?:package\.json|(?:pnpm-lock|pnpm-workspace)\.yaml|yarn\.lock|\.node-version|\.github\/workflows\/tests\.yml)$/.test(path)
    || /^(?:\.github\/actions\/|scripts\/ci\/|scripts\/workspaces\/)/.test(path)
    || path === 'scripts/pipeline/release/resolve-source-validation-plan.mjs');
  // What the package contains can differ per platform only through these. Other pull requests prove it on Linux;
  // the dev push adds Windows and Linux arm64, and the release both Macs.
  const packagingChanged = common || changedPaths.some((path) =>
    /^(?:scripts\/(?:pipeline\/release|install)\/|apps\/cli\/(?:scripts|bin|tools)\/|packages\/cli-common\/)/.test(path)
    || /^(?:apps\/cli|packages\/[^/]+)\/package\.json$/.test(path)
    || /windows|win32|darwin|macos/i.test(path));
  const packagedCliMatrix = CLI_BINARY_TARGETS
    .filter(({ os, arch }) => !pullRequest || packagingChanged || (os === 'linux' && arch === 'x64'))
    // Signing smoke runs both Darwin archives (Intel via Rosetta). CLI hotfixes
    // also keep a separate run on real Intel hardware.
    .filter(({ os, arch }) => os !== 'darwin' || (!devPush && (!cliOnlyHotfix || arch === 'x64')))
    .map(({ os, arch }) => {
      const target = `${os}-${arch}`;
      const runner = packagedCliRunners[target];
      if (!runner) throw new Error(`Packaged CLI CI has no runner for ${target}`);
      return { target, runner };
    });
  const mobileRunners = { android: 'ubuntu-24.04', ios: 'xcode-27' };
  const sharedNativeInputs = common || sharedOrUnknownInputsChanged
    || (workspaceUiChanged && changedPaths.some((path) => path.startsWith('packages/')));
  const mobileNativeMatrix = Object.entries(mobileRunners)
    .filter(([platform]) => sharedNativeInputs || changedPaths.some((path) =>
      isNativeBuildInput(path, devPush ? platform : undefined)))
    .map(([platform, runner]) => ({ platform, runner }));
  return {
    packaged_cli_matrix: JSON.stringify({ include: packagedCliMatrix }),
    run_self_host_schtasks: common || changedPaths.some((path) =>
      /^(?:apps\/stack\/|scripts\/install\/|packages\/cli-common\/(?:native\/windows\/|src\/(?:service|process)\/))/.test(path)),
    run_packaged_cli: common || changedPaths.some((path) =>
      /^(?:apps\/cli\/|packages\/|scripts\/pipeline\/release\/|scripts\/install\/)/.test(path)),
    run_mobile_native: mobileNativeMatrix.length > 0,
    mobile_native_matrix: JSON.stringify({ include: mobileNativeMatrix }),
  };
}

/**
 * Ordinary push suites use the workspace closure and keep both cross-product
 * harnesses for source changes. Explicit release-suite selection is independent.
 * @param {{ui: boolean; cli: boolean; server: boolean; stack: boolean; sharedPackages: boolean}} impacts
 * @param {boolean} sourceChanged
 */
export function resolveOrdinaryAffectedLaneSelections(impacts, sourceChanged) {
  return {
    selected: {
      run_ui: impacts.ui,
      run_cli: impacts.cli,
      run_server: impacts.server,
      run_stack: impacts.stack,
      run_shared_packages: impacts.sharedPackages,
      run_typecheck: sourceChanged,
      run_e2e_core: sourceChanged,
    },
    runUiE2e: sourceChanged,
  };
}
