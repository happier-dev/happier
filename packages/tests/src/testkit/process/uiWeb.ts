import { resolveUiWebMode } from './uiWebEnv';
import {
  resolveUiWebBaseUrlTimeoutMs,
  resolveUiWebMetroBeforeAllTimeoutMs,
  resolveUiWebMetroStatusTimeoutMs,
  resolveUiWebScriptFetchTotalTimeoutMs,
  startUiWebMetro,
} from './uiWebMetro';
import {
  resolveUiWebExportBeforeAllTimeoutMs,
  resolveUiWebExportBuildTimeoutMs,
  resolveUiWebExportRootDir,
  startExistingUiWebExport,
  startUiWebExport,
} from './uiWebExport';

export type { StartedUiWeb } from './uiWebTypes';

export {
  resolveUiWebBaseUrlTimeoutMs,
  resolveUiWebMetroStatusTimeoutMs,
  resolveUiWebScriptFetchTotalTimeoutMs,
  resolveUiWebExportBuildTimeoutMs,
  resolveUiWebExportRootDir,
  startExistingUiWebExport,
};

export function resolveUiWebBeforeAllTimeoutMs(env: NodeJS.ProcessEnv): number {
  if (resolveUiWebMode(env) === 'metro') {
    return resolveUiWebMetroBeforeAllTimeoutMs(env);
  }
  return resolveUiWebExportBeforeAllTimeoutMs(env);
}

export async function startUiWeb(params: {
  testDir: string;
  env: NodeJS.ProcessEnv;
  port?: number;
  skipWorkspacePrebuild?: boolean;
}) {
  if (resolveUiWebMode(params.env) === 'metro') {
    return await startUiWebMetro(params);
  }
  return await startUiWebExport(params);
}
