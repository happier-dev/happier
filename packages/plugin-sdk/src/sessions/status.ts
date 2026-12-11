import { SessionStatusActionResultV1ProtocolSchema as canonicalStatus } from '@happier-dev/protocol/sessions/control/contract';
import { classifyMachineWorkspaceCheckout, type ManagedWorkspaceTargetRequired, SessionAcceptedWorkspaceV1ProtocolSchema as canonicalAcceptedWorkspace, SessionAcceptedWorkspaceV2Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { SessionStatusActionResultV1 as ProtocolSessionStatusActionResultV1 } from '@happier-dev/protocol/sessions/control/contract';
import type { SessionAcceptedWorkspaceV1 as ProtocolSessionAcceptedWorkspaceV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { ProtocolComposableSchema } from '../protocol/protocolFacade.js';

/** Host-admitted source checkout proof, distinct from display metadata and worker custody. */
export type SessionAcceptedWorkspaceV1 = ProtocolSessionAcceptedWorkspaceV1;

/** A single-target status result is owned by the protocol status contract. */
export type SessionStatusActionResultV1 = ProtocolSessionStatusActionResultV1;

export const SessionAcceptedWorkspaceV1Schema: ProtocolComposableSchema<SessionAcceptedWorkspaceV1> = canonicalAcceptedWorkspace;
export const SessionStatusActionResultV1Schema: ProtocolComposableSchema<SessionStatusActionResultV1> = canonicalStatus;

/** Read an accepted status checkout for a Machine-only effect. */
export function readSessionAcceptedMachineWorkspace(value: unknown):
  | Readonly<{ kind: 'machine'; workspace: SessionAcceptedWorkspaceV1 }>
  | ManagedWorkspaceTargetRequired
  | Readonly<{ kind: 'unavailable' }> {
  const parsed = SessionAcceptedWorkspaceV2Schema.safeParse(value);
  if (!parsed.success) return { kind: 'unavailable' };
  const placement = classifyMachineWorkspaceCheckout(parsed.data.checkout);
  if (placement.kind !== 'machine') return placement;
  return { kind: 'machine', workspace: { ...parsed.data, checkout: placement.checkout } };
}
