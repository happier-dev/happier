import type {
  AgentConnectedAccountResumeReachabilityInputV1,
  AgentConnectedAccountResumeReachabilityResultV1,
} from './connectedAccountContinuity.js';

type NativeInspection = NonNullable<AgentConnectedAccountResumeReachabilityInputV1['nativeInspection']>;
type NativeCommand = Parameters<NativeInspection['withDeclaredJsonRpcClient']>[0];

export function createAcpSessionLoadResumeReachabilityProbe(
  command: NativeCommand | ((inspection: NativeInspection) => Promise<NativeCommand>),
  reasons: Readonly<{ inspectionUnavailable: string; unreachable: string }>,
): (input: AgentConnectedAccountResumeReachabilityInputV1) => Promise<AgentConnectedAccountResumeReachabilityResultV1> {
  return async ({ vendorResumeId, nativeInspection }) => {
    if (!vendorResumeId) return { ok: false, reason: 'vendor_resume_id_missing' };
    if (!nativeInspection) return { ok: false, reason: reasons.inspectionUnavailable };
    try {
      const selectedCommand = typeof command === 'function' ? await command(nativeInspection) : command;
      await nativeInspection.withDeclaredJsonRpcClient(selectedCommand, async client => {
        await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
        await client.request('session/load', { sessionId: vendorResumeId, cwd: nativeInspection.cwd, mcpServers: [] });
      });
      return { ok: true, proof: 'native_session' };
    } catch {
      return { ok: false, reason: reasons.unreachable };
    }
  };
}
