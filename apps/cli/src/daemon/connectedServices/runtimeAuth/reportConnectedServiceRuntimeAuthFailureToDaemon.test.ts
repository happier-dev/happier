import { access } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { configuration } from '@/configuration';
import {
  CONNECTED_SERVICE_RUNTIME_AUTH_FAILURE_REPORT_TIMEOUT_MS,
  reportConnectedServiceRuntimeAuthFailureToDaemon,
  resetConnectedServiceRuntimeAuthFailureReportDedupeForTests,
} from './reportConnectedServiceRuntimeAuthFailureToDaemon';
import { DEFAULT_REQUEST_AUTH_RECOVERY_DEADLINE_MS } from '../requestAuth/ConnectedAccountRequestAuthService';
import { buildRuntimeAuthRecoveryScheduledResult } from './projection/connectedServiceRuntimeAuthRecoveryProjection';
import type { ConnectedServiceRuntimeFailureClassification } from './types';

const classification = {
  kind: 'usage_limit',
  serviceId: 'happier.agent.codex/openai-codex',
  profileId: 'primary',
  groupId: 'team-pool',
  resetsAtMs: null,
  planType: null,
  rateLimits: null,
  source: 'stable_provider_message',
} satisfies ConnectedServiceRuntimeFailureClassification;

