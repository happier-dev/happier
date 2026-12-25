import { describe, expect, it } from 'vitest';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { readSessionProviderBindingMetadataV1, type SessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';

import { t } from '@/text';

import { resolveSessionStartFailureNotice } from './sessionStartFailureNotice';

function issue(overrides: Partial<SessionRuntimeIssueV1>): SessionRuntimeIssueV1 {
    return {
        v: 1,
        scope: 'primary_session',
        status: 'failed',
        code: 'agent_session_error',
        source: 'agent_session_error',
        occurredAt: 1_700_000_000_000,
        sanitizedPreview: 'Agent session failed',
        ...overrides,
    };
}

describe('resolveSessionStartFailureNotice', () => {
    it('shows the reported reason for a rejected Session open', () => {
        const reason = 'This workspace cannot use the selected model.';
        const failed = issue({ code: 'agent_startup_rpc_rejected', failureCause: {
            phase: 'thread_open', failureReason: 'unknown', providerErrorCode: -32000,
            providerErrorMessage: `${reason} Bearer fake-vendor-secret-token`, retryable: false,
        } });
        const notice = resolveSessionStartFailureNotice({ issue: failed, sessionActive: false });
        expect(notice).toMatchObject({ message: expect.stringContaining(reason), retryable: false });
        expect(notice?.message).not.toContain('fake-vendor-secret-token');
    });

    it('leaves a failed accepted turn to its transcript recovery even when the cause is known', () => {
        const failed = issue({ code: 'provider_model_not_found',
            failureCause: { phase: 'turn', failureReason: 'unknown', providerErrorCode: 'model_not_found' } });
        expect(resolveSessionStartFailureNotice({ issue: failed, sessionActive: false })).toBeNull();
    });
    const appliedProviderBinding = {
        connectionId: ProviderConnectionIdSchema.parse('pc_work'),
        displaySnapshot: { providerName: 'Gateway', connectionName: 'Work', connectionRole: 'named', connectionDisplayNameMode: 'custom' },
    } satisfies Pick<SessionProviderBindingMetadataV1, 'connectionId' | 'displaySnapshot'>;

    it.each(['pi', 'codex', 'opencode'])('names the applied connection and requires reviewing it for %s authentication failures', agentId => {
        const failed = issue({ code: 'invalid_api_key', source: 'auth_error', agentId,
            failureCause: { phase: 'authentication', failureReason: 'authentication_required', providerErrorCode: 'invalid_api_key' } });
        const notice = resolveSessionStartFailureNotice({ issue: failed, sessionActive: false, appliedProviderBinding });
        expect(notice).toMatchObject({ title: 'Gateway · Work', message: t('errors.authenticationFailed'), retryable: false,
            providerRecovery: { action: 'review_connection', connectionId: 'pc_work' } });
        expect(resolveSessionStartFailureNotice({ issue: failed, sessionActive: false })).toMatchObject({
            message: t('errors.authenticationFailed'), retryable: true,
        });
    });

    it('leads from a connection that is off to the connection', () => {
        expect(resolveSessionStartFailureNotice({ issue: issue({ code: 'provider_machine_grant_stale' }), sessionActive: false, appliedProviderBinding }))
            .toMatchObject({ title: 'Gateway · Work', providerRecovery: { action: 'review_connection', connectionId: 'pc_work' } });
    });

    it('keeps unknown and native sign-in failures distinct from connection credential recovery', () => {
        expect(resolveSessionStartFailureNotice({ issue: issue({ code: 'vendor_unknown',
            failureCause: { phase: 'turn_start', failureReason: 'unknown' } }), sessionActive: false, appliedProviderBinding })).toBeNull();
        const native = resolveSessionStartFailureNotice({ issue: issue({ code: 'provider_endpoint_auth_required',
            source: 'auth_error', agentId: 'pi', failureCause: { phase: 'authentication', failureReason: 'authentication_required' } }),
            sessionActive: false, appliedProviderBinding });
        expect(native?.message).not.toBe(t('errors.authenticationFailed'));
        expect(native).not.toHaveProperty('providerRecovery');
        expect(native).not.toHaveProperty('title');
    });

    it.each([true, false])('honors producer retryability %s without guessing a connection target', retryable => {
        const failed = issue({ code: 'invalid_api_key', source: 'auth_error', agentId: 'pi',
            failureCause: { phase: 'authentication', failureReason: 'authentication_required', retryable } });
        const notice = resolveSessionStartFailureNotice({ issue: failed, sessionActive: false });
        expect(notice?.retryable).toBe(retryable);
        expect(notice).not.toHaveProperty('providerRecovery');
    });

    it('names the applied binding while the next launch selects another connection', () => {
        const metadata = {
            providerBindingV1: { ...appliedProviderBinding, v: 1, contributionKey: null, connectionRevision: 1,
                protocol: 'openai-responses', materialization: 'engineConfig',
                compatibilityFingerprint: 'compatibility:v1:a', bindingSecurityFingerprint: 'binding-security:v1:a' },
            modelSelectionIntentV2: { v: 2, updatedAt: 1, ref: { source: 'account_provider_connection',
                providerConnectionId: 'pc_next', agentTargetKey: 'agent:pi', modelId: 'next-model' } },
        };
        const failed = issue({ code: 'invalid_api_key', source: 'auth_error', agentId: 'pi',
            failureCause: { phase: 'authentication', failureReason: 'authentication_required' } });
        expect(resolveSessionStartFailureNotice({ issue: failed, sessionActive: false,
            appliedProviderBinding: readSessionProviderBindingMetadataV1(metadata) })).toMatchObject({
            title: 'Gateway · Work', providerRecovery: { action: 'review_connection', connectionId: 'pc_work' },
        });
    });

    it.each(['no_eligible_member', 'no_eligible_group_member'])('retains Connected Account refusal %s after reload', code => {
        const notice = resolveSessionStartFailureNotice({ issue: issue({ code }), sessionActive: false });
        expect(notice?.message).toBe(t('connectedServices.diagnostics.body.no_eligible_group_member'));
    });

    it('explains a disabled Agent without offering another resume attempt', () => {
        const notice = resolveSessionStartFailureNotice({ issue: issue({ code: 'plugin_disabled', source: 'dependency_failure' }), sessionActive: false });
        expect(notice).toMatchObject({ code: 'plugin_disabled', retryable: false });
        expect(notice?.message).toBe(t('session.startFailure.cause.plugin_disabled'));
    });

    const startFailure = issue({
        code: 'native_agent_privileged_effect_authority_unavailable',
        source: 'dependency_failure',
        sanitizedPreview: 'Runner daemon authority is unavailable. Check the target Machine, then retry the Session.',
    });

    it('explains an inactive Session whose start failed with the stored cause', () => {
        expect(resolveSessionStartFailureNotice({ issue: startFailure, sessionActive: false })).toEqual({
            code: 'native_agent_privileged_effect_authority_unavailable',
            message: t('session.startFailure.cause.native_agent_privileged_effect_authority_unavailable'),
            retryable: true,
            continuesWithHistory: false,
            issue: startFailure,
        });
    });

    it.each(['refresh_bridge_unavailable', 'provider_account_identity_unavailable', 'experimental_api_unavailable',
        'workspace_incompatible', 'credential_family_mismatch', 'live_hot_auth_failed'] as const)(
        'does not offer Retry for permanent startup refusal %s', reason => {
            const failed = issue({ code: 'codex_refresh_free_auth_unsupported', agentId: 'codex',
                source: reason === 'refresh_bridge_unavailable' || reason === 'experimental_api_unavailable' ? 'dependency_failure' : 'auth_error',
                failureCause: { phase: 'authentication', failureReason: 'authentication_required', reason } });
            expect(resolveSessionStartFailureNotice({ issue: failed, sessionActive: false })?.retryable).toBe(false);
        },
    );

    it('stays quiet once the Session is running again', () => {
        expect(resolveSessionStartFailureNotice({ issue: startFailure, sessionActive: true })).toBeNull();
    });

    it.each([
        ['agent_tool_list_unsupported', 'permissionModeUpdatedAt', 'modelModeUpdatedAt'],
        ['acp_permission_intent_unsupported', 'permissionModeUpdatedAt', 'modelModeUpdatedAt'],
        ['cloud_permission_policy_unsupported', 'permissionModeUpdatedAt', 'modelModeUpdatedAt'],
        ['provider_model_not_found', 'modelModeUpdatedAt', 'permissionModeUpdatedAt'],
    ] as const)('lets %s go once the person has changed what caused it', (code, cause, other) => {
        const failed = issue({ code, failureCause: { phase: 'client_start', failureReason: 'unknown' } });
        const after = failed.occurredAt + 1;
        const notice = (chosen: object) => resolveSessionStartFailureNotice({ issue: failed, sessionActive: false, ...chosen });
        expect(notice({})).toMatchObject({ code });
        expect(notice({ [cause]: failed.occurredAt - 1 })).toMatchObject({ code });
        expect(notice({ [other]: after })).toMatchObject({ code });
        expect(notice({ [cause]: after })).toBeNull();
    });

    it('leaves runtime failures after a successful start to their own surfaces', () => {
        expect(resolveSessionStartFailureNotice({ issue: issue({}), sessionActive: false })).toBeNull();
        expect(resolveSessionStartFailureNotice({
            issue: issue({ code: 'usage_limit', source: 'usage_limit', sanitizedPreview: 'Usage limit reached' }),
            sessionActive: false,
        })).toBeNull();
        expect(resolveSessionStartFailureNotice({ issue: null, sessionActive: false })).toBeNull();
    });
});

describe('one cause, one step for a reset Team model connection', () => {
    const reset = issue({ code: 'team_credential_binding_not_current', source: 'dependency_failure' });

    it('names the queued row\'s Deliver step while a queued message can be delivered, never "send again"', () => {
        const queued = resolveSessionStartFailureNotice({ issue: reset, sessionActive: false, queuedInputDeliverable: true });
        const alone = resolveSessionStartFailureNotice({ issue: reset, sessionActive: false });
        expect(queued?.message).toBe(t('session.startFailure.queuedInputCause.team_credential_binding_not_current'));
        expect(alone?.message).toBe(t('session.startFailure.cause.team_credential_binding_not_current'));
        expect(queued?.message).not.toBe(alone?.message);
        expect(queued?.code).toBe(alone?.code);
    });

    it('says access was removed, not "reset", when the person is no longer entitled to the Team model', () => {
        const removed = issue({ code: 'session_team_credential_binding_rejected', source: 'dependency_failure',
            failureCause: { phase: 'client_start' as const, failureReason: 'unknown' as const, providerErrorCode: 'access_removed' } });
        for (const queuedInputDeliverable of [true, false]) {
            expect(resolveSessionStartFailureNotice({ issue: removed, sessionActive: false, queuedInputDeliverable })?.message)
                .toBe(t('session.startFailure.teamCredentialBinding.access_removed'));
        }
    });
});
