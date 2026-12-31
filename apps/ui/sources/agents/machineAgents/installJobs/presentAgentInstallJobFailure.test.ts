import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(vi.fn());
});

import { formatResetAtTime } from '@/utils/time/formatResetAtTime';

import { AgentInstallJobRpcError } from './api';
import { presentAgentInstallJobFailure, presentAgentInstallJobRpcFailure } from './presentAgentInstallJobFailure';

describe('agent install failure presentation', () => {
    it('offers memory recovery only for a typed vendor kill and keeps diagnostics private', () => {
        const failure = { kind: 'failed', code: 'install_failed', stepId: 'cli', message: 'private installer diagnostic',
            failureCause: { phase: 'agent.install.vendor', nativeErrorReason: 'killed', errorClass: 'Error', errorCode: null, httpStatus: null } } as const;
        expect(presentAgentInstallJobFailure(failure)).toMatchObject({
            body: 'agentInstallJob.vendorKilledBody machineAgents.failedKept', recovery: { kind: 'retry' },
        });
        const other = presentAgentInstallJobFailure({ ...failure, failureCause: { ...failure.failureCause, phase: 'agent.install.download' } });
        expect(other.body).not.toContain('vendorKilledBody');
        expect(other.body).not.toContain(failure.message);
    });

    it.each(['ENOTFOUND', 'ETIMEDOUT'])('shows the typed download cause %s while keeping private diagnostics out', errorCode => {
        const failure = { kind: 'failed' as const, code: 'download_failed' as const, stepId: 'cli', message: 'private URL and installer path',
            failureCause: { phase: 'agent.install.download', errorClass: 'Error' as const, errorCode, httpStatus: null } };
        const presented = presentAgentInstallJobFailure(failure);
        expect(presented.body).toContain(errorCode);
        expect(presented.body).not.toContain(failure.message);
        expect(presented.recovery.kind).toBe('retry');
    });

    it.each([
        ['libatomic.so.1', 'apt-get', 'agentInstallJob.missingLibraryInstallBody(library=libatomic.so.1,command=sudo apt-get install -y libatomic1)'],
        ['libatomic.so.1', undefined, 'agentInstallJob.missingLibraryBody(library=libatomic.so.1)'],
        ['libatomic.so.1', 'unlisted', 'agentInstallJob.missingLibraryBody(library=libatomic.so.1)'],
        ['libstdc::.so.6', 'apt-get', 'agentInstallJob.missingLibraryBody(library=libstdc++.so.6)'],
    ])('names the missing system library %s and only a known command (%s)', (nativeErrorCode, nativeErrorReason, body) => {
        expect(presentAgentInstallJobFailure({ kind: 'failed', code: 'install_failed', stepId: 'cli', message: 'raw loader output',
            failureCause: { phase: 'agent.install.system_library', errorClass: 'Error', errorCode: null, httpStatus: null,
                nativeErrorCode, ...(nativeErrorReason ? { nativeErrorReason } : {}) } })).toMatchObject({
            title: 'agentInstallJob.failed', body: `${body} machineAgents.failedKept`, recovery: { kind: 'retry' },
        });
    });

    it('preserves the recovery cause for refused installation changes', () => {
        for (const [code, body] of [
            ['in_use', 'agentInstallJob.inUseBody'],
            ['not_managed', 'agentInstallJob.notManagedBody'],
            ['definition_version_changed', 'agentInstallJob.definitionChangedBody'],
            ['member_install_unavailable', 'agentInstallJob.jobMissingBody'],
        ]) {
            expect(presentAgentInstallJobRpcFailure(new AgentInstallJobRpcError(code)).body).toBe(body);
        }
        expect(presentAgentInstallJobFailure({ kind: 'failed', code: 'in_use', stepId: 'cli', message: 'Installer step failed.' }))
            .toMatchObject({ body: 'agentInstallJob.inUseBody machineAgents.failedKept', recovery: { kind: 'retry' } });
        expect(presentAgentInstallJobFailure({ kind: 'failed', code: 'not_managed', stepId: 'cli', message: 'Installer step failed.' }))
            .toMatchObject({ body: 'agentInstallJob.notManagedBody machineAgents.failedKept', recovery: { kind: 'chooseAgent' } });
    });

    it('shows the typed refusal code when no specific recovery presentation exists', () => {
        for (const code of ['install_unavailable', 'RPC_FORBIDDEN']) {
            expect(presentAgentInstallJobRpcFailure(new AgentInstallJobRpcError(code)).body).toContain(code);
        }
    });

    it('asks a manager only when the daemon returns that remedy', () => {
        const error = AgentInstallJobRpcError.fromFailure({ errorCode: 'member_install_unavailable', error: 'Member install unavailable',
            details: { agentIsolationRefusal: { phase: 'native_execution_preparation', reason: 'member_setup_required',
                remedy: { kind: 'ask_machine_manager' } } } });
        expect(presentAgentInstallJobRpcFailure(error)).toMatchObject({ body: 'errors.agentIsolationMemberSetupAskManager' });
        expect(presentAgentInstallJobRpcFailure(error)).not.toHaveProperty('securityTarget');
    });

    it('says why the computer started no install', () => {
        for (const [reason, body] of [
            ['daemon_stopping', 'agentInstallJob.daemonStoppingBody'],
            ['account_unconfirmed', 'agentInstallJob.accountUnconfirmedBody'],
            ['previous_install_unfinished', 'agentInstallJob.previousUnfinishedBody'],
            ['agent_not_registered', 'agentInstallJob.jobMissingBody (agent_not_registered)'],
        ] as const) {
            expect(presentAgentInstallJobRpcFailure(new AgentInstallJobRpcError('install_unavailable', 'install_unavailable', reason)))
                .toMatchObject({ code: 'install_unavailable', body });
        }
    });

    it('explains an extraction size refusal without exposing raw paths', () => {
        expect(presentAgentInstallJobFailure({ kind: 'failed', code: 'archive_expanded_byte_limit', stepId: 'cli', message: 'Extraction failed in C:\\private\\install.log.' })).toMatchObject({
            body: 'agentInstallJob.archiveExpandedByteLimitBody machineAgents.failedKept',
        });
    });

    it('distinguishes unavailable job operations from an unreachable machine without inventing an install outcome', () => {
        expect(presentAgentInstallJobRpcFailure(new AgentInstallJobRpcError('unavailable'))).toMatchObject({
            title: 'agentInstallJob.jobUnavailable', body: 'agentInstallJob.jobUnavailableBody',
        });
        expect(presentAgentInstallJobRpcFailure(new AgentInstallJobRpcError('request_failed'))).toMatchObject({
            title: 'agentInstallJob.machineUnreachable', body: 'agentInstallJob.unreachableBody',
        });
        expect(presentAgentInstallJobRpcFailure(new AgentInstallJobRpcError('invalid_response'))).toMatchObject({
            title: 'agentInstallJob.jobUnavailable', body: 'agentInstallJob.jobMissingBody (invalid_response)',
        });
        expect(presentAgentInstallJobRpcFailure(new AgentInstallJobRpcError('server_unreachable'))).toMatchObject({
            title: 'agentInstallJob.jobUnavailable', body: 'agentInstallJob.jobMissingBody (server_unreachable)',
        });
        expect(presentAgentInstallJobRpcFailure(new AgentInstallJobRpcError('install_unavailable'))).toMatchObject({
            title: 'agentInstallJob.jobUnavailable', body: 'agentInstallJob.jobMissingBody (install_unavailable)',
        });
        expect(presentAgentInstallJobRpcFailure(new Error('Unacknowledged request'))).toMatchObject({
            title: 'agentInstallJob.jobUnavailable', body: 'agentInstallJob.jobMissingBody',
        });
        expect(presentAgentInstallJobRpcFailure(new AgentInstallJobRpcError('job_not_found'))).toMatchObject({
            title: 'agentInstallJob.jobMissing', body: 'agentInstallJob.jobMissingBody',
        });
    });

    it('keeps raw vendor diagnostics out of primary copy and offers only an available recovery', () => {
        const failure = { kind: 'failed', code: 'update_not_available', stepId: 'cli', message: 'raw vendor output', guideUrl: 'https://example.com/install' } as const;
        expect(presentAgentInstallJobFailure(failure)).toMatchObject({
            body: 'agentInstallJob.updateBody machineAgents.failedKept', recovery: { kind: 'guide', guideUrl: failure.guideUrl },
        });
        expect(presentAgentInstallJobFailure({ ...failure, guideUrl: undefined }).recovery.kind).toBe('chooseAgent');
    });

    it('says the download source is rate-limited and when to retry, in local time rather than the raw reset', () => {
        const resetIso = '2026-10-19T14:20:00.000Z';
        const failure = {
            kind: 'failed', code: 'rate_limited', stepId: 'download',
            message: `The GitHub API rate limit has been reached. Try again after ${resetIso}.`,
        } as const;
        const presented = presentAgentInstallJobFailure(failure);
        expect(presented).toMatchObject({
            code: 'rate_limited', title: 'agentInstallJob.rateLimited',
            recovery: { kind: 'retry', label: 'agentInstallJob.retry' },
        });
        expect(presented.body).toBe(`agentInstallJob.rateLimitedBody(time=${formatResetAtTime(Date.parse(resetIso))}) machineAgents.failedKept`);
        expect(presented.body).not.toContain(resetIso);
    });

    it('does not invent a retry time when the rate-limit message names none', () => {
        const presented = presentAgentInstallJobFailure({
            kind: 'failed', code: 'rate_limited', stepId: 'download',
            message: 'GitHub\'s API rate limit has been reached. Wait for GitHub to reset it, then try again.',
        });
        expect(presented).toMatchObject({ title: 'agentInstallJob.rateLimited', body: 'agentInstallJob.rateLimitedBodyNoTime machineAgents.failedKept' });
    });
});
