import { describe, expect, it } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { SessionInputResultGetResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputResultV1';
import { normalizeSpawnSessionErrorDetail } from '@happier-dev/protocol/sessions/spawnSession';
import { projectActionAnswerForRequester } from './embedVisitorFailureProjection';
import { resolveResumeFailurePresentation, resumeFailureNeedsOwner } from '../../../../../ui/sources/sync/domains/session/resume/resolveResumeFailurePresentation';
import { createMcpAlwaysAllowController } from '../../../../../ui/sources/components/tools/shell/permissions/mcpAlwaysAllow';
import { requireActionSuccess } from '../../../../../ui/sources/sync/ops/actions/actionResult';
import { readSessionSpawnNewFailure } from '../../../../../ui/sources/sync/ops/actions/sessionSpawnFailurePresentation';

const words = 'MARK-COMPUTER: cannot read My Project/MARK-FOLDER';
const request = { apiTokenPrincipal: { parentTokenId: 'embed', embedConfig: { v: 1 }, grant: API_TOKEN_FULL_GRANT_V1 } } as unknown as
    Parameters<typeof projectActionAnswerForRequester>[0];
type Execution = Readonly<{ ok: boolean; errorCode?: string; error?: string; details?: unknown; result?: unknown }>;
const tell = (actionId: string, execution: Execution): Execution => projectActionAnswerForRequester(request, { actionId, execution }).execution;
const diagnostic = (code: string) => ({ code, failurePhase: 'materialization', source: 'spawn_resume', retryable: false,
    profileId: 'MARK-PROFILE', suggestedActions: ['reconnect_profile'] });

/** The computer's answer, Home's projection and the frame's own decision, each one real. */
describe("what the frame knows from a visitor's reduced answer", () => {
    it.each([
        ['no usable account in the pool', { kind: 'launch_error', code: 'spawn_validation_failed', message: words,
            connectedAccountPool: { serviceId: 'happier.agent.codex/openai-codex', excluded: [{ profileId: 'MARK-PROFILE', reason: 'auth_invalid' }] } }, true],
        ...['codex_continuation_unreachable', 'AGENT_RESUME_PROVIDER_STATE_MISSING'].map(reason => [reason, { kind: 'connected_service_resume_unreachable',
            continuityErrorCode: 'provider_session_state_unavailable_for_resume', failurePhase: 'continuity', agentId: 'codex', reason }, true] as const),
        ['another reopen reason', { kind: 'connected_service_resume_unreachable', continuityErrorCode: 'provider_session_state_unavailable_for_resume',
            failurePhase: 'continuity', agentId: 'codex', reason: 'MARK-OTHER' }, false],
        ['an account to reconnect', { kind: 'launch_error', code: 'spawn_validation_failed', message: words,
            uxDiagnostic: diagnostic('connected_service_credential_reconnect_required') }, true],
        ['signed-out Agent', { kind: 'launch_error', code: 'agent_signed_out', message: words }, true],
        ['missing folder', { kind: 'launch_error', code: 'SESSION_DIRECTORY_MISSING', message: words }, true],
        ['a program that ended', { kind: 'launch_error', code: 'child_exited', message: words }, false],
    ] as const)('still knows whether only the owner can go on: %s', (_name, errorDetail, needsOwner) => {
        expect(normalizeSpawnSessionErrorDetail(errorDetail)).toBeDefined();
        const execution: Execution = { ok: false, errorCode: 'resume_failed', error: words, details: { errorDetail } };
        const decide = ({ errorCode, error, details }: Execution) => resumeFailureNeedsOwner(resolveResumeFailurePresentation(
            { errorCode, errorMessage: error, details }, 'Resume failed'));
        const told = tell('session.open', execution);
        expect(decide(execution)).toBe(needsOwner);
        expect(decide(told)).toBe(needsOwner);
        expect(JSON.stringify(told)).not.toContain('MARK-');
    });

    it.each([
        ['a launch', { code: 'spawn_failed', retryable: true, launchError: { kind: 'launch_error', code: 'child_exited', message: words } }],
        ['a Provider', { code: 'spawn_failed', retryable: false, providerError: createProviderErrorV1('provider_connection_invalid', { connectionId: 'MARK-CONNECTION', machineId: 'MARK-COMPUTER' }) }],
        ['a policy', { code: 'permission_exceeds_ceiling', retryable: false,
            launchError: { kind: 'launch_error', code: 'permission_exceeds_ceiling', message: words, policyPath: 'permissionMode' } }],
        ['a signed-out Agent', { code: 'agent_signed_out', retryable: false, agentId: 'claude', launchError: { kind: 'launch_error', code: 'agent_signed_out', message: words } }],
        ['an older computer', { code: 'update_required', retryable: false,
            details: { kind: 'update_required', operation: 'session.spawn_new', component: 'daemon', reason: 'session_initial_access_update_required' } }],
        ['a shared credential', { code: 'session_team_credential_binding_rejected', retryable: false, reason: 'access_removed' }],
    ])("reads a new chat's refusal by %s, whichever way it arrives", (_name, facts) => {
        const refusal = { type: 'error', ...facts };
        expect(readSessionSpawnNewFailure(refusal)).not.toBeNull();
        for (const execution of [{ ok: true, result: refusal }, { ok: false, errorCode: facts.code, error: words, details: refusal }]) {
            const told = tell('session.spawn_new', execution);
            expect(readSessionSpawnNewFailure(told)).toMatchObject({ type: 'error', code: facts.code, retryable: facts.retryable });
            expect(JSON.stringify(told)).not.toContain('MARK-');
        }
    });

    it('tells a failed input read and a slowed follow without their words', () => {
        const read = { ok: true, sessionId: 'session', localId: 'one', result: { kind: 'failed', message: words,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 1, sanitizedPreview: words } } };
        expect(SessionInputResultGetResultV1Schema.safeParse(read).success).toBe(true);
        const told = tell('session.input.result.get', { ok: true, result: read });
        expect(SessionInputResultGetResultV1Schema.parse(told.result)).toMatchObject({ result: { kind: 'failed', runtimeIssueV1: { code: 'answer_failed_for_now' } } });
        expect(JSON.stringify(told)).not.toContain('MARK-');
        expect(tell('transcript.follow', { ok: false, errorCode: 'rate_limited', error: words, details: { retryAfterMs: 500, note: words } }))
            .toEqual({ ok: false, errorCode: 'rate_limited', error: 'rate_limited', details: { retryAfterMs: 500 } });
        expect(tell('session.turn.cancel', { ok: false, errorCode: 'failed', error: words, details: { errorDetail: words, status: words } }))
            .toEqual({ ok: false, errorCode: 'failed', error: 'failed' });
    });

    it('still offers only the extra step again once a permission answer arrived', async () => {
        const followUp = { actionId: 'mcp.servers.tools.set', input: { serverId: 'docs', tools: { write: 'allow' } } };
        const told = tell('session.permission.respond', { ok: false, errorCode: 'approval_request_created', error: words,
            details: { kind: 'approval_request_created', artifactId: 'ask', actionId: followUp.actionId, note: words, answered: true, followUp } });
        const choice = createMcpAlwaysAllowController({ followUp, identity: { server: 'docs', tool: 'write', item: { serverId: 'docs' }, serverTitle: 'Docs',
            decision: { exposed: true, approval: 'ask', effectClass: 'unknown', source: 'server_default' } },
            answerForSession: async () => { requireActionSuccess(told as Parameters<typeof requireActionSuccess>[0]); },
            execute: async () => ({ ok: true, result: {} }) });
        await choice.allow();
        expect(choice.getSnapshot()).toEqual({ status: 'save_failed', answered: true, errorCode: 'approval_request_created', followUp });
        expect(JSON.stringify(told)).not.toContain('MARK-');
    });

    it('tells what an approved Action came to by its code', () => {
        const execution = { executedAtMs: 1, ok: false, errorCode: 'resume_failed', error: words };
        const told = { ...execution, error: 'resume_failed' };
        expect(tell('approval.request.decide', { ok: true, result: { ok: true, status: 'failed', execution } }))
            .toEqual({ ok: true, result: { ok: true, status: 'failed', execution: told } });
        expect(tell('approval.request.get', { ok: true, result: { artifactId: 'ask', request: { status: 'failed', execution } } }))
            .toEqual({ ok: true, result: { artifactId: 'ask', request: { status: 'failed', execution: told } } });
    });
});
