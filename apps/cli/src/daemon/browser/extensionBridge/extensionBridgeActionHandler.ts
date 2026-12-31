import { isDeepStrictEqual } from 'node:util';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { BrowserBridgeActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import {
  BrowserBridgeAttachTabInputV1Schema,
  BrowserBridgeCaptureToTargetInputV1Schema,
  BrowserBridgeDetachAllInputV1Schema,
  BrowserBridgeInstallHostInputV1Schema,
  BrowserBridgeRemoveHostInputV1Schema,
  BrowserBridgeStatusInputV1Schema,
  BrowserBridgeStatusResultV1Schema,
  type BrowserBridgeStatusResultV1,
} from '@happier-dev/protocol/actions/browserBridgeActions';
import {
  evaluateUserBrowserExtensionPolicyV1,
} from '@happier-dev/protocol/browser/policy/v1';

import type { AdmittedSessionBrowserPolicyV1 } from '@happier-dev/protocol/sessions/access/sessionBrowserAccessV1';

import { browserCommandScope, type BrowserCommandScope } from '../control/types';
import type { BrowserDaemonFeatureGate } from '../featureGate';
import {
  admitExtensionAttachment,
  redactExtensionBridgeCapturePayload,
  type ExtensionBridgeControlAdapter,
} from './extensionBridgeBrokerAdapter';
import {
  checkExtensionBridgeCustodyAccess,
  ExtensionBridgeTransportError,
  type ExtensionBridgeCapturePayload,
  type ExtensionCdpControlTransport,
} from './extensionCdpControlTransport';
import {
  hasNativeHostRegistration,
  installNativeHostManifests,
  resolveDefaultNativeHostExecutablePath,
  resolveDefaultNativeHostExtensionIds,
  SUPPORTED_NATIVE_HOST_BROWSERS,
  uninstallNativeHostManifests,
  type NativeHostPlatform,
  type SupportedNativeHostBrowser,
} from './installNativeHost';

const SUPPORTED_BROWSER_SET = new Set<string>(SUPPORTED_NATIVE_HOST_BROWSERS);

export type BrowserBridgeActionHandler = Readonly<{
  execute(
    actionId: BrowserBridgeActionIdV1,
    input: unknown,
    context?: Parameters<typeof browserCommandScope>[0],
  ): Promise<unknown>;
  watchStatus(
    input: Readonly<{ known: BrowserBridgeStatusResultV1; browserSessionId?: string }>,
    context: Parameters<typeof browserCommandScope>[0],
  ): Promise<BrowserBridgeStatusResultV1 | ActionExecuteFailure>;
  dispose(): void;
}>;

export type CreateExtensionBridgeActionHandlerInput = Readonly<{
  bridge: ExtensionCdpControlTransport;
  custodianAccountId?: string;
  adapter?: Pick<ExtensionBridgeControlAdapter, 'listViews'>;
  hostExecutablePath?: string;
  defaultExtensionIds?: readonly string[];
  installHost?: typeof installNativeHostManifests;
  homeDir?: string;
  platform?: NativeHostPlatform;
  readWindowsRegistryKey?: (registryKey: string) => Promise<string | null>;
  processEnv?: NodeJS.ProcessEnv;
  featureGate?: Pick<BrowserDaemonFeatureGate, 'isEnabled'>;
  readSessionBrowserPolicy?: (sessionId: string, signal?: AbortSignal) => Promise<AdmittedSessionBrowserPolicyV1 | null>;
  onCaptureAccepted?: (
    capture: ExtensionBridgeCapturePayload & Readonly<{ redacted: true }>,
    scope?: BrowserCommandScope,
  ) => Promise<ActionExecuteFailure | void> | ActionExecuteFailure | void;
}>;

export function createExtensionBridgeActionHandler(
  options: CreateExtensionBridgeActionHandlerInput,
): BrowserBridgeActionHandler {
  const installHost = options.installHost ?? installNativeHostManifests;
  const lifecycle = new AbortController();

  function admitCapture(scope?: BrowserCommandScope):
    | Readonly<{ allowed: true }>
    | Readonly<{ allowed: false; code: 'runtime_action_disabled' | 'permission_denied'; message: string }> {
    if (options.featureGate && !options.featureGate.isEnabled('browser.context')) {
      return {
        allowed: false,
        code: 'runtime_action_disabled',
        message: 'Sending pages to Happier is turned off.',
      };
    }
    if (!scope?.sessionBrowserPolicy) return { allowed: true };
    const policyDecision = evaluateUserBrowserExtensionPolicyV1(scope.sessionBrowserPolicy.userBrowserExtension, 'capture');
    if (!policyDecision.allowed) {
      return {
        allowed: false,
        code: 'permission_denied',
        message: policyDecision.message,
      };
    }
    return { allowed: true };
  }

  const unsubscribeCaptures = options.onCaptureAccepted
    ? options.bridge.subscribeCaptures(async (rawCapture) => {
        const admission = admitCapture();
        if (!admission.allowed) {
          throw new ExtensionBridgeTransportError(admission.code, admission.message);
        }
        const redactedCapture = redactExtensionBridgeCapturePayload(rawCapture);
        return options.onCaptureAccepted!(redactedCapture);
      })
    : null;

  function checkCustody(context?: Parameters<typeof browserCommandScope>[0]) {
    const scope = browserCommandScope(context);
    return {
      scope,
      decision: checkExtensionBridgeCustodyAccess({
        custodianAccountId: options.custodianAccountId,
        scope,
      }),
    };
  }

  function readSessionPolicy(scope: BrowserCommandScope, sessionId?: string) {
    const admitted = scope.sessionBrowserPolicy;
    if (admitted && sessionId && admitted.sessionId !== sessionId) {
      throw new ExtensionBridgeTransportError('permission_denied', 'Browser policy is admitted for a different Session.');
    }
    if (admitted || !sessionId) return admitted;
    return options.readSessionBrowserPolicy?.(sessionId, scope.signal);
  }

  async function readStatusPolicy(scope: BrowserCommandScope, browserSessionId?: string): Promise<
    ActionExecuteFailure | Readonly<{ ok: true; policy: AdmittedSessionBrowserPolicyV1['userBrowserExtension'] }>
  > {
    try {
      return { ok: true, policy: (await readSessionPolicy(scope, browserSessionId))?.userBrowserExtension };
    } catch (error) {
      if (error instanceof ExtensionBridgeTransportError && error.code === 'permission_denied') {
        return { ok: false, errorCode: error.code, error: error.message };
      }
      throw error;
    }
  }

  async function readStatus(policy: AdmittedSessionBrowserPolicyV1['userBrowserExtension']): Promise<BrowserBridgeStatusResultV1> {
    const registered = policy === 'deny' || options.bridge.isConnected() || await hasNativeHostRegistration(options);
    const status = policy === 'deny' ? 'policy_disabled' : options.bridge.isConnected() ? 'connected'
      : registered ? 'disconnected' : 'not_installed';
    const browserName = status === 'connected' ? options.bridge.readBrowserName() : undefined;
    const groups = status === 'connected' ? options.bridge.readTabGroups() : [];
    return BrowserBridgeStatusResultV1Schema.parse({
      status,
      supportsCdpAutomation: options.bridge.supportsCdpAutomation()
        && evaluateUserBrowserExtensionPolicyV1(policy, 'attach').allowed,
      ...(browserName ? { browserName } : {}),
      attachedTabCount: options.bridge.readAttachedTabCount(),
      ...(groups.length ? { groups } : {}),
    });
  }

  return {
    async watchStatus({ known, browserSessionId }, context) {
      const { scope, decision } = checkCustody(context);
      if (!decision.allowed) return { ok: false, errorCode: decision.code, error: decision.message };
      const signal = scope.signal ? AbortSignal.any([scope.signal, lifecycle.signal]) : lifecycle.signal;
      const admission = await readStatusPolicy({ ...scope, signal }, browserSessionId);
      if (!admission.ok) return admission;
      const { policy } = admission;
      signal.throwIfAborted();
      return new Promise<BrowserBridgeStatusResultV1>((resolve, reject) => {
        const unsubscribe = options.bridge.subscribeConnection(checkForChange);
        function stop() {
          unsubscribe();
          signal.removeEventListener('abort', onAbort);
        }
        function onAbort() { stop(); reject(signal.reason); }
        async function checkForChange() {
          try {
            const status = await readStatus(policy);
            if (isDeepStrictEqual(known, status)) return;
            stop();
            resolve(status);
          } catch (error) {
            stop();
            reject(error);
          }
        }
        signal.addEventListener('abort', onAbort, { once: true });
        void checkForChange();
      });
    },
    async execute(actionId, rawInput, context) {
      const { scope, decision } = checkCustody(context);

      if (actionId === 'browser.bridge.status') {
        const input = BrowserBridgeStatusInputV1Schema.parse(rawInput ?? {});
        if (!decision.allowed) {
          return {
            ok: false,
            errorCode: 'permission_denied',
            error: decision.message,
          };
        }
        const admission = await readStatusPolicy(scope, input.browserSessionId);
        return admission.ok ? readStatus(admission.policy) : admission;
      }

      if (actionId === 'browser.bridge.installHost') {
        const input = BrowserBridgeInstallHostInputV1Schema.parse(rawInput ?? {});
        if (!decision.allowed) {
          return {
            status: 'unavailable',
            code: 'permission_denied',
            message: decision.message,
          };
        }
        let browsers: SupportedNativeHostBrowser[] | undefined;
        if (input.browsers) {
          const invalid = input.browsers.filter((b) => !SUPPORTED_BROWSER_SET.has(b));
          if (invalid.length > 0) {
            return {
              status: 'unavailable',
              code: 'platform_unsupported',
              message: `Unsupported browser target(s): ${invalid.join(', ')}.`,
            };
          }
          browsers = input.browsers as SupportedNativeHostBrowser[];
        }
        const extensionIds =
          input.extensionIds && input.extensionIds.length > 0
            ? input.extensionIds
            : (options.defaultExtensionIds ?? resolveDefaultNativeHostExtensionIds({ processEnv: options.processEnv, browsers }));
        try {
          const hostExecutablePath =
            options.hostExecutablePath ?? resolveDefaultNativeHostExecutablePath({ processEnv: options.processEnv });
          const installed = await installHost({
            hostExecutablePath,
            extensionIds,
            ...(browsers ? { browsers } : {}),
            ...(options.homeDir ? { homeDir: options.homeDir } : {}),
            ...(options.platform ? { platform: options.platform } : {}),
          });
          options.bridge.notifyNativeHostChanged();
          return {
            status: 'installed',
            writtenPaths: installed.written.length > 0
              ? installed.written.map((target) => target.manifestPath)
              : [installed.wrapperPath],
          };
        } catch (error) {
          return {
            status: 'unavailable',
            code: 'install_failed',
            message: error instanceof Error ? error.message : 'Failed to install native messaging host.',
          };
        }
      }

      if (actionId === 'browser.bridge.removeHost') {
        BrowserBridgeRemoveHostInputV1Schema.parse(rawInput ?? {});
        if (!decision.allowed) {
          return { status: 'unavailable', code: 'permission_denied', message: decision.message };
        }
        try {
          const { removed } = await uninstallNativeHostManifests({ homeDir: options.homeDir, platform: options.platform });
          options.bridge.notifyNativeHostChanged();
          return { status: 'removed', removedPaths: removed.map((target) => target.manifestPath) };
        } catch (error) {
          return {
            status: 'unavailable',
            code: 'remove_failed',
            message: error instanceof Error ? error.message : 'Failed to remove native messaging host.',
          };
        }
      }

      if (actionId === 'browser.bridge.attachTab') {
        const input = BrowserBridgeAttachTabInputV1Schema.parse(rawInput ?? {});
        if (!decision.allowed) {
          return {
            status: 'failed',
            errorCode: 'permission_denied',
            message: decision.message,
          };
        }
        try {
          let policy: AdmittedSessionBrowserPolicyV1 | null | undefined;
          const admission = await admitExtensionAttachment(options.featureGate, async () => {
            policy = await readSessionPolicy(scope, input.browserSessionId);
            return policy?.userBrowserExtension;
          });
          if (!('policy' in admission)) {
            return { ok: false, errorCode: admission.errorCode, error: admission.error } satisfies ActionExecuteFailure;
          }
          if (!admission.allowed) return { status: 'failed', errorCode: 'permission_denied', message: admission.message };
          const handle = await options.bridge.attachTab({
            ...scope,
            ...(policy ? { sessionBrowserPolicy: policy } : {}),
            tabId: input.tabId,
            ...(input.connectionId ? { connectionId: input.connectionId } : {}),
            browserSessionId: input.browserSessionId,
            ...(input.viewId ? { viewId: input.viewId } : {}),
            ...(input.sessionLabel ? { sessionLabel: input.sessionLabel } : {}),
          });
          return {
            status: 'attached',
            targetId: handle.targetId,
            ...(handle.sessionId ? { sessionId: handle.sessionId } : {}),
            mine: handle.mine,
          };
        } catch (error) {
          if (error instanceof ExtensionBridgeTransportError) {
            const code = error.code === 'group_exit' ? 'debugger_detached' : error.code;
            const { message } = error;
            if (code === 'permission_denied' || code === 'adapter_unavailable' || code === 'user_revoked'
              || code === 'debugger_detached' || code === 'url_scheme_blocked' || code === 'tab_not_found') {
              return { status: 'failed', errorCode: code, message };
            }
            return { ok: false, errorCode: code, error: message } satisfies ActionExecuteFailure;
          }
          return {
            status: 'failed',
            errorCode: 'adapter_unavailable',
            message: error instanceof Error ? error.message : 'Failed to attach browser tab.',
          };
        }
      }

      if (actionId === 'browser.bridge.detachAll') {
        BrowserBridgeDetachAllInputV1Schema.parse(rawInput ?? {});
        if (!decision.allowed) {
          return {
            status: 'failed',
            errorCode: 'permission_denied',
            message: decision.message,
          };
        }
        const detachedCount = options.bridge.readAttachedTabCount();
        try {
          await options.bridge.detachAll(scope);
          return {
            status: 'detached',
            detachedCount,
          };
        } catch (error) {
          if (error instanceof ExtensionBridgeTransportError) {
            const { code, message } = error;
            if (code === 'permission_denied' || code === 'adapter_unavailable') {
              return { status: 'failed', errorCode: code, message };
            }
            return { ok: false, errorCode: code, error: message } satisfies ActionExecuteFailure;
          }
          return {
            status: 'failed',
            errorCode: 'adapter_unavailable',
            message: error instanceof Error ? error.message : 'Failed to detach browser extension tabs.',
          };
        }
      }

      if (actionId === 'browser.bridge.captureToTarget') {
        const input = BrowserBridgeCaptureToTargetInputV1Schema.parse(rawInput ?? {});
        if (!decision.allowed) {
          return {
            status: 'failed',
            errorCode: 'permission_denied',
            message: decision.message,
          };
        }
        if (input.sessionId && scope.sessionBrowserPolicy && scope.sessionBrowserPolicy.sessionId !== input.sessionId) {
          return { status: 'failed', errorCode: 'permission_denied', message: 'Browser policy is admitted for a different Session.' };
        }
        const captureAdmission = admitCapture(scope);
        if (!captureAdmission.allowed) {
          if (captureAdmission.code === 'runtime_action_disabled') {
            return {
              ok: false,
              errorCode: 'runtime_action_disabled',
              error: captureAdmission.message,
            };
          }
          return {
            status: 'failed',
            errorCode: 'permission_denied',
            message: captureAdmission.message,
          };
        }
        const rawCapture: ExtensionBridgeCapturePayload = {
          mode: input.mode,
          destination: input.destination,
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          ...(input.url ? { url: input.url } : {}),
          ...(input.title !== undefined ? { title: input.title } : {}),
          payload: input.payload,
        };
        if (!options.onCaptureAccepted) {
          return {
            status: 'failed',
            errorCode: 'capture_target_unavailable',
            message: 'No capture target or delivery sink is bound.',
          };
        }
        const redactedCapture = redactExtensionBridgeCapturePayload(rawCapture);
        try {
          const refusal = await options.onCaptureAccepted(redactedCapture, scope);
          if (refusal) return refusal;
          return {
            status: 'captured',
            destination: redactedCapture.destination,
            ...(redactedCapture.sessionId ? { sessionId: redactedCapture.sessionId } : {}),
            redacted: redactedCapture.redacted,
          };
        } catch (error) {
          if (error instanceof ExtensionBridgeTransportError) {
            if (error.code === 'permission_denied' || error.code === 'capture_target_unavailable') {
              return { status: 'failed', errorCode: error.code, message: error.message };
            }
            return { ok: false, errorCode: error.code, error: error.message };
          }
          return {
            status: 'failed',
            errorCode: 'capture_target_unavailable',
            message: error instanceof Error ? error.message : 'Capture target is unavailable.',
          };
        }
      }

      return {
        ok: false,
        errorCode: 'runtime_action_disabled',
        error: `runtime_action_disabled:browser:unsupported_bridge_action:${String(actionId)}`,
      };
    },
    dispose() {
      lifecycle.abort(new ExtensionBridgeTransportError('adapter_unavailable', 'Browser bridge status owner stopped.'));
      unsubscribeCaptures?.();
    },
  };
}
