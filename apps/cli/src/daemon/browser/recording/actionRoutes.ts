import { BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions/specs/browser';
import type { RuntimeActionIdV1 } from '@happier-dev/protocol';

import { readContributorClientActionRefusal } from '@/session/actions/actionPrincipalAccount';
import type { BrowserRecordingCleanupOptions, BrowserRecordingRoutes } from './routes';
import type { RecordingStopContext } from '../../recording/service';
import type { RecordingOperationContext } from '../../recording/sessionMediaHost';

/**
 * BA-5: the non-attach `browser.recording.*` runtime-action route owner. The recording daemon
 * routes (`recording/routes.ts`) are fully service-backed (start/stop/cancel/status/listForView/
 * cleanupExpired); the runtime-action executor just never routed the non-attach ids. This owner
 * maps each runtime-action id onto the corresponding service-backed route method so the headless
 * agent + the UI can drive the full recording lifecycle through the single ActionExecutor front
 * door. `attachToComposer` is owned separately (it needs the composer/session-media attach sink),
 * so it is intentionally not handled here.
 */
export type BrowserRecordingActionRouteFailure = Readonly<{
  ok: false;
  errorCode: 'invalid_parameters';
  error: string;
}>;

export type BrowserRecordingActionRoutes = Readonly<{
  getRecordingStatus?: BrowserRecordingRoutes['getRecordingStatus'];
  dispatch(actionId: RuntimeActionIdV1, input: unknown, context?: RecordingOperationContext & RecordingStopContext
    & Parameters<typeof readContributorClientActionRefusal>[0], options?: BrowserRecordingCleanupOptions): Promise<unknown>;
}>;

const invalidParameters: BrowserRecordingActionRouteFailure = {
  ok: false,
  errorCode: 'invalid_parameters',
  error: 'invalid_parameters',
};

function parseInput(actionId: RuntimeActionIdV1, input: unknown): { ok: true; value: unknown } | { ok: false } {
  const schema = BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS[actionId as keyof typeof BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS];
  if (!schema) return { ok: false };
  const parsed = schema.safeParse(input ?? {});
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
}

export function createBrowserRecordingActionRoutes(input: Readonly<{
  routes: BrowserRecordingRoutes;
}>): BrowserRecordingActionRoutes {
  const { routes } = input;
  return {
    getRecordingStatus: routes.getRecordingStatus,
    async dispatch(actionId, rawInput, context, options) {
      const parsed = parseInput(actionId, rawInput);
      if (!parsed.ok) return invalidParameters;
      const value = parsed.value as never;
      switch (actionId) {
        case 'browser.recording.start':
          // This capture reads the page in the person's open desktop App.
          if (Reflect.get(parsed.value as object, 'captureKind') === 'nativeViewCapture') {
            const refusal = readContributorClientActionRefusal(context);
            if (refusal) return refusal;
          }
          return await routes.startRecording(value, context);
        case 'browser.recording.stop':
          return await routes.stopRecording(value, context);
        // `cancel` aborts an in-flight recording; `discard` disposes a finalized one. Both share the
        // cancel input contract (`DaemonBrowserRecordingCancelInputV1`) and the single terminal
        // disposal route owner, so they map to the same service-backed route.
        case 'browser.recording.cancel':
        case 'browser.recording.discard':
          return await routes.cancelRecording(value);
        case 'browser.recording.status':
          return await routes.getRecordingStatus(value);
        case 'browser.recording.listForView':
          return (await routes.listRecordingsForView(value)).filter(recording => options?.includeRecording?.(recording) ?? true);
        case 'browser.recording.cleanupExpired':
          return await routes.cleanupExpiredRecordings(value, options);
        default:
          return invalidParameters;
      }
    },
  };
}
