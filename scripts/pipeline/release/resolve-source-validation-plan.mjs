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
      cliOnlyHotfix: process.env.CLI_ONLY_HOTFIX === 'true',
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
 * @param {{cliOnlyHotfix?: boolean; changedPaths: string[]; workspaceUiChanged?: boolean; sharedOrUnknownInputsChanged?: boolean}} input
 */
export function resolvePreReleaseCheckPlan({
  changedPaths, cliOnlyHotfix = false, workspaceUiChanged = false, sharedOrUnknownInputsChanged = false,
}) {
  const packagedCliMatrix = CLI_BINARY_TARGETS
    // The Darwin signing job executes the native ARM64 archive.
    .filter(({ os, arch }) => !(cliOnlyHotfix && os === 'darwin' && arch === 'arm64'))
    .map(({ os, arch }) => {
      const target = `${os}-${arch}`;
      const runner = packagedCliRunners[target];
      if (!runner) throw new Error(`Packaged CLI CI has no runner for ${target}`);
      return { target, runner };
    });
  const common = changedPaths.some((path) =>
    /^(?:package\.json|(?:pnpm-lock|pnpm-workspace)\.yaml|yarn\.lock|\.node-version|\.github\/workflows\/tests\.yml)$/.test(path)
    || /^(?:\.github\/actions\/|scripts\/ci\/|scripts\/workspaces\/)/.test(path)
    || path === 'scripts/pipeline/release/resolve-source-validation-plan.mjs');
  return {
    packaged_cli_matrix: JSON.stringify({ include: packagedCliMatrix }),
    run_self_host_schtasks: common || changedPaths.some((path) =>
      /^(?:apps\/stack\/|scripts\/install\/|packages\/cli-common\/(?:native\/windows\/|src\/(?:service|process)\/))/.test(path)),
    run_packaged_cli: common || changedPaths.some((path) =>
      /^(?:apps\/cli\/|packages\/|scripts\/pipeline\/release\/|scripts\/install\/)/.test(path)),
    run_mobile_native: common || sharedOrUnknownInputsChanged || changedPaths.some((path) =>
      isNativeBuildInput(path)
      || (workspaceUiChanged && path.startsWith('packages/'))),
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
