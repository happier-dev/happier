import { executionRunBackendFactory as claude, resolveIsolation as claudeResolveIsolation } from '@/backends/claude/executionRuns/executionRunBackendFactory';
import { executionRunBackendFactory as codex } from '@/backends/codex/executionRuns/executionRunBackendFactory';
import { executionRunBackendFactory as cursor } from '@/backends/cursor/executionRuns/executionRunBackendFactory';
import { executionRunBackendFactory as gemini } from '@/backends/gemini/executionRuns/executionRunBackendFactory';
import { executionRunBackendFactory as opencode } from '@/backends/opencode/executionRuns/executionRunBackendFactory';
import { executionRunBackendFactory as auggie } from '@/backends/auggie/executionRuns/executionRunBackendFactory';
import { executionRunBackendFactory as qwen } from '@/backends/qwen/executionRuns/executionRunBackendFactory';
import { executionRunBackendFactory as kilo } from '@/backends/kilo/executionRuns/executionRunBackendFactory';
import { executionRunBackendFactory as copilot } from '@/backends/copilot/executionRuns/executionRunBackendFactory';
import { executionRunBackendFactory as pi } from '@/backends/pi/executionRuns/executionRunBackendFactory';
import { executionRunBackendFactory as devin } from '@/backends/devin/executionRuns/executionRunBackendFactory';
import { agyAcpRuntimeSessionModelAdapter } from '@/backends/agy/acp/modelControls';
import { resolveAgyExecutionRunIsolation } from '@/backends/agy/executionRuns/resolveAgyExecutionRunIsolation';
import { createCatalogDefinedExecutionRunBackendFactory } from '@/agent/acp/catalog/createCatalogDefinedExecutionRunBackendFactory';

import { listNativeReviewEngineIds, resolveNativeReviewExecutionRunBackendFactory } from '@/agent/reviews/engines/nativeReviewEngines';
import type { BackendIsolationBundle, BackendIsolationRequest } from '@/runtime/isolation/types';
import type { ExecutionRunBackendFactory } from './executionRunBackendTypes';

export type ExecutionRunBackendDescriptor = Readonly<{
  factory: ExecutionRunBackendFactory;
  /** The backend's contribution to the run's isolation bundle: extra env and cleanup. */
  resolveIsolation?: (request: BackendIsolationRequest, baseBundle: BackendIsolationBundle) => BackendIsolationBundle;
}>;

const REGISTRY: Record<string, ExecutionRunBackendDescriptor> = {
  claude: { factory: claude, resolveIsolation: claudeResolveIsolation },
  codex: { factory: codex },
  cursor: { factory: cursor },
  gemini: { factory: gemini },
  opencode: { factory: opencode },
  auggie: { factory: auggie },
  qwen: { factory: qwen },
  kimi: { factory: createCatalogDefinedExecutionRunBackendFactory('kimi') },
  kilo: { factory: kilo },
  copilot: { factory: copilot },
  pi: { factory: pi },
  devin: { factory: devin },
  agy: {
    factory: createCatalogDefinedExecutionRunBackendFactory('agy', agyAcpRuntimeSessionModelAdapter),
    resolveIsolation: resolveAgyExecutionRunIsolation,
  },
  fx: { factory: createCatalogDefinedExecutionRunBackendFactory('fx') },
  droid: { factory: createCatalogDefinedExecutionRunBackendFactory('droid') },
  codebuddy: { factory: createCatalogDefinedExecutionRunBackendFactory('codebuddy') },
};

// Aliases: UI/agents may reference provider IDs that are distinct from the execution-run backend ID.
REGISTRY['claude-code'] = REGISTRY.claude;

for (const engineId of listNativeReviewEngineIds()) {
  const factory = resolveNativeReviewExecutionRunBackendFactory(engineId);
  if (factory) {
    REGISTRY[engineId] = { factory };
  }
}

export function resolveExecutionRunBackendDescriptor(backendId: string): ExecutionRunBackendDescriptor | null {
  const key = String(backendId ?? '').trim();
  if (!key) return null;
  return Object.prototype.hasOwnProperty.call(REGISTRY, key) ? REGISTRY[key]! : null;
}

export function resolveExecutionRunBackendFactory(backendId: string): ExecutionRunBackendFactory | null {
  return resolveExecutionRunBackendDescriptor(backendId)?.factory ?? null;
}

// Preferred name: matches plan terminology and makes call sites self-describing.
export function getExecutionRunBackendFactory(backendId: string): ExecutionRunBackendFactory | null {
  return resolveExecutionRunBackendFactory(backendId);
}

export function getExecutionRunBackendDescriptor(backendId: string): ExecutionRunBackendDescriptor | null {
  return resolveExecutionRunBackendDescriptor(backendId);
}
