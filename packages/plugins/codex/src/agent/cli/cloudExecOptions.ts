export const CODEX_CLOUD_EXEC_FLAG = '--cloud';
export const CODEX_CLOUD_EXEC_ENVIRONMENT_FLAG = '--env';
export const CODEX_CLOUD_EXEC_FLAGS = [CODEX_CLOUD_EXEC_FLAG, CODEX_CLOUD_EXEC_ENVIRONMENT_FLAG] as const;

export function codexCloudExecHelpSupportsSavedEnvironments(help: string): boolean {
  const options = new Set(help.split('\n').flatMap(line => /^\s+(--[a-z-]+)(?=[\s=]|$)/.exec(line)?.[1] ?? []));
  return CODEX_CLOUD_EXEC_FLAGS.every(flag => options.has(flag));
}
