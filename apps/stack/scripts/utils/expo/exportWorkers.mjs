import { availableParallelism } from 'node:os';

// 2026-10-23 nl1 cold Metro exports with the installed serializer correction:
// 47 threads took 199,741 ms at 32,907,788 KiB whole-tree RSS; eight took
// 203,103 ms at 11,940,272 KiB RSS. More threads add memory and no useful speed.
const EXPORT_WORKERS = 8;

export function applyExpoExportMaxWorkersArgs(args, env) {
  const next = Array.isArray(args) ? [...args] : [];
  if (next[0] !== 'export') return next;
  if (next.some(arg => arg === '--max-workers' || (typeof arg === 'string' && arg.startsWith('--max-workers=')))) return next;
  // A named number wins; 0 leaves the choice to Metro.
  const named = String(env?.HAPPIER_STACK_EXPO_EXPORT_MAX_WORKERS ?? '').trim();
  const budget = Number(env?.GOMAXPROCS) || Infinity;
  const workers = named ? Math.floor(Number(named)) : Math.min(EXPORT_WORKERS, budget, availableParallelism());
  if (workers > 0) next.push('--max-workers', String(workers));
  return next;
}
