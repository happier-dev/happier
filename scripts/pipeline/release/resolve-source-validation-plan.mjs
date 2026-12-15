#!/usr/bin/env node
// @ts-check

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const output = resolvePreReleaseCheckPlan({
      eventName: process.env.EVENT_NAME ?? '',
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
 * @param {{eventName: string; changedPaths: string[]; workspaceUiChanged?: boolean; sharedOrUnknownInputsChanged?: boolean}} input
 */
export function resolvePreReleaseCheckPlan({ eventName, changedPaths, workspaceUiChanged = false, sharedOrUnknownInputsChanged = false }) {
  const common = eventName === 'schedule' || changedPaths.some((path) =>
    /^(?:package\.json|(?:pnpm-lock|pnpm-workspace)\.yaml|yarn\.lock|\.node-version|\.github\/workflows\/tests\.yml)$/.test(path)
    || /^(?:\.github\/actions\/|scripts\/ci\/|scripts\/workspaces\/)/.test(path)
    || path === 'scripts/pipeline/release/resolve-source-validation-plan.mjs');
  return {
    run_self_host_schtasks: common || changedPaths.some((path) =>
      /^(?:apps\/stack\/|scripts\/install\/|packages\/cli-common\/(?:native\/windows\/|src\/(?:service|process)\/))/.test(path)),
    run_packaged_cli: common || changedPaths.some((path) =>
      /^(?:apps\/cli\/|packages\/|scripts\/pipeline\/release\/|scripts\/install\/)/.test(path)),
    run_mobile_native: common || sharedOrUnknownInputsChanged || changedPaths.some((path) =>
      /^(?:apps\/ui\/(?!src-tauri\/)|scripts\/pipeline\/expo\/|scripts\/mobile\/)/.test(path)
      || (workspaceUiChanged && path.startsWith('packages/'))),
  };
}
