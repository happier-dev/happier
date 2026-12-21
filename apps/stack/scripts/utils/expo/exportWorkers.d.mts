export function resolveExpoExportWorkers(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  options?: { interactive?: boolean },
): { explicit: boolean; workers: number | null };

export function applyExpoExportMaxWorkersArgs(args: readonly string[], env: NodeJS.ProcessEnv): string[];
