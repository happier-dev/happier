import type { ActionExecuteResult } from './actionExecutionResult.js';
import type { ActionSpec } from './actionSpecs.js';

export type AccountAuthorityRetirementReceipt = Readonly<{ ok: true; result: Readonly<{ status: string }> }>;

/** A successful self-retirement can outlive its own authority, but never disclose Account data. */
export function projectKnownAccountAuthorityRetirementReceipt(
  spec: Pick<ActionSpec, 'accountAuthorityRetirementStatuses' | 'projectAccountAuthorityRetirementStatus' | 'outputSchema'>,
  execution: ActionExecuteResult,
): AccountAuthorityRetirementReceipt | null {
  if (!execution.ok || !spec.accountAuthorityRetirementStatuses?.length || !spec.outputSchema) return null;
  try {
    const parsed = spec.outputSchema.safeParse(execution.result);
    if (!parsed.success || !parsed.data || typeof parsed.data !== 'object') return null;
    const status = 'status' in parsed.data && typeof parsed.data.status === 'string'
      ? parsed.data.status : spec.projectAccountAuthorityRetirementStatus?.(parsed.data);
    return typeof status === 'string' && spec.accountAuthorityRetirementStatuses.includes(status)
      ? { ok: true, result: { status } }
      : null;
  } catch {
    return null;
  }
}
