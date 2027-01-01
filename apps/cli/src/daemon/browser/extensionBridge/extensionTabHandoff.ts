import type { ActionExecutorContext } from '@happier-dev/protocol';
import { SessionAuthoringOpenResultV1Schema } from '@happier-dev/protocol/plugins/ui';
import type { createClientActionReverseDispatcher } from '../../../session/actions/clientActionReverseDispatch';
import { captureBrowserContext } from './captureBrowserContext';
import { redactExtensionBridgeCapturePayload } from './extensionBridgeBrokerAdapter';
import type { ExtensionCdpControlTransport } from './extensionCdpControlTransport';

export function createExtensionTabHandoff(input: Readonly<{
  machineId: string;
  context: ActionExecutorContext;
  dispatch: ReturnType<typeof createClientActionReverseDispatcher>;
}>): Parameters<ExtensionCdpControlTransport['setTabHandoff']>[0] {
  return async ({ connectionId, tabId, sessionId, title, url }) => {
    if (!input.context.runtimeAccountId) {
      return { ok: false, errorCode: 'permission_denied', error: 'The Browser connection has no Machine custodian.' };
    }
    const outcome = await input.dispatch({
      actionId: 'session.authoring.open',
      input: {
        browserTab: { connectionId, tabId, machineId: input.machineId },
        browserContext: captureBrowserContext(redactExtensionBridgeCapturePayload({
          mode: 'tab', destination: 'active_session', payload: {},
          ...(title === undefined ? {} : { title }), ...(url === undefined ? {} : { url }),
        }), { includeTabHandoffReference: true }),
        ...(sessionId ? { sessionId } : {}),
      },
      context: input.context,
    });
    if (!outcome.ok) return { ok: false, errorCode: outcome.errorCode, error: outcome.error };
    const parsed = SessionAuthoringOpenResultV1Schema.parse(outcome.result);
    if (parsed.kind === 'browser_tab_handoff_opened') return { ok: true };
    const errorCode = 'reason' in parsed ? parsed.reason : 'invalid_action_output';
    return { ok: false, errorCode, error: 'Open Happier on this computer and try again.' };
  };
}
