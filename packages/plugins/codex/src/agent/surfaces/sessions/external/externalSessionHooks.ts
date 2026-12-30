import { join } from 'node:path';

import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { compareVersions } from '@happier-dev/plugin-sdk/agents/runtime';
import { expandHomePath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import type {
  AgentExternalSessionHookMapEventRequest,
  AgentExternalSessionHookMapEventResult,
  AgentExternalSessionHookResolveInstallationRequest,
  AgentExternalSessionHookResolveInstallationResult,
  AgentExternalSessionHookResolveInstallationValue,
  AgentExternalSessionHooksContribution,
  AgentExternalSessionsResult,
} from '@happier-dev/plugin-sdk/sessions/external';

import {
  createCodexNativeAppServerClient,
  type DisposableCodexAppServerClient,
} from '../../../runtime/appServer/client.js';
import {
  isJsonObject,
  parseHooksListResponse,
  type CodexListedHook,
} from '../../../runtime/appServer/hookWire.js';
import { resolveConfiguredCodexHomePath } from '../../../rollout/discovery/homeEntries.js';
import { resolveCodexRuntimeHomeEnvironment } from '../../../auth/services/state/sharing/files.js';
import { parseCodexCliStableVersion } from '../../../cli/detect.js';
import { readExactCodexProviderSessionId } from '../../../../protocol/runtimeDescriptorV1.js';

export const CODEX_EXTERNAL_SESSION_HOOK_VERSION = '0.145.0';
export const CODEX_EXTERNAL_SESSION_HOOK_VARIANT_ID =
  'codex-modern-hooks-v0-145-0-posix';
export const CODEX_EXTERNAL_SESSION_HOOK_WINDOWS_CMD_VARIANT_ID =
  'codex-modern-hooks-v0-145-0-windows-cmd';

const TARGET_ID = 'codex-user-hooks';
const COLLECTION_ID = 'codex-lifecycle-hooks';
const SESSION_START_EVENT_ID = 'codex-session-start';
const STOP_EVENT_ID = 'codex-stop';
const QUALIFIED_HOOK_FACT_TTL_MS = 15_000;

const READINESS_DIAGNOSTIC = Object.freeze({
  code: 'codex_hooks_approval_required',
  severity: 'warning' as const,
  message: 'Approve the installed hooks in Codex before enabling monitoring.',
  remediation: Object.freeze({ kind: 'openSettings' as const, path: '/hooks' }),
});

function installationVariant(
  variantId: string,
  shellDialect: 'posix' | 'windows_cmd',
) {
  return Object.freeze({
    variantId,
    targets: Object.freeze([
      Object.freeze({
        targetId: TARGET_ID,
        format: 'hook_event_json_arrays_v1' as const,
        collectionId: COLLECTION_ID,
      }),
    ]),
    events: Object.freeze([
      Object.freeze({
        eventId: SESSION_START_EVENT_ID,
        targetId: TARGET_ID,
        nativeEventName: 'SessionStart',
        command: Object.freeze({
          kind: 'happier_observation_v1' as const,
          shellDialect,
        }),
      }),
      Object.freeze({
        eventId: STOP_EVENT_ID,
        targetId: TARGET_ID,
        nativeEventName: 'Stop',
        command: Object.freeze({
          kind: 'happier_observation_v1' as const,
          shellDialect,
        }),
      }),
    ]),
  });
}

const INSTALLATION_VARIANTS = Object.freeze([
  installationVariant(CODEX_EXTERNAL_SESSION_HOOK_VARIANT_ID, 'posix'),
  installationVariant(
    CODEX_EXTERNAL_SESSION_HOOK_WINDOWS_CMD_VARIANT_ID,
    'windows_cmd',
  ),
]);

const INSTALLATION_VARIANT_IDS = new Set(INSTALLATION_VARIANTS.map(
  (variant) => variant.variantId,
));

type CodexExternalSessionHooksOptions = Readonly<{
  env: Readonly<Record<string, string | undefined>>;
}>;

function readNonEmptyString(
  record: Readonly<Record<string, unknown>>,
  field: string,
): string | null {
  const value = record[field];
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function ignored(): AgentExternalSessionHookMapEventResult {
  return { ok: true, value: { kind: 'ignored' } };
}

function ok<T>(value: T): AgentExternalSessionsResult<T> {
  return { ok: true, value };
}

function appServerEventIdentity(
  nativeEventName: string,
): Readonly<{ eventName: string; keySegment: string }> | null {
  if (nativeEventName === 'SessionStart') {
    return { eventName: 'sessionStart', keySegment: 'session_start' };
  }
  if (nativeEventName === 'Stop') {
    return { eventName: 'stop', keySegment: 'stop' };
  }
  return null;
}

function hasReadyCustodiedHooks(
  request: AgentExternalSessionHookResolveInstallationRequest,
  hooks: readonly CodexListedHook[],
): boolean {
  const custody = request.custody;
  if (!custody) return true;
  return custody.targets.every((target) => target.entries.every((owned) => {
    const eventIdentity = appServerEventIdentity(owned.nativeEventName);
    if (!eventIdentity) return false;
    const expectedHook = owned.entry.hooks[0];
    const expectedKey = [
      target.absolutePath,
      eventIdentity.keySegment,
      owned.entryIndex,
      0,
    ].join(':');
    return hooks.some((hook) => (
      hook.sourcePath === target.absolutePath
      && hook.key === expectedKey
      && hook.eventName === eventIdentity.eventName
      && hook.matcher === owned.entry.matcher
      && hook.command === expectedHook.command
      && hook.timeoutSec === expectedHook.timeout
      && hook.handlerType === expectedHook.type
      && hook.enabled
      && (hook.trustStatus === 'managed' || hook.trustStatus === 'trusted')
    ));
  }));
}

function resolveCodexHome(
  options: CodexExternalSessionHooksOptions,
): string {
  return resolveConfiguredCodexHomePath(options.env);
}

function resolveCodexHooksProcessEnv(options: CodexExternalSessionHooksOptions) {
  const codexHome = resolveCodexHome(options);
  return resolveCodexRuntimeHomeEnvironment({
    env: options.env,
    codexHome,
    cwd: process.cwd(),
    expandHomePath: (rawPath) => expandHomePath(
      rawPath,
      resolveHomeDirFromEnvironment(options.env),
    ),
  });
}

function supportedValue(
  request: AgentExternalSessionHookResolveInstallationRequest,
  options: CodexExternalSessionHooksOptions,
  readiness: Extract<
    AgentExternalSessionHookResolveInstallationValue,
    Readonly<{ kind: 'supported' }>
  >['readiness'],
): AgentExternalSessionHookResolveInstallationValue {
  return {
    kind: 'supported',
    variantId: request.installation.platform === 'win32'
      ? CODEX_EXTERNAL_SESSION_HOOK_WINDOWS_CMD_VARIANT_ID
      : CODEX_EXTERNAL_SESSION_HOOK_VARIANT_ID,
    targets: [{
      targetId: TARGET_ID,
      absolutePath: join(resolveCodexHome(options), 'hooks.json'),
    }],
    readiness,
  };
}

async function disposeClient(
  client: DisposableCodexAppServerClient | null,
): Promise<void> {
  if (!client) return;
  await client.dispose().catch(() => undefined);
}

function mapHookEvent(
  request: AgentExternalSessionHookMapEventRequest,
): AgentExternalSessionHookMapEventResult {
  if (!INSTALLATION_VARIANT_IDS.has(request.variantId)
    || !isJsonObject(request.nativePayload)) {
    return ignored();
  }

  // Codex wrote this id into the hook payload; map its exact bytes so the event
  // links to the provider session Codex named.
  const remoteSessionId = readExactCodexProviderSessionId(
    request.nativePayload.session_id,
  );
  if (!remoteSessionId) return ignored();

  if (request.eventId === SESSION_START_EVENT_ID) {
    if (request.nativePayload.hook_event_name !== 'SessionStart') return ignored();
    return {
      ok: true,
      value: {
        kind: 'mapped',
        sourceInput: { kind: 'codexHome', home: 'user' },
        remoteSessionId,
        facts: [],
      },
    };
  }

  if (request.eventId !== STOP_EVENT_ID
    || request.nativePayload.hook_event_name !== 'Stop'
    || request.nativePayload.stop_hook_active !== false) {
    return ignored();
  }
  const turnId = readNonEmptyString(request.nativePayload, 'turn_id');
  if (!turnId) return ignored();
  const assistantPreviewText = request.nativePayload.last_assistant_message;

  return {
    ok: true,
    value: {
      kind: 'mapped',
      sourceInput: { kind: 'codexHome', home: 'user' },
      remoteSessionId,
      ...(typeof assistantPreviewText === 'string'
        ? { completedReply: { boundaryId: turnId, assistantPreviewText } }
        : {}),
      facts: [
        {
          kind: 'turn_phase',
          value: 'idle',
          evidenceClass: 'qualified_hook',
          observedAtMs: request.observedAtMs,
          expiresAtMs: Math.min(
            Number.MAX_SAFE_INTEGER,
            request.observedAtMs + QUALIFIED_HOOK_FACT_TTL_MS,
          ),
        },
        {
          kind: 'completed_boundary',
          boundaryId: turnId,
          evidenceClass: 'qualified_hook',
          observedAtMs: request.observedAtMs,
        },
      ],
    },
  };
}

export function createCodexExternalSessionHooksContribution(
  options: CodexExternalSessionHooksOptions,
): AgentExternalSessionHooksContribution {
  return Object.freeze({
    installationVariants: INSTALLATION_VARIANTS,
    async resolveInstallation(
      request: AgentExternalSessionHookResolveInstallationRequest,
      context: PluginInvocationContext,
    ): Promise<AgentExternalSessionHookResolveInstallationResult> {
      const installedRelease = parseCodexCliStableVersion(request.installation.installedVersion);
      if (!installedRelease || compareVersions(installedRelease.value, CODEX_EXTERNAL_SESSION_HOOK_VERSION) < 0) {
        return {
          ok: true,
          value: { kind: 'unsupported', reason: 'version_unsupported' },
        };
      }

      if (!request.custody) {
        return ok(supportedValue(request, options, { kind: 'ready' }));
      }

      let client: DisposableCodexAppServerClient | null = null;
      try {
        client = await createCodexNativeAppServerClient({
          exec: context.services.exec,
          logger: context.services.logger,
          processEnv: await resolveCodexHooksProcessEnv(options),
          signal: context.signal,
        });
        const response = await client.request('hooks/list', { cwds: [] });
        const hooks = parseHooksListResponse(response);
        return ok(supportedValue(
          request,
          options,
          hooks && hasReadyCustodiedHooks(request, hooks)
            ? { kind: 'ready' }
            : {
              kind: 'needs_attention',
              diagnostic: READINESS_DIAGNOSTIC,
            },
        ));
      } catch {
        return ok(supportedValue(request, options, {
          kind: 'needs_attention',
          diagnostic: READINESS_DIAGNOSTIC,
        }));
      } finally {
        await disposeClient(client);
      }
    },
    mapHookEvent,
  });
}

export const codexExternalSessionHooksContribution =
  createCodexExternalSessionHooksContribution({ env: process.env });
