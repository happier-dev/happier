import type { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { openWithPlatform } from './openExternalUrl';

let execute: ReturnType<typeof createFrontDoorActionExecute> | null = null;
type ExternalUrlOptions = Readonly<{ signal?: AbortSignal; serverId?: string; expectedAccountId?: string }>;

/** Keep the Action's refusal when the calling surface presents its own outcome. */
export async function requestOpenExternalUrlResult(url: string, options?: ExternalUrlOptions): Promise<ActionExecuteResult> {
  if (execute === null) {
    const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    execute ??= createFrontDoorActionExecute();
  }
  return execute('links.openExternal', { url: url.trim() }, {
    surface: 'ui', actionCaller: { kind: 'host' },
    ...(options?.signal ? { signal: options.signal } : {}),
    ...(options?.serverId ? { serverId: options.serverId } : {}),
    ...(options?.expectedAccountId ? { expectedAccountId: options.expectedAccountId } : {}),
  });
}

/** Mail links use the platform handler. HTTP(S) links share Action policy with Agents. */
export async function requestOpenExternalUrl(
  url: string,
  options?: ExternalUrlOptions,
): Promise<boolean> {
  try {
    const normalized = url.trim();
    if (/^mailto:/i.test(normalized)) {
      options?.signal?.throwIfAborted();
      return await openWithPlatform(normalized);
    }
    const result = await requestOpenExternalUrlResult(normalized, options);
    if (!result.ok) {
      const { presentActionTurnedOffNoticeIfOff } = await import('@/sync/ops/actions/actionTurnedOffNotice');
      presentActionTurnedOffNoticeIfOff(result, 'links.openExternal');
    }
    return result.ok && typeof result.result === 'object' && result.result !== null
      && 'status' in result.result && result.result.status === 'opened';
  } catch {
    return false;
  }
}
