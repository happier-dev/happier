import type {
  SessionHandoffAgentBundleTransferPublication as ProtocolSessionHandoffAgentBundleTransferPublication,
} from '@happier-dev/protocol';

export type SessionHandoffAgentBundleTransferPublication =
  ProtocolSessionHandoffAgentBundleTransferPublication;

export function buildSessionHandoffAgentBundleTransferId(handoffId: string): string {
  return `session-handoff:${handoffId}:provider-bundle-file`;
}

export function buildSessionHandoffWorkspaceSeedTransferId(handoffId: string): string {
  return `session-handoff:${handoffId}:workspace-seed`;
}
