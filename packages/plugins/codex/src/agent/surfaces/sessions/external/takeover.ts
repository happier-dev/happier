import type {
  AgentExternalSessionSource,
  AgentExternalSessionTakeoverContribution,
  AgentExternalSessionTakeoverLaunchPlan,
  AgentExternalSessionTakeoverResolveLaunchRequest,
} from '@happier-dev/plugin-sdk/sessions/external';
import { expandHomePath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import { resolveCodexRuntimeHomeEnvironment } from '../../../auth/services/state/sharing/files.js';

import {
  buildCodexAgentRuntimeDescriptorV1,
  normalizeCodexBackendMode,
  readCanonicalCodexAgentRuntimeDescriptorV1,
  readExactCodexProviderSessionId,
} from '../../../../protocol/runtimeDescriptorV1.js';
import { assertCodexNativeProxyAvailable } from './nativeProxy.js';

type CodexExternalSessionTakeoverIdentity =
  Pick<
    AgentExternalSessionTakeoverResolveLaunchRequest,
    'source' | 'remoteSessionId' | 'linkData' | 'linkedDirectory'
  > & Readonly<{ transcriptStorage?: 'direct' | 'persisted' }>;

type CodexTakeoverSource = Readonly<{
  home: 'user' | 'connectedService';
  homePath: string;
  connectedServiceId: string | null;
  connectedServiceProfileId: string | null;
  connectedServiceGroupId: string | null;
}>;

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function readCodexSource(source: AgentExternalSessionSource): CodexTakeoverSource | null {
  if (source.kind !== 'codexHome' || (source.home !== 'user' && source.home !== 'connectedService')) {
    return null;
  }
  const homePath = readNonEmptyString(source.homePath);
  if (!homePath) return null;
  return {
    home: source.home,
    homePath,
    connectedServiceId: readNonEmptyString(source.connectedServiceId),
    connectedServiceProfileId: readNonEmptyString(source.connectedServiceProfileId),
    connectedServiceGroupId: readNonEmptyString(source.connectedServiceGroupId),
  };
}

function sourcesMatch(left: CodexTakeoverSource, right: CodexTakeoverSource): boolean {
  return left.home === right.home
    && left.homePath === right.homePath
    && left.connectedServiceId === right.connectedServiceId
    && left.connectedServiceProfileId === right.connectedServiceProfileId
    && left.connectedServiceGroupId === right.connectedServiceGroupId;
}

export function resolveCodexExternalSessionTakeoverPlan(
  identity: CodexExternalSessionTakeoverIdentity,
  options?: Readonly<{ backgroundServerRuns?: boolean }>,
): AgentExternalSessionTakeoverLaunchPlan | null {
  // Codex minted this id; takeover must resume the session it names exactly.
  const remoteSessionId = readExactCodexProviderSessionId(identity.remoteSessionId);
  const source = readCodexSource(identity.source);
  const linkedSourceValue = identity.linkData.source;
  const linkedSource = linkedSourceValue && typeof linkedSourceValue === 'object' && !Array.isArray(linkedSourceValue)
    ? readCodexSource(linkedSourceValue as AgentExternalSessionSource)
    : null;
  if (!remoteSessionId || !source || !linkedSource || !sourcesMatch(source, linkedSource)) {
    return null;
  }

  const hasRuntimeDescriptor = Object.hasOwn(identity.linkData, 'runtimeDescriptorV1');
  const runtimeDescriptor = readCanonicalCodexAgentRuntimeDescriptorV1(
    identity.linkData.runtimeDescriptorV1,
  );
  if (hasRuntimeDescriptor && !runtimeDescriptor) return null;
  if (
    runtimeDescriptor?.providerSessionId
    && runtimeDescriptor.providerSessionId !== remoteSessionId
  ) {
    return null;
  }
  if (
    runtimeDescriptor?.home
    && (
      runtimeDescriptor.home !== source.home
      || (runtimeDescriptor.homePath !== null && runtimeDescriptor.homePath !== source.homePath)
      || (
        runtimeDescriptor.connectedServiceId !== null
        && runtimeDescriptor.connectedServiceId !== source.connectedServiceId
      )
      || (
        runtimeDescriptor.connectedServiceProfileId !== null
        && runtimeDescriptor.connectedServiceProfileId !== source.connectedServiceProfileId
      )
      || (
        runtimeDescriptor.connectedServiceGroupId !== null
        && runtimeDescriptor.connectedServiceGroupId !== source.connectedServiceGroupId
      )
    )
  ) {
    return null;
  }

  const hasLinkMode = Object.hasOwn(identity.linkData, 'codexBackendMode');
  const linkMode = normalizeCodexBackendMode(identity.linkData.codexBackendMode);
  if (hasLinkMode && !linkMode) return null;
  if (runtimeDescriptor?.backendMode && linkMode && runtimeDescriptor.backendMode !== linkMode) {
    return null;
  }
  // A conversation listed from the Codex files records no mode; search and import name the app server too.
  const backendMode = runtimeDescriptor?.backendMode ?? linkMode ?? 'appServer';
  // A linked conversation stays in the person's running background server, which also opens one it hasn't loaded yet.
  // An imported one runs in Happier's own.
  const appServerTransport = identity.transcriptStorage === 'direct'
    ? runtimeDescriptor?.appServerTransport
      ?? (backendMode === 'appServer' && options?.backgroundServerRuns ? 'daemonProxy' : undefined)
    : runtimeDescriptor?.appServerTransport === 'daemonProxy' ? undefined : runtimeDescriptor?.appServerTransport;
  if (identity.transcriptStorage === 'direct' && appServerTransport !== 'daemonProxy') {
    return null;
  }

  const applyConnectedAccountDefaults = identity.transcriptStorage === 'persisted' && source.home === 'user';

  return Object.freeze({
    runtimeDescriptorV1: buildCodexAgentRuntimeDescriptorV1({
      backendMode,
      providerSessionId: remoteSessionId,
      appServerTransport,
      home: source.home,
      homePath: source.homePath,
      connectedServiceId: source.connectedServiceId,
      connectedServiceProfileId: source.connectedServiceProfileId,
      connectedServiceGroupId: source.connectedServiceGroupId,
    }),
    environmentVariables: Object.freeze({
      CODEX_HOME: source.homePath,
    }),
    ...(applyConnectedAccountDefaults ? { applyConnectedAccountDefaults: true as const } : {}),
  });
}

export const codexExternalSessionTakeoverContribution:
  AgentExternalSessionTakeoverContribution = Object.freeze({
    async resolveLaunch(request) {
      if (request.signal.aborted) {
        return { ok: false, code: 'cancelled' };
      }
      if (Date.now() >= request.deadlineAtMs) {
        return { ok: false, code: 'timeout', retryable: true };
      }
      if (!readNonEmptyString(request.linkedDirectory)) {
        return { ok: false, code: 'unavailable' };
      }
      const source = readCodexSource(request.source);
      if (!source || !resolveCodexExternalSessionTakeoverPlan({ ...request, transcriptStorage: 'persisted' })) {
        return { ok: false, code: 'source_invalid' };
      }
      const environmentVariables = await resolveCodexRuntimeHomeEnvironment({
        env: process.env, codexHome: source.homePath, home: source.home, cwd: request.targetDirectory,
        expandHomePath: value => expandHomePath(value, resolveHomeDirFromEnvironment(process.env)),
      });
      if (request.signal.aborted) return { ok: false, code: 'cancelled' };
      if (Date.now() >= request.deadlineAtMs) return { ok: false, code: 'timeout', retryable: true };
      const backgroundServerRuns = request.transcriptStorage === 'direct'
        && await assertCodexNativeProxyAvailable({ ...process.env, CODEX_HOME: source.homePath }).then(() => true, () => false);
      const plan = resolveCodexExternalSessionTakeoverPlan(request, { backgroundServerRuns });
      if (!plan) return { ok: false, code: 'unsupported' };
      return { ok: true, value: { ...plan, environmentVariables: { ...plan.environmentVariables, ...environmentVariables } } };
    },
  });
