import { BrowserCommandDispatchResultV1Schema, BrowserCommandV1Schema } from '@happier-dev/protocol/browser/control/v1';
import type { BrowserCommandDispatchErrorV1, BrowserCommandDispatchResultV1, BrowserCommandV1, BrowserDaemonViewV1, BrowserEventV1, ActionExecutorContext } from '@happier-dev/protocol';

import {
  browserCommandDispatchFailure,
  browserCommandScope,
  type BrowserDaemonControlBroker,
} from './types';
import type { MachineLiveStreamCaptureRegistry, MachineLiveStreamRegisteredCaptureSource } from '../../peer/mediation/stream/captureRegistry';
import type { BrowserAutomationDaemonService } from '../automation/service';
import type { SurfaceInputAdmissionFailure } from '../../surfaces/inputControl';
import type { createBrowserProfileCookieImporter } from '../profiles/importCookies';
import type { BrowserProfilePasskeyActivation } from '../profiles/passkeys';
import type { BrowserProfileLoginsImportResultV1 } from '@happier-dev/protocol/browser/profile/v1';
import type { BrowserExtensionService } from '../extensions/service';
import type { BrowserBridgeActionHandler } from '../extensionBridge/extensionBridgeActionHandler';
import { projectBrowserDaemonViews } from './viewDiscovery';
import type { BrowserProfileStore } from '../profiles/store';

type ImportPasskeys = (input: BrowserProfilePasskeyActivation & Readonly<{ principalAccountId?: string }>) => Promise<BrowserProfileLoginsImportResultV1>;

export type BrowserDaemonControlRoutes = Readonly<{
  admitSourceViewing?(target: Readonly<{ sourceId: string; streamFamily: string }>, context: Parameters<typeof browserCommandScope>[0]):
    Readonly<{ ok: true; source: MachineLiveStreamRegisteredCaptureSource }> | Readonly<{ ok: false; reasonCode: string }>;
  getCommandAccessFailure?(target: Parameters<BrowserDaemonControlBroker['getCommandAccessFailure']>[0], context?: Parameters<typeof browserCommandScope>[0]): ReturnType<BrowserDaemonControlBroker['getCommandAccessFailure']>;
  dispatchCommand(command: unknown, context?: NonNullable<Parameters<typeof browserCommandScope>[0]> & Pick<ActionExecutorContext, 'authority'>): Promise<BrowserCommandDispatchResultV1>;
  replaceProfile(command: Extract<BrowserCommandV1, { kind: 'openView' }>, context?: Parameters<typeof browserCommandScope>[0]): Promise<BrowserCommandDispatchResultV1>;
  listViews(browserSessionId: string, context?: Parameters<typeof browserCommandScope>[0]): readonly BrowserDaemonViewV1[];
  importCookies?: ReturnType<typeof createBrowserProfileCookieImporter>;
  importPasskeys?: ImportPasskeys;
  extensions?: BrowserExtensionService;
  profiles?: BrowserProfileStore;
  bridge?: BrowserBridgeActionHandler;
}>;

function readCommandId(input: unknown): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'unknown';
  const commandId = (input as Record<string, unknown>).commandId;
  const trimmedCommandId = typeof commandId === 'string' ? commandId.trim() : '';
  return trimmedCommandId.length > 0 ? trimmedCommandId : 'unknown';
}

/** The input owner's reason, in the same codes the Automation Actions use, with what helps next. */
function describeInputRefusal(errorCode: SurfaceInputAdmissionFailure): Pick<BrowserCommandDispatchErrorV1, 'code' | 'message'> {
  switch (errorCode) {
    case 'human_interrupted': return { code: 'human_interrupted', message: 'A person has control of this page. Ask them to hand it back.' };
    case 'observation_required': return { code: 'stale_navigation',
      message: 'A person had control of this page. Look at it again, for example with browser.automation.snapshot, then repeat the command.' };
    case 'busy': return { code: 'automation_busy', message: 'Another command is still running on this page.' };
    default: return { code: 'permission_denied', message: `Browser input controller refused the command: ${errorCode}.` };
  }
}

