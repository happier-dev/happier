import { isRecord } from '@happier-dev/plugin-sdk';
import { parsePiVersionOutput } from './requestAuthCompatibility.js';

export type PiAgentEndBoundary = 'retrying' | 'final' | null;

export function supportsPiAgentSettled(version: string): boolean {
  const parsed = parsePiVersionOutput(version);
  // Pi added the RPC settlement event in 0.80.4.
  return parsed !== null && (parsed.major > 0 || parsed.minor > 80
    || (parsed.minor === 80 && (parsed.patch > 4 || (parsed.patch === 4 && parsed.prerelease === null))));
}

export function supportsPiExtensionCommandStartHook(version: string): boolean {
  const parsed = parsePiVersionOutput(version);
  // Pi 1.2.0 added before_agent_start for turns started by extensions.
  return parsed !== null && (parsed.major > 1 || (parsed.major === 1 && (parsed.minor > 2
    || (parsed.minor === 2 && (parsed.patch > 0 || parsed.prerelease === null)))));
}

export function supportsPiUserMessageTemplateExpansion(version: string): boolean {
  const parsed = parsePiVersionOutput(version);
  // Pi 0.84.2 added expandPromptTemplates to the extension sendUserMessage API.
  return parsed !== null && (parsed.major > 0 || parsed.minor > 84
    || (parsed.minor === 84 && (parsed.patch > 2 || (parsed.patch === 2 && parsed.prerelease === null))));
}

export function readLeadingPiExtensionCommandName(prompt: string): string | null {
  if (!prompt.startsWith('/')) return null;
  const spaceIndex = prompt.indexOf(' ');
  const name = spaceIndex === -1 ? prompt.slice(1) : prompt.slice(1, spaceIndex);
  return name.length > 0 ? name : null;
}

export function readPiAgentEndStopReason(record: Readonly<Record<string, unknown>>): unknown {
  if (record.type !== 'agent_end' || !Array.isArray(record.messages)) return undefined;
  const lastMessage: unknown = record.messages.at(-1);
  return isRecord(lastMessage) && lastMessage.role === 'assistant' ? lastMessage.stopReason : undefined;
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
  const stopReason = readPiAgentEndStopReason(record);
  // Pi may compact or continue after the native attempt ends.
  if (opts.supportsAgentSettled && (stopReason === 'error' || stopReason === 'length')) return 'retrying';
  if (record.willRetry === false) return 'final';
  return opts.piRetryableProviderFailure === true ? 'retrying' : 'final';
}
