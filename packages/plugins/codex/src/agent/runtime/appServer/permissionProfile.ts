import type { DisposableCodexAppServerClient } from './client.js';
import type { CodexAppServerPolicy } from './runtime.js';

import {
  isCodexAppServerInvalidParamsForFieldError,
  isCodexAppServerMethodNotFoundError,
} from './compatibility.js';

export type CodexAppServerPermissionProfileId = ':read-only';
export type CodexAppServerPermissionSupport = 'unknown' | 'supported' | 'legacy';
export type CodexAppServerPermissionTarget = 'thread' | 'turn';

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export async function resolveCodexAppServerApprovalReviewer(
  policy: CodexAppServerPolicy | null,
  client: Pick<DisposableCodexAppServerClient, 'allowsAutoReview'>,
): Promise<CodexAppServerPolicy | null> {
  if (policy?.approvalsReviewer !== 'auto_review' || await client.allowsAutoReview?.()) return policy;
  return { ...policy, approvalsReviewer: 'user' };
}

/** The folders and network the person allowed in Codex's own `sandbox_workspace_write` settings, as turn fields. */
export function readCodexNativeWorkspaceAccess(configResponse: unknown): Readonly<Record<string, unknown>> {
  const settings = readRecord(readRecord(readRecord(configResponse)?.config)?.sandbox_workspace_write);
  return {
    ...(Array.isArray(settings?.writable_roots) ? { writableRoots: settings.writable_roots } : {}),
    ...(typeof settings?.network_access === 'boolean' ? { networkAccess: settings.network_access } : {}),
    ...(typeof settings?.exclude_tmpdir_env_var === 'boolean' ? { excludeTmpdirEnvVar: settings.exclude_tmpdir_env_var } : {}),
    ...(typeof settings?.exclude_slash_tmp === 'boolean' ? { excludeSlashTmp: settings.exclude_slash_tmp } : {}),
  };
}

function resolveCodexAppServerPermissionProfileId(
  policy: CodexAppServerPolicy,
): CodexAppServerPermissionProfileId | null {
  const sandbox = readString(policy.sandbox);
  if (sandbox === 'read-only') return ':read-only';
  // The native `:workspace` profile drops the person's own network and folder settings.
  if (sandbox !== null) return null;

  const sandboxPolicy = readRecord(policy.sandboxPolicy);
  const sandboxPolicyType = readString(sandboxPolicy?.type);
  if (sandboxPolicyType === 'readOnly') return ':read-only';

  return null;
}

function canUseCodexAppServerPermissionProfile(policy: CodexAppServerPolicy): boolean {
  return policy.approvalPolicy === undefined || policy.approvalPolicy === null || policy.approvalPolicy === 'never';
}

export function buildCodexAppServerLegacyPermissionParams(params: Readonly<{
  policy: CodexAppServerPolicy;
  target: CodexAppServerPermissionTarget;
  nativeWorkspaceAccess?: Readonly<Record<string, unknown>>;
}>): Record<string, unknown> {
  const sandboxPolicy = params.policy.sandboxPolicy
    ?? (params.policy.sandbox === 'read-only' ? { type: 'readOnly' }
      : params.policy.sandbox === 'workspace-write' ? { type: 'workspaceWrite', ...params.nativeWorkspaceAccess }
      : params.policy.sandbox === 'danger-full-access' ? { type: 'dangerFullAccess' }
      : undefined);
  return {
    ...(params.policy.approvalPolicy !== undefined ? { approvalPolicy: params.policy.approvalPolicy } : {}),
    ...(params.policy.approvalsReviewer ? { approvalsReviewer: params.policy.approvalsReviewer } : {}),
    ...(params.target === 'thread'
      ? (params.policy.sandbox !== undefined ? { sandbox: params.policy.sandbox } : {})
      : (sandboxPolicy !== undefined ? { sandboxPolicy } : {})),
  };
}

export function buildCodexAppServerPermissionParams(params: Readonly<{
  policy: CodexAppServerPolicy | null;
  support: CodexAppServerPermissionSupport;
  target: CodexAppServerPermissionTarget;
  nativeWorkspaceAccess?: Readonly<Record<string, unknown>>;
}>): Record<string, unknown> {
  if (!params.policy) return {};
  const { policy, target, nativeWorkspaceAccess } = params;
  if (params.support === 'legacy' || !canUseCodexAppServerPermissionProfile(policy)) {
    return buildCodexAppServerLegacyPermissionParams({ policy, target, nativeWorkspaceAccess });
  }
  const id = resolveCodexAppServerPermissionProfileId(policy);
  return id
    ? {
      permissions: id,
      ...(params.policy.approvalPolicy !== undefined ? { approvalPolicy: params.policy.approvalPolicy } : {}),
      ...(params.policy.approvalsReviewer ? { approvalsReviewer: params.policy.approvalsReviewer } : {}),
    }
    : buildCodexAppServerLegacyPermissionParams({ policy, target, nativeWorkspaceAccess });
}

export function shouldRetryWithoutCodexAppServerPermissionProfile(
  error: unknown,
  requestParams: Readonly<Record<string, unknown>>,
): boolean {
  return Object.prototype.hasOwnProperty.call(requestParams, 'permissions')
    && (
      isCodexAppServerMethodNotFoundError(error)
      || isCodexAppServerInvalidParamsForFieldError(error, 'permissions')
    );
}
