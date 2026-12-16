import type { ActionSpec } from './specs/definition.js';

/**
 * Whether the built-in External / Restricted profile asks before this Action: it can change something, or it reads
 * sensitive data. The router applies it and the Workflow editor names it, so both read this one fact.
 */
export function isActionHeldByExternalRestrictedV1(
  spec: Pick<ActionSpec, 'safety' | 'sideEffectClass' | 'approvalPolicy'>,
): boolean {
  return spec.safety === 'danger'
    || spec.sideEffectClass === 'write' || spec.sideEffectClass === 'external' || spec.sideEffectClass === 'danger'
    || spec.approvalPolicy?.agentDefault === 'egress';
}
