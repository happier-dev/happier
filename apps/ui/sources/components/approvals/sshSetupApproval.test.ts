import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApprovalPreviewSummary } from '@happier-dev/protocol/actions/actionExecutor';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';

const spec = getActionSpec('machines.add.ssh.start');
const actionArgs = { serverId: 'home-a', host: 'build.example.test', username: 'dev', authMode: 'agent' };
const summary = buildApprovalPreviewSummary(spec, actionArgs);
const request = ApprovalRequestV2Schema.parse({
    v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent' }, actionId: spec.id, actionArgs, preview: { summary }, summary,
    executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
        serverId: 'home-a', sessionId: 'session-a', machineId: 'machine-a', actionId: spec.id, requestId: 'request-a' },
});

/** Each App kind picks its SSH transport once at load, so every case loads the App's modules again. */
async function reviewIn(runnerMode: 'tauri' | 'unavailable') {
    vi.resetModules();
    vi.stubEnv('EXPO_PUBLIC_SYSTEM_TASKS_RUNNER_MODE', runnerMode);
    const { readActionApprovalReview, readApprovalCannotRunReason } = await import('./actionApprovalReview');
    const { t } = await import('@/text');
    const { admission } = readActionApprovalReview(request);
    return { status: admission?.status, reason: readApprovalCannotRunReason(admission), t };
}

afterEach(() => { vi.unstubAllEnvs(); });

describe('approving an SSH machine setup', () => {
    it('is possible in the desktop app and names it in a browser, which has no SSH', async () => {
        expect(await reviewIn('tauri')).toMatchObject({ status: 'available', reason: null });
        const browser = await reviewIn('unavailable');
        expect(browser.status).toBe('unavailable');
        expect(browser.reason).toBe(browser.t('approvals.cannotRunSshInBrowser'));
    });

    it('does not send the person to another app when this build turns SSH setup off', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY', 'setup.machine.allowRemoteSshMachineSetup');
        const browser = await reviewIn('unavailable');
        expect(browser.reason).toBe(browser.t('approvals.cannotRun'));
    });
});