export function createBrowserDaemonControlRoutes(input: Readonly<{
  broker: Pick<BrowserDaemonControlBroker, 'dispatchCommand'> & Partial<Pick<BrowserDaemonControlBroker, 'listViews' | 'getCommandAccessFailure' | 'replaceProfile'>>;
  captureRegistry?: Pick<MachineLiveStreamCaptureRegistry, 'resolve'>;
  automation?: () => BrowserAutomationDaemonService | null;
  importCookies?: ReturnType<typeof createBrowserProfileCookieImporter>;
  importPasskeys?: ImportPasskeys;
  extensions?: BrowserExtensionService;
  profiles?: BrowserProfileStore;
  bridge?: BrowserBridgeActionHandler;
}>): BrowserDaemonControlRoutes {
  async function dispatchToBroker(command: BrowserCommandV1, context?: Parameters<BrowserDaemonControlRoutes['dispatchCommand']>[1]): Promise<BrowserCommandDispatchResultV1> {
    return input.broker.dispatchCommand(command, browserCommandScope(context));
  }

  return {
    admitSourceViewing(target, context) {
      const resolved = input.captureRegistry?.resolve(target);
      if (!resolved?.ok) return { ok: false, reasonCode: 'capture_source_unavailable' };
      const identity = resolved.source.browser;
      if (!identity) return { ok: false, reasonCode: 'capture_source_denied' };
      // Discovery already owns profile custody. A stream consumes that same answer.
      const visible = input.broker.listViews?.(identity.browserSessionId, browserCommandScope(context))
        .some(view => view.viewId === identity.viewId && view.sourceId === resolved.source.sourceId);
      return visible ? { ok: true, source: resolved.source } : { ok: false, reasonCode: 'capture_source_denied' };
    },
    getCommandAccessFailure: (target, context) => input.broker.getCommandAccessFailure?.(target, browserCommandScope(context)),
    ...(input.importCookies ? { importCookies: input.importCookies } : {}),
    ...(input.importPasskeys ? { importPasskeys: input.importPasskeys } : {}),
    ...(input.extensions ? { extensions: input.extensions } : {}),
    ...(input.profiles ? { profiles: input.profiles } : {}),
    ...(input.bridge ? { bridge: input.bridge } : {}),
    listViews(browserSessionId, context) {
      return projectBrowserDaemonViews(input.broker.listViews?.(browserSessionId, browserCommandScope(context)) ?? [], input.captureRegistry);
    },
    async replaceProfile(command, context) {
      return input.broker.replaceProfile?.(command, browserCommandScope(context))
        ?? browserCommandDispatchFailure({ commandId: command.commandId, code: 'unsupported_command',
          message: 'This Browser runtime cannot replace profiles.' });
    },
    async dispatchCommand(rawCommand, context) {
      const command = BrowserCommandV1Schema.safeParse(rawCommand);
      if (!command.success) {
        return browserCommandDispatchFailure({
          commandId: readCommandId(rawCommand),
          code: 'command_malformed',
          message: 'Browser command payload failed protocol validation.',
        });
      }
      if (context?.signal?.aborted) {
        return browserCommandDispatchFailure({ commandId: command.data.commandId,
          code: 'adapter_unavailable', message: 'Browser control request was cancelled.', completion: 'known' });
      }
      // Controller commands bypass native dispatch; admit profile custody before
      // either those effects or executeControlCommand changes input ownership.
      const scope = browserCommandScope(context);
      const accessFailure = input.broker.getCommandAccessFailure?.(command.data, scope);
      if (accessFailure) return accessFailure;

      if (command.data.kind === 'takeControl' || command.data.kind === 'handBack') {
        const fail = (code: 'permission_denied' | 'adapter_unavailable' | 'view_not_found', message: string) =>
          browserCommandDispatchFailure({ commandId: command.data.commandId, code, message });
        if (!context?.authority) return fail('permission_denied', 'Controller commands require authenticated authority.');
        const view = input.broker.listViews?.(command.data.browserSessionId, scope).find(candidate => candidate.viewId === command.data.viewId);
        if (!view) return fail('view_not_found', 'No registered Browser daemon adapter owns this view.');
        const automation = input.automation?.();
        if (!automation) return fail('adapter_unavailable', 'Browser automation runtime is unavailable.');
        if (automation.getInputControl(command.data).getObservationFailure(context.authority === 'present_user' ? 'human' : 'agent')) {
          return fail('permission_denied', 'Browser observation is unavailable.');
        }
        const events: BrowserEventV1[] = [];
        const unsubscribe = automation.subscribeBrowserEvents(event => {
          if (event.browserSessionId === view.browserSessionId && 'viewId' in event && event.viewId === view.viewId) events.push(event);
        });
        try {
          const authority = { browserSessionId: view.browserSessionId, viewId: view.viewId, authority: context.authority };
          if (command.data.kind === 'takeControl') await automation.recordHumanInput({ ...authority, viewerId: command.data.viewerId });
          else if (!(await automation.handBack(authority)).ok) return fail('adapter_unavailable', 'Browser input is still settling. Retry hand back.');
          return BrowserCommandDispatchResultV1Schema.parse({ v: 1, commandId: command.data.commandId,
            status: 'dispatched', adapterKind: view.adapterKind, events });
        } finally { unsubscribe(); }
      }

      if (command.data.kind === 'focusView' || ((context?.authority === 'present_user' || context?.authority === 'account_automation') && (
        command.data.kind === 'navigate' || command.data.kind === 'goBack' || command.data.kind === 'goForward'
        || command.data.kind === 'reload' || command.data.kind === 'stop' || command.data.kind === 'setViewport'
        || command.data.kind === 'setTarget'
      ))) {
        const automation = input.automation?.();
        if (automation) {
          const view = input.broker.listViews?.(command.data.browserSessionId, scope).find(candidate => candidate.viewId === command.data.viewId);
          if (!view) return browserCommandDispatchFailure({ commandId: command.data.commandId,
            code: 'view_not_found', message: 'No registered Browser daemon adapter owns this view.' });
          const events: BrowserEventV1[] = [];
          const unsubscribe = automation.subscribeBrowserEvents(event => {
            if (event.browserSessionId === view.browserSessionId && 'viewId' in event && event.viewId === view.viewId) events.push(event);
          });
          try {
            const execution = await automation.executeControlCommand(command.data,
              context?.authority === 'present_user' ? 'present_user' : 'account_automation',
              signal => dispatchToBroker(command.data, signal ? { ...context,
                signal: context?.signal ? AbortSignal.any([context.signal, signal]) : signal,
              } : context));
            if (!execution.ok) return browserCommandDispatchFailure({ commandId: command.data.commandId,
              ...describeInputRefusal(execution.errorCode) });
            const result = execution.value;
            return result.status === 'dispatched' ? { ...result, events: [...events, ...result.events] } : result;
          } finally { unsubscribe(); }
        }
        if (context?.authority === 'account_automation') return browserCommandDispatchFailure({ commandId: command.data.commandId,
          code: 'adapter_unavailable', message: 'Browser input controller is unavailable.' });
      }
      // Closing reads nothing from the page and is the only end of a delivered confidential entry's hold,
      // so an admitted close is never refused for withheld observation.
      if (command.data.kind !== 'closeView'
        && input.automation?.()?.getInputControl(command.data).getObservationFailure(context?.authority === 'present_user' ? 'human' : 'agent')) {
        return browserCommandDispatchFailure({ commandId: command.data.commandId,
          code: 'permission_denied', message: 'Browser observation is unavailable.' });
      }
      return dispatchToBroker(command.data, context);
    },
  };
}
