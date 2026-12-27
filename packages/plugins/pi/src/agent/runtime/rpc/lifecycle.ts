import { isRecord } from '@happier-dev/plugin-sdk';
import { parsePiVersionOutput } from './requestAuthCompatibility.js';

export type PiAgentEndBoundary = 'retrying' | 'final' | null;

export function supportsPiAgentSettled(version: string): boolean {
  const parsed = parsePiVersionOutput(version);
  // Pi added the RPC settlement event in 0.80.4.
  return parsed !== null && (parsed.major > 0 || parsed.minor > 80
    || (parsed.minor === 80 && (parsed.patch > 4 || (parsed.patch === 4 && parsed.prerelease === null))));
}

export function classifyPiAgentEndBoundary(
  record: unknown,
  opts: Readonly<{ supportsAgentSettled: boolean; piRetryableProviderFailure?: boolean }>,
): PiAgentEndBoundary {
  if (!isRecord(record)) return null;
  if (record.type === 'agent_settled') return 'final';
  if (record.type === 'auto_retry_end' && record.success === false) {
    return opts.supportsAgentSettled ? null : 'final';
  }
  if (record.type !== 'agent_end') return null;
  if (record.willRetry === true) return 'retrying';
  if (opts.supportsAgentSettled && Array.isArray(record.messages)) {
    const lastMessage: unknown = record.messages.at(-1);
    // A native attempt can end with an error before Pi checks for overflow.
    if (isRecord(lastMessage) && lastMessage.role === 'assistant' && lastMessage.stopReason === 'error') {
      return 'retrying';
    }
  }
  if (record.willRetry === false) return 'final';
  return opts.piRetryableProviderFailure === true ? 'retrying' : 'final';
}