describe('reportConnectedServiceRuntimeAuthFailureToDaemon', () => {
  it.each([
    { preference: 'wait', requestedSwitch: undefined, waitsForReset: true },
    { preference: 'inherit', requestedSwitch: undefined, waitsForReset: false },
    { preference: 'wait', requestedSwitch: true, waitsForReset: false },
  ] as const)('reports the reason for an exhausted pool ($preference, requestedSwitch=$requestedSwitch)', async ({
    preference, requestedSwitch, waitsForReset,
  }) => {
    const report = await reportConnectedServiceRuntimeAuthFailureToDaemon({
      sessionId: 'exhausted-pool', classification: { ...classification, quotaScope: 'account' },
      usageLimitRecoveryPreference: preference, requestedSwitch,
      notify: async () => ({ ok: true, result: { status: 'switch_attempted', result: { status: 'no_eligible_member' } } }),
    });
    expect(report.statusMessage).toBe(waitsForReset
      ? 'This account reached its limit. Waiting for its reset, as chosen in the settings.'
      : 'No other account in this pool can be used right now. Waiting for one to become available.');
  });

  it.each(['usage_limit', 'auth_expired', 'refresh_failed', 'account_changed', 'account_disabled', 'permission_denied'] as const)('lets daemon binding authority decline unattributed %s reports', async (kind) => {
    const notify = vi.fn(async () => ({ ok: true, result: { status: 'not_applicable', reason: 'no_connected_service_binding' } }));
    const result = await reportConnectedServiceRuntimeAuthFailureToDaemon({ sessionId: 'native-quota-session',
      classification: { ...classification, kind, profileId: null, groupId: null },
      notify });
    expect(result).toMatchObject({ report: { ok: true, result: { status: 'not_applicable' } } });
    expect(result.recoveryReceipt).toBeUndefined();
    expect(notify).toHaveBeenCalledOnce();
  });
  it('reports every settled failure with a fresh accepted report identity', async () => {
    const reportIds: string[] = [];
    const notify: NonNullable<Parameters<typeof reportConnectedServiceRuntimeAuthFailureToDaemon>[0]['notify']> = async (body) => {
      reportIds.push(body.reportId!);
      return { ok: true, result: { status: 'switch_reason_disabled' },
        recoveryReceipt: { reportId: body.reportId!, attemptId: `attempt:${body.reportId}` } };
    };
    for (const fingerprint of ['usage-limit:claude:unknown:1000:no-reset', 'usage-limit:claude:unknown:1000:no-reset', 'usage-limit:claude:unknown:3000:no-reset']) {
      await reportConnectedServiceRuntimeAuthFailureToDaemon({ sessionId: 'accepted-failure-occurrences',
        classification: { ...classification, runtimeIssueFingerprint: fingerprint }, notify });
    }
    expect(reportIds).toHaveLength(3);
    expect(new Set(reportIds).size).toBe(3);
  });

  it('keeps the local recovery report lifecycle-owned instead of imposing a wall-clock deadline', () => {
    expect(CONNECTED_SERVICE_RUNTIME_AUTH_FAILURE_REPORT_TIMEOUT_MS).toBeNull();
    expect(DEFAULT_REQUEST_AUTH_RECOVERY_DEADLINE_MS).toBeGreaterThan(0);
  });

  it('preserves the daemon stable recovery receipt for exact cancellation projection', async () => {
    const report = await reportConnectedServiceRuntimeAuthFailureToDaemon({
      sessionId: 'sess_receipt',
      classification,
      notify: vi.fn(async () => ({
        ok: true,
        result: { status: 'recovery_action_required' },
        recoveryReceipt: {
          reportId: 'runtime-auth-report:receipt-1',
          attemptId: 'runtime-auth-attempt:receipt-1',
        },
      })),
      createReportId: () => 'runtime-auth-report:receipt-1',
    });

    expect(report).toMatchObject({
      recoveryReceipt: {
        reportId: 'runtime-auth-report:receipt-1',
        attemptId: 'runtime-auth-attempt:receipt-1',
      },
    });
  });

  it('does not emit a legacy launcher-daemon incarnation from the runner environment', async () => {
    const notify = vi.fn(async () => ({ ok: true, result: { status: 'noop' } }));
    const previousGeneration = process.env.HAPPIER_DAEMON_EXECUTION_GENERATION_V1;
    process.env.HAPPIER_DAEMON_EXECUTION_GENERATION_V1 = 'daemon-origin';
    try {
      await reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'session-generation-bound',
        classification,
        notify,
      });

      expect(notify).toHaveBeenCalledWith(expect.not.objectContaining({
        originDaemonExecutionGenerationV1: expect.anything(),
      }), expect.anything());
    } finally {
      if (previousGeneration === undefined) {
        delete process.env.HAPPIER_DAEMON_EXECUTION_GENERATION_V1;
      } else {
        process.env.HAPPIER_DAEMON_EXECUTION_GENERATION_V1 = previousGeneration;
      }
    }
  });

  it('joins concurrent observations independently of legacy daemon environment changes', async () => {
    const notify = vi.fn(async () => ({ ok: true, result: { status: 'noop' } }));
    process.env.HAPPIER_DAEMON_EXECUTION_GENERATION_V1 = 'daemon-old';
    const firstReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
      sessionId: 'session-generation-dedupe',
      classification,
      notify,
    });
    process.env.HAPPIER_DAEMON_EXECUTION_GENERATION_V1 = 'daemon-current';
    const secondReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
      sessionId: 'session-generation-dedupe',
      classification,
      notify,
    });

    await Promise.all([firstReport, secondReport]);
    expect(notify).toHaveBeenCalledOnce();
    delete process.env.HAPPIER_DAEMON_EXECUTION_GENERATION_V1;
  });

  beforeEach(() => {
    resetConnectedServiceRuntimeAuthFailureReportDedupeForTests();
  });

  // Incident Jun-11 H-C / FIX-2: one failed turn can be observed by multiple independent
  // triggers, each calling this shared report path. Dedupe lives HERE — inside the single
  // owner in front of the daemon — keyed on stable identity only (no Date.now-derived
  // retryAfterMs), so all triggers are covered without per-call-site dedupers.
  it('reports successive credential revisions to the daemon as distinct failures', async () => {
    const revisions = ['csr_aaaaaaaaaaaaaaaaaaaaaa', 'csr_bbbbbbbbbbbbbbbbbbbbbb'];
    type NotifyBody = Parameters<NonNullable<Parameters<typeof reportConnectedServiceRuntimeAuthFailureToDaemon>[0]['notify']>>[0];
    const notify = vi.fn(async (body: NotifyBody) => {
      // This mock is the genuine daemon transport boundary; the reporter stays real.
      const observed = body.classification as Readonly<{ expectedCredentialRevision?: string }>;
      return { ok: true, result: observed.expectedCredentialRevision === revisions[0]
        ? { status: 'recovery_superseded', reason: 'source_tuple_mismatch' }
        : { status: 'session_not_found' } };
    });
    const reports = [];
    for (const expectedCredentialRevision of revisions) {
      reports.push(await reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'revision-guarded-session',
        classification: { ...classification, serviceId: 'happier.agent.antigravity/antigravity-account',
          profileId: 'selected-personal', groupId: 'selected-pool', groupGeneration: 7, expectedCredentialRevision },
        notify,
      }));
    }
    expect(notify.mock.calls.map(([body]) => body.classification)).toEqual(revisions.map(expectedCredentialRevision =>
      expect.objectContaining({ expectedCredentialRevision, groupGeneration: 7 })));
    expect(reports[0]!.report).toMatchObject({ result: { status: 'recovery_superseded' } });
    expect(reports[1]!.report).toMatchObject({ result: { status: 'session_not_found' } });
  });

  describe('stable report dedupe', () => {
    const limitClassification = {
      kind: 'usage_limit',
      serviceId: 'claude-subscription',
      profileId: 'pinned-profile',
      groupId: null,
      resetsAtMs: 1_781_221_200_000,
      planType: null,
      rateLimits: null,
      source: 'provider_runtime_marker',
    } as const;

    it('reports a new failed retry after the previous report settles', async () => {
      const notify = vi.fn(async () => ({ ok: true, result: { status: 'session_not_found' } }));

      const first = await reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_1',
        switchesThisTurn: 0,
        // Volatile per-trigger timing must not defeat the dedupe key.
        classification: { ...limitClassification, retryAfterMs: 11_438_034 },
        notify,
      });
      const second = await reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_1',
        switchesThisTurn: 0,
        classification: { ...limitClassification, retryAfterMs: 11_437_958 },
        notify,
      });

      expect(notify).toHaveBeenCalledTimes(2);
      expect(second).toEqual(first);
    });

    it('coalesces concurrent duplicate reports onto one in-flight daemon call', async () => {
      let resolveNotify!: (value: unknown) => void;
      const notify = vi.fn(() => new Promise<unknown>((resolve) => {
        resolveNotify = resolve;
      }));

      const firstPromise = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_concurrent',
        switchesThisTurn: 0,
        classification: limitClassification,
        notify,
      });
      const secondPromise = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_concurrent',
        switchesThisTurn: 0,
        classification: limitClassification,
        notify,
      });
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
      resolveNotify({ ok: true, result: { status: 'noop' } });
      const [first, second] = await Promise.all([firstPromise, secondPromise]);

      expect(notify).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
    });

    it.each([false, true])('coalesces a reset clock crossing the minute edge with an accepted failure: %s', async hasFingerprint => {
      const notify = vi.fn(async () => ({ ok: true, result: { status: 'noop' } }));
      await Promise.all([119_000, 120_000].map(resetsAtMs => reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'clock-edge-failure-report',
        classification: { ...limitClassification, resetsAtMs,
          ...(hasFingerprint ? { runtimeIssueFingerprint: `usage-limit:codex:failed-turn:1000:${resetsAtMs}` } : {}) },
        notify,
      })));
      expect(notify).toHaveBeenCalledOnce();
    });

    it('does not suppress reports with a different stable identity', async () => {
      const notify = vi.fn(async () => ({ ok: true, result: { status: 'noop' } }));

      const firstReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_2',
        switchesThisTurn: 0,
        classification: limitClassification,
        notify,
      });
      const secondReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_2',
        switchesThisTurn: 0,
        classification: { ...limitClassification, kind: 'auth_expired' },
        notify,
      });
      await Promise.all([firstReport, secondReport]);

      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('does not coalesce failures from different organizations of the same provider user', async () => {
      const notify = vi.fn(async () => ({ ok: true, result: { status: 'noop' } }));
      await Promise.all(['org-one', 'org-two'].map(sourceProviderOrganizationId =>
        reportConnectedServiceRuntimeAuthFailureToDaemon({ sessionId: 'session-org',
          classification: { ...limitClassification, sourceProviderAccountId: 'same-user', sourceProviderOrganizationId },
          notify,
        })));
      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('does not suppress usage-limit reports from different source provider accounts', async () => {
      const notify = vi.fn(async () => ({ ok: true, result: { status: 'noop' } }));

      const firstReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_source_account',
        switchesThisTurn: 0,
        classification: {
          ...limitClassification,
          sourceProviderAccountId: 'acct-a',
        },
        notify,
      });
      const secondReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_source_account',
        switchesThisTurn: 0,
        classification: {
          ...limitClassification,
          sourceProviderAccountId: 'acct-b',
        },
        notify,
      });
      await Promise.all([firstReport, secondReport]);

      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('does not suppress usage-limit reports from different failure-time group generations', async () => {
      const notify = vi.fn(async () => ({ ok: true, result: { status: 'noop' } }));

      const firstReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_generation',
        switchesThisTurn: 0,
        classification: {
          ...limitClassification,
          sourceProviderAccountId: 'acct-a',
          groupGeneration: 41,
        },
        notify,
      });
      const secondReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_generation',
        switchesThisTurn: 0,
        classification: {
          ...limitClassification,
          sourceProviderAccountId: 'acct-a',
          groupGeneration: 42,
        },
        notify,
      });
      await Promise.all([firstReport, secondReport]);

      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('does not suppress reports for different failing access token fingerprints', async () => {
      const notify = vi.fn(async () => ({ ok: true, result: { status: 'noop' } }));

      const firstReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_failing_token_fingerprint',
        switchesThisTurn: 0,
        classification: {
          ...limitClassification,
          failingAccessTokenFingerprint: 'sha256:old-failed-token',
        },
        notify,
      });
      const secondReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_failing_token_fingerprint',
        switchesThisTurn: 0,
        classification: {
          ...limitClassification,
          failingAccessTokenFingerprint: 'sha256:new-failed-token',
        },
        notify,
      });
      await Promise.all([firstReport, secondReport]);

      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('joins concurrent observations with the same failing access token fingerprint', async () => {
      const notify = vi.fn(async () => ({ ok: true, result: { status: 'noop' } }));

      const firstReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_same_failing_token_fingerprint',
        switchesThisTurn: 0,
        classification: {
          ...limitClassification,
          failingAccessTokenFingerprint: 'sha256:failed-token',
        },
        notify,
      });
      const secondReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_same_failing_token_fingerprint',
        switchesThisTurn: 0,
        classification: {
          ...limitClassification,
          failingAccessTokenFingerprint: 'sha256:failed-token',
        },
        notify,
      });
      await Promise.all([firstReport, secondReport]);

      expect(notify).toHaveBeenCalledTimes(1);
    });

    it('joins concurrent observations on sanitized provider identity', async () => {
      const notify = vi.fn(async () => ({ ok: true, result: { status: 'noop' } }));

      const firstReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_sanitized',
        switchesThisTurn: 0,
        classification: {
          ...limitClassification,
          providerLimitId: 'Bearer raw-token-a',
        },
        notify,
      });
      const secondReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_sanitized',
        switchesThisTurn: 0,
        classification: {
          ...limitClassification,
          providerLimitId: 'Bearer raw-token-b',
        },
        notify,
      });
      await Promise.all([firstReport, secondReport]);

      expect(notify).toHaveBeenCalledTimes(1);
    });

    it('does not suppress reports with different stable recovery actions', async () => {
      const notify = vi.fn(async () => ({ ok: true, result: { status: 'noop' } }));

      const firstReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_recovery_action',
        switchesThisTurn: 0,
        classification: {
          ...limitClassification,
          recoveryAction: { kind: 'provider_state_sharing_required' },
        },
        notify,
      });
      const secondReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_recovery_action',
        switchesThisTurn: 0,
        classification: {
          ...limitClassification,
          recoveryAction: { kind: 'quota_recovery_required' },
        },
        notify,
      });
      await Promise.all([firstReport, secondReport]);

      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('treats a changed switchesThisTurn as a new failure generation (not a duplicate)', async () => {
      const notify = vi.fn(async () => ({ ok: true, result: { status: 'noop' } }));

      const firstReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_4',
        switchesThisTurn: 0,
        classification: limitClassification,
        notify,
      });
      const secondReport = reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: 'sess_dedupe_4',
        switchesThisTurn: 1,
        classification: limitClassification,
        notify,
      });
      await Promise.all([firstReport, secondReport]);

      expect(notify).toHaveBeenCalledTimes(2);
    });

  });

  it('preserves typed runtime-auth recovery diagnostics returned by the daemon', async () => {
    const scheduled = buildRuntimeAuthRecoveryScheduledResult({
      classification,
      recovery: {
        status: 'scheduled',
        retryable: true,
        attemptCount: 1,
        maxAttempts: 3,
        nextRetryAtMs: 1234,
      },
    });
    const notify = vi.fn(async () => ({
      ok: true,
      result: scheduled,
    }));

    const report = await reportConnectedServiceRuntimeAuthFailureToDaemon({
      sessionId: 'sess_1',
      switchesThisTurn: 2,
      classification,
      notify,
    });

    expect(notify).toHaveBeenCalledWith({
      reportId: expect.stringMatching(/^runtime-auth-report:/),
      sessionId: 'sess_1',
      switchesThisTurn: 2,
      classification,
    }, {
      timeoutMs: CONNECTED_SERVICE_RUNTIME_AUTH_FAILURE_REPORT_TIMEOUT_MS,
    });
    expect(report.handled).toBe(true);
    expect(report.statusCode).toBe('recovery_retry_scheduled');
    expect(report.uxDiagnostic).toEqual(scheduled.uxDiagnostic);
    expect(report.projection?.transcriptEvent).toEqual(scheduled.transcriptEvent);
    expect(report.projection?.nextRetryAtMs).toBe(1234);
  });

  it('sends a sanitized classification in the local daemon notification body', async () => {
    const notify = vi.fn(async (_body: unknown, _options?: unknown) => ({
      ok: true,
      result: { status: 'recovery_retry_scheduled' },
    }));

    await reportConnectedServiceRuntimeAuthFailureToDaemon({
      sessionId: 'sess_sanitized_notify',
      switchesThisTurn: 1,
      classification: {
        ...classification,
        providerLimitId: 'Bearer raw-token',
        planType: 'secret-enterprise-plan',
        action: { kind: 'open_url', url: 'https://example.com/recover?api_key=secret' },
        accessToken: 'secret-access-token',
        rawProviderPayload: { body: 'raw-provider-body' },
      },
      notify,
    });

    const body = notify.mock.calls[0]?.[0];
    expect(body).toMatchObject({
      sessionId: 'sess_sanitized_notify',
      switchesThisTurn: 1,
      classification: {
        ...classification,
        providerLimitId: null,
        planType: null,
        action: null,
      },
    });
    expect(JSON.stringify(body)).not.toContain('raw-token');
    expect(JSON.stringify(body)).not.toContain('secret-enterprise-plan');
    expect(JSON.stringify(body)).not.toContain('api_key=secret');
    expect(JSON.stringify(body)).not.toContain('secret-access-token');
    expect(JSON.stringify(body)).not.toContain('raw-provider-body');
  });

  it('drops malformed classifications before notifying the daemon', async () => {
    const notify = vi.fn(async () => ({
      ok: true,
      result: { status: 'recovery_retry_scheduled' },
    }));

    const report = await reportConnectedServiceRuntimeAuthFailureToDaemon({
      sessionId: 'sess_invalid_classification',
      switchesThisTurn: 1,
      classification: {
        kind: 'usage_limit',
        // Missing required serviceId/source means the sender cannot prove this body is safe.
        accessToken: 'secret-access-token',
        rawProviderPayload: { body: 'raw-provider-body' },
      },
      notify,
      logger: { debug: vi.fn() },
    });

    expect(report).toEqual({
      handled: false,
      report: null,
      statusCode: null,
      statusMessage: null,
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it('forwards an explicit custom resume prompt mode through the default daemon report body', async () => {
    const notify = vi.fn(async () => ({
      ok: true,
      result: { status: 'recovery_retry_scheduled' },
    }));

    const report = await reportConnectedServiceRuntimeAuthFailureToDaemon({
      sessionId: 'sess_custom_resume',
      switchesThisTurn: 2,
      classification,
      resumePromptMode: 'custom',
      notify,
    });

    expect(notify).toHaveBeenCalledWith({
      reportId: expect.stringMatching(/^runtime-auth-report:/),
      sessionId: 'sess_custom_resume',
      switchesThisTurn: 2,
      classification,
      resumePromptMode: 'custom',
    }, {
      timeoutMs: CONNECTED_SERVICE_RUNTIME_AUTH_FAILURE_REPORT_TIMEOUT_MS,
    });
    expect(report).toMatchObject({
      resumePromptMode: 'custom',
    });
  });

  it('drops malformed resume prompt modes before reporting to the daemon', async () => {
    const notify = vi.fn(async () => ({
      ok: true,
      result: { status: 'recovery_retry_scheduled' },
    }));

    const report = await reportConnectedServiceRuntimeAuthFailureToDaemon({
      sessionId: 'sess_malformed_resume',
      switchesThisTurn: 1,
      classification,
      resumePromptMode: 'later',
      notify,
    });

    expect(notify).toHaveBeenCalledWith({
      reportId: expect.stringMatching(/^runtime-auth-report:/),
      sessionId: 'sess_malformed_resume',
      switchesThisTurn: 1,
      classification,
    }, {
      timeoutMs: CONNECTED_SERVICE_RUNTIME_AUTH_FAILURE_REPORT_TIMEOUT_MS,
    });
    expect(report).not.toHaveProperty('resumePromptMode');
  });

  it('does not abort a healthy runtime-auth recovery because its fan-out outlasts a fixed deadline', async () => {
    const notify = vi.fn(async () => ({
      ok: true,
      result: {
        status: 'switch_attempted',
        result: { status: 'switched', activeProfileId: 'backup', generation: 2 },
      },
    }));

    await reportConnectedServiceRuntimeAuthFailureToDaemon({
      sessionId: 'sess_1',
      switchesThisTurn: 0,
      classification,
      notify,
    });

    expect(notify).toHaveBeenCalledWith(expect.any(Object), {
      timeoutMs: CONNECTED_SERVICE_RUNTIME_AUTH_FAILURE_REPORT_TIMEOUT_MS,
    });
  });

  it('reports the next failure after a daemon transport error without staging files', async () => {
    const logger = { debug: vi.fn() };
    const response = { ok: true, result: { status: 'not_applicable' } };
    const notify = vi.fn(async () => response)
      .mockRejectedValueOnce(new Error('daemon unavailable'));
    const input = {
      sessionId: 'session-daemon-transport-error',
      classification,
      notify,
      logger,
    };

    await expect(reportConnectedServiceRuntimeAuthFailureToDaemon(input)).resolves.toEqual({
      handled: false,
      report: null,
      statusCode: null,
      statusMessage: null,
    });
    expect(logger.debug).toHaveBeenCalled();
    await expect(access(join(configuration.activeServerDir, 'connected-service-runtime-auth-report-outbox')))
      .rejects.toMatchObject({ code: 'ENOENT' });
    expect(notify).toHaveBeenCalledOnce();

    await expect(reportConnectedServiceRuntimeAuthFailureToDaemon(input)).resolves.toMatchObject({
      report: response,
    });
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('never logs a raw local path, secret, resume id, or stack from a report failure', async () => {
    const logger = { debug: vi.fn() };
    const raw = Object.assign(
      new Error(
        "EACCES: permission denied, open '/Users/someone/work/.happier/runtime-auth.json'"
        + ' authorization=Bearer sk-abcdefghijklmnop resumeId=codex-thread-9911',
      ),
      { code: 'EACCES' },
    );
    const notify = vi.fn(async () => {
      throw raw;
    });

    await expect(reportConnectedServiceRuntimeAuthFailureToDaemon({
      sessionId: 'sess_1',
      classification,
      notify,
      logger,
    })).resolves.toMatchObject({ handled: false });

    expect(logger.debug).toHaveBeenCalled();
    const logged = logger.debug.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expect(logged).not.toContain('/Users/someone/work');
    expect(logged).not.toContain('sk-abcdefghijklmnop');
    expect(logged).not.toContain('codex-thread-9911');
    expect(logged).not.toContain('reportConnectedServiceRuntimeAuthFailureToDaemon.test');
    expect(logged).toContain('EACCES');
  });
});
