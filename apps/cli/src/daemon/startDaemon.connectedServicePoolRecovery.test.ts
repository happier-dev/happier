import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTimeout as yieldToFilesystem } from 'node:timers/promises';
import { createConnectedServicePoolRecoveryFixture, POOL_RECOVERY_START_MS } from './testkit/connectedServicePoolRecovery.testkit';

describe('composed connected-service pool recovery (synthetic boundaries)', () => {
  const fixtures: Awaited<ReturnType<typeof createConnectedServicePoolRecoveryFixture>>[] = [];
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(POOL_RECOVERY_START_MS); });
  afterEach(async () => {
    for (const fixture of fixtures.splice(0)) await fixture.dispose();
    vi.unstubAllGlobals(); vi.useRealTimers();
  });
  async function setup(input: Parameters<typeof createConnectedServicePoolRecoveryFixture>[0] = {}) {
    const fixture = await createConnectedServicePoolRecoveryFixture(input);
    fixtures.push(fixture);
    return fixture;
  }
  async function failWithClock(fixture: Awaited<ReturnType<typeof setup>>) {
    let completed = false;
    const failure = fixture.fail().finally(() => { completed = true; });
    // waitFor advances fake timers after asynchronous durable-store writes have settled.
    await vi.waitFor(() => expect(completed).toBe(true), { timeout: 10_000, interval: 20 });
    return await failure;
  }
  async function advanceClock(milliseconds: number, until?: () => boolean) {
    // Real durable-store I/O must finish between ticks; one large fake-clock jump
    // would expire the file lock while its asynchronous acquisition is running.
    for (let elapsed = 0; elapsed < milliseconds; elapsed += 100) {
      await vi.advanceTimersByTimeAsync(Math.min(100, milliseconds - elapsed));
      await yieldToFilesystem(1);
      if (until?.()) return;
    }
  }
  function expectContinued(fixture: Awaited<ReturnType<typeof setup>>) {
    expect(fixture.providerRequests.length, JSON.stringify({ results: fixture.results,
      intents: fixture.scheduler().hydratePassive().map(({ status, nextRetryAtMs, attemptCount, lastError }) => ({ status, nextRetryAtMs, attemptCount, lastError })),
    })).toBeGreaterThan(0);
    for (const session of fixture.sessions) {
      const id = session.happySessionId!;
      expect(fixture.applied.get(id), JSON.stringify({ sessionId: id, results: fixture.results,
        intents: fixture.scheduler().hydratePassive(), diagnostics: fixture.diagnostics })).not.toBe(fixture.failedProfile);
      expect(fixture.applied.get(id), `selected account for ${id}`).toBe('B');
      expect(fixture.applied.get(id)).toBe(fixture.group().activeProfileId);
      expect(fixture.registry.getBySessionId(id)?.activeBindings[0]?.profileId).toBe(fixture.group().activeProfileId);
      expect(fixture.prompts.filter(prompt => prompt.sessionId === id).map(prompt => prompt.message), `continuation for ${id}: ${JSON.stringify({ results: fixture.results, intents: fixture.scheduler().hydratePassive(), diagnostics: fixture.diagnostics })}`)
        .toContain('Usage limits are lifted. Continue where you left off.');
    }
    expect(fixture.diagnostics.filter(event => event.event === 'runtime_auth_recovery_dead_letter')).toEqual([]);
  }
  async function expectSettledAfterProviderOutput(fixture: Awaited<ReturnType<typeof setup>>) {
    // Prompt custody precedes handler settlement. The synthetic provider emits
    // its outcome only after the switched target is available to the proof reader.
    await vi.waitFor(() => expect(fixture.scheduler().hydratePassive()[0]?.status).toBe('resumed_awaiting_proof'));
    const settled = await fixture.proveProviderActivity();
    expect(settled).toHaveLength(1);
    expect(settled[0]?.status).toBe('recovered');
    expect(fixture.providerCompletions.some(completion => completion.sessionId === fixture.sessions[0]!.happySessionId)).toBe(true);
    const promptCount = fixture.prompts.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fixture.prompts).toHaveLength(promptCount);
    expect(fixture.scheduler().hydratePassive().every(intent => intent.status === 'recovered')).toBe(true);
    expect(fixture.diagnostics.filter(event => event.event === 'runtime_auth_recovery_dead_letter')).toEqual([]);
  }

  it.each(['five_hour', 'seven_day'] as const)('switches twelve sessions and sends usage continuation after %s exhaustion', async window => {
    const fixture = await setup({ window });
    await fixture.fail();
    await vi.advanceTimersByTimeAsync(5_000);
    expectContinued(fixture);
    await expectSettledAfterProviderOutput(fixture);
  });

  it('durably validates the seven-day failure before publishing its terminal turn and continuation', async () => {
    const fixture = await setup({ window: 'seven_day', deferTurnDelivery: true });
    await fixture.fail();
    const sessionId = fixture.sessions[0]!.happySessionId!;
    expect(fixture.rawSessions.get(sessionId)?.latestTurnStatus).toBe('in_progress');
    const queuedFailure = (await fixture.sessionMutations()).map(mutation => mutation.payload)
      .find(mutation => mutation.action === 'fail');
    expect(queuedFailure?.issue?.usageLimit).toMatchObject({
      providerLimitId: 'seven_day', resetAtMs: fixture.resetAt + 86_400_000,
      connectedService: { serviceId: 'claude-subscription', profileId: 'A' },
    });
    expect(queuedFailure?.issue?.usageLimit).not.toHaveProperty('providerObservedAtMs');
    expect(queuedFailure?.issue?.usageLimit).not.toHaveProperty('sourcedFromSidechain');
    await fixture.releaseTurnDelivery();
    expect(await fixture.sessionDeadLetters()).toEqual([]);
    expect(fixture.rawSessions.get(sessionId)).toMatchObject({
      latestTurnStatus: 'failed', lastRuntimeIssue: { usageLimit: {
        providerLimitId: 'seven_day', resetAtMs: fixture.resetAt + 86_400_000,
        connectedService: { serviceId: 'claude-subscription', profileId: 'A' },
      } },
    });
    await advanceClock(5_000);
    await vi.waitFor(() => expectContinued(fixture), { timeout: 5_000, interval: 20 });
    await expectSettledAfterProviderOutput(fixture);
  });

  it('recovers twelve sessions after a sixty-second Happier 503 burst', async () => {
    const fixture = await setup({ serverOutageMs: 60_000 });
    // Initial load retries sleep on the injected clock while the server is unavailable.
    await failWithClock(fixture);
    expect(fixture.prompts).toEqual([]);
    await advanceClock(120_000, () => fixture.prompts.length === fixture.sessions.length);
    await vi.waitFor(() => expectContinued(fixture), { timeout: 5_000, interval: 20 });
    expect(fixture.diagnostics).toContainEqual(expect.objectContaining({ reason: 'local_server_storm' }));
    expect(fixture.scheduler().hydratePassive()[0]?.attemptCount).toBeLessThan(5);
    await expectSettledAfterProviderOutput(fixture);
  });

  it('attributes a shared-home failure to A-prime despite stale A spawn metadata', async () => {
    const fixture = await setup({ drift: true });
    await fixture.fail();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fixture.group().members.find(member => member.profileId === 'A-prime')?.state.quotaExhaustedUntilMs)
      .toBeGreaterThan(POOL_RECOVERY_START_MS);
    expect(fixture.group().members.find(member => member.profileId === 'A')?.state.quotaExhaustedUntilMs).toBeUndefined();
    expectContinued(fixture);
    await expectSettledAfterProviderOutput(fixture);
  });

  it('rehydrates the recovery scheduler during the server outage', async () => {
    const fixture = await setup({ serverOutageMs: 60_000 });
    await failWithClock(fixture);
    const restored = await fixture.rehydrateScheduler();
    expect(restored).toHaveLength(1);
    expect(restored[0]?.classification.profileId).toBe('A');
    await advanceClock(120_000, () => fixture.prompts.length === fixture.sessions.length);
    await vi.waitFor(() => expectContinued(fixture), { timeout: 5_000, interval: 20 });
    expect(fixture.diagnostics).toContainEqual(expect.objectContaining({ reason: 'local_server_storm' }));
    expect(fixture.scheduler().hydratePassive()[0]?.attemptCount).toBeLessThan(5);
    await expectSettledAfterProviderOutput(fixture);
  });

  it('selects a replacement when the hard-limit quota probe is unavailable', async () => {
    const fixture = await setup({ quotaProbeUnavailable: true });
    await fixture.fail();
    expect(fixture.group().activeProfileId).toBe('B');
    expect(fixture.applied.get(fixture.sessions[0]!.happySessionId!)).toBe('B');
  });

  it('visibly waits for the earliest exhausted-member reset then continues all sessions', async () => {
    const fixture = await setup({ allExhausted: true });
    await fixture.fail();
    const waiting = fixture.scheduler().hydratePassive()[0];
    expect(waiting?.status).toBe('waiting');
    expect(waiting?.nextRetryAtMs).toBe(fixture.resetAt);
    const visible: unknown[] = [];
    await fixture.scheduler().drainPendingVisibleEvents(async delivery => { visible.push(delivery.transcriptEvent); });
    expect(visible.length, 'waiting must have a deliverable user-visible status').toBeGreaterThan(0);
    expect(fixture.prompts).toEqual([]);
    await advanceClock(125_000, () => fixture.prompts.length === fixture.sessions.length);
    await vi.waitFor(() => expectContinued(fixture), { timeout: 5_000, interval: 20 });
    await expectSettledAfterProviderOutput(fixture);
  });
  it('resumes on the failed account when it reopens days before the other members', async () => {
    const fixture = await setup({ allExhausted: true, failedResetsFirst: true });
    await fixture.fail();
    const waiting = fixture.scheduler().hydratePassive()[0];
    expect(waiting?.status).toBe('waiting');
    expect(waiting?.nextRetryAtMs).toBe(fixture.resetAt);
    expect(fixture.prompts).toEqual([]);
    await advanceClock(185_000, () => fixture.prompts.length === fixture.sessions.length);
    await vi.waitFor(() => expect(fixture.prompts, JSON.stringify({ results: fixture.results.slice(-2),
      intents: fixture.scheduler().hydratePassive().slice(0, 1) })).toHaveLength(fixture.sessions.length),
    { timeout: 5_000, interval: 20 });
    expect(fixture.group().activeProfileId).toBe(fixture.failedProfile);
    for (const session of fixture.sessions) {
      expect(fixture.applied.get(session.happySessionId!)).toBe(fixture.failedProfile);
    }
    await expectSettledAfterProviderOutput(fixture);
  });

  it('continues every parked session as soon as the user switches the pool to a usable account', async () => {
    const fixture = await setup({ allExhausted: true });
    await fixture.fail();
    const [waiting] = fixture.scheduler().hydratePassive();
    expect(waiting).toMatchObject({ status: 'waiting', nextRetryAtMs: fixture.resetAt });

    fixture.reopenMember('B');
    await advanceClock(60_000);
    expect(fixture.prompts).toEqual([]);
    await fixture.switchManually('B');
    await vi.waitFor(() => expect(fixture.prompts.map(prompt => prompt.sessionId).sort(), JSON.stringify({
      results: fixture.results.slice(-1), intents: fixture.scheduler().hydratePassive() }))
      .toEqual(fixture.sessions.map(session => session.happySessionId).sort()),
    { timeout: 5_000, interval: 20 });
    expect(Date.now()).toBeLessThan(fixture.resetAt);
    expect(fixture.group().activeProfileId).toBe('B');
    await expectSettledAfterProviderOutput(fixture);
  });

  it('leaves a parked session waiting when the pool re-applies the account that failed', async () => {
    const fixture = await setup({ allExhausted: true });
    await fixture.fail();
    const [waiting] = fixture.scheduler().hydratePassive();
    const resultCount = fixture.results.length;
    await fixture.switchManually(fixture.failedProfile);
    await advanceClock(1_000);
    expect(fixture.results).toHaveLength(resultCount);
    expect(fixture.scheduler().hydratePassive()[0]).toEqual(waiting);
  });

  it('records a missing usage limiter on Check limit now without extending the original wait', async () => {
    const fixture = await setup({ allExhausted: true, failedResetsFirst: true });
    await fixture.fail();
    const [waiting] = fixture.scheduler().hydratePassive();
    expect(waiting?.nextRetryAtMs).toBe(fixture.resetAt);

    // Model a missed failure write followed by a persisted independent failure.
    await vi.advanceTimersByTimeAsync(10_000);
    const observedAtMs = Date.now();
    const rateLimitedUntilMs = observedAtMs + 5_000;
    await fixture.replaceFailedMemberState({
      v: 1, lastFailureKind: 'rate_limit', lastObservedAtMs: observedAtMs, rateLimitedUntilMs,
    });
    await fixture.scheduler().wake({ sessionId: waiting!.sessionId, reason: 'manual' });

    expect(fixture.group().members.find(member => member.profileId === fixture.failedProfile)?.state)
      .toMatchObject({ lastFailureKind: 'rate_limit', lastObservedAtMs: observedAtMs,
        rateLimitedUntilMs, quotaExhaustedUntilMs: fixture.resetAt });
    expect(fixture.scheduler().hydratePassive()[0]?.nextRetryAtMs).toBe(fixture.resetAt);
    expect(fixture.prompts).toEqual([]);
  });

  it('rejects a distinct newer failed turn before continuation admission', async () => {
    const fixture = await setup({ newerTurnBeforeAdmission: true });
    await fixture.fail();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fixture.group().activeProfileId).toBe('B');
    expect(fixture.prompts).toEqual([]);
  });

  it('rejects stale-attempt provider completion before accepting the resumed attempt', async () => {
    const fixture = await setup();
    await fixture.fail();
    await vi.advanceTimersByTimeAsync(5_000);
    expectContinued(fixture);
    const pending = await fixture.proveProviderActivity({ staleAttempt: true });
    expect(pending[0]?.status).toBe('resumed_awaiting_proof');
    await expectSettledAfterProviderOutput(fixture);
  });

  it('admits one accepted failed turn when two producers enrich its failure 45 ms apart', async () => {
    const fixture = await setup({ enrichedSecondProducer: true });
    await fixture.fail();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fixture.reports).toHaveLength(2);
    expect(new Set(fixture.turnMutations.filter(mutation => mutation.action === 'fail').map(mutation => mutation.turnId)).size).toBe(1);
    expect(fixture.rawSessions.get(fixture.sessions[0]!.happySessionId!)?.lastRuntimeIssue?.occurredAt).toBe(1793871333704);
    expect(fixture.reports.map(report => report.classification.resetsAtMs)).toEqual([null, fixture.resetAt]);
    expectContinued(fixture);
    expect(await fixture.outboxItems()).toEqual([]);
    await expectSettledAfterProviderOutput(fixture);
  });

  it('waits for the failed-turn projection before admitting the continuation', async () => {
    const fixture = await setup({ deferFailureProjection: true });
    await fixture.fail();
    expect(fixture.prompts).toEqual([]);
    fixture.releaseFailureProjection();
    await advanceClock(5_000);
    await vi.waitFor(() => expectContinued(fixture), { timeout: 5_000, interval: 20 });
    await expectSettledAfterProviderOutput(fixture);
  });

});
