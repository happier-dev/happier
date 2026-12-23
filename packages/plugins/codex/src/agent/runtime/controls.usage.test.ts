import { describe, expect, it, vi } from 'vitest';
import type { AgentAccountUsageService, AgentSessionControlContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';

import { withCodexNativeAttachFixture } from './appServer/runtime.nativeAttach.test-support.js';
import { createCodexNativeSessionControls, createCodexUsageLimitRecoveryControl } from './controls.js';
import { createCodexAgentRuntime } from './engine.js';
import {
  OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDITS_URL,
  OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDIT_CONSUME_URL,
} from '../auth/services/quota/rateLimitResetCreditsClient.js';

function resetCreditFixture(activity: 'active' | 'inactive', options: Readonly<{
  loseFirstReceipt?: boolean;
  status?: number;
  redeeming?: boolean;
  readQuota?: () => unknown;
}> = {}) {
  const resetsAt = Math.floor(Date.now() / 1_000) + 60;
  const attempts: Array<{ redeemId: string; creditId?: string }> = [];
  const debited = new Set<string>();
  const nativeHome = { readFiles: vi.fn(async () => ({
    'auth.json': new TextEncoder().encode(JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: 'fixture-native-token', account_id: 'fixture-native-account' },
    })),
  })) };
  const request = vi.fn(async ({ url, method, headers, body }: {
    url: string; method: string; headers: Record<string, string>; body?: Uint8Array;
  }) => {
    expect(headers).toMatchObject({
      Authorization: 'Bearer fixture-native-token', 'ChatGPT-Account-Id': 'fixture-native-account',
    });
    let payload: unknown;
    let status = 200;
    if (method === 'GET') {
      expect(url).toBe(OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDITS_URL);
      payload = { available_count: 2 - debited.size, credits: [
        { id: 'credit-1', status: options.redeeming ? 'redeeming' : debited.size === 0 ? 'available' : 'redeemed' },
        { id: 'credit-2', status: 'available' },
      ] };
    } else {
      expect(method).toBe('POST');
      expect(url).toBe(OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDIT_CONSUME_URL);
      const { credit_id: creditId, redeem_request_id: redeemId } = JSON.parse(new TextDecoder().decode(body));
      attempts.push({ redeemId, creditId });
      // Replay matches the complete provider selector: a different named credit can debit again.
      const selector = JSON.stringify([redeemId, creditId ?? null]);
      if (options.status) {
        status = options.status;
        payload = {};
      } else if (debited.has(selector)) {
        payload = { code: 'already_redeemed' };
      } else {
        debited.add(selector);
        if (options.loseFirstReceipt && debited.size === 1) {
          throw Object.assign(new Error('simulated provider timeout after debit'), { code: 'ETIMEDOUT' });
        }
        payload = { code: 'reset', windows_reset: 1 };
      }
    }
    return { status, finalUrl: url, headers: {}, body: new TextEncoder().encode(JSON.stringify(payload)) };
  });
  const context = {
    signal: new AbortController().signal,
    services: { http: { request } },
    session: { id: 'native-session', cwd: '/fixture', activity, connectedAccounts: [], nativeHome,
      runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer' } },
    },
  } as unknown as AgentSessionControlContext;
  const readSnapshot = async () => options.readQuota ? options.readQuota() : ({
    rateLimits: { primary: { usedPercent: debited.size === 0 ? 100 : 0, resetsAt } },
  });
  const control = createCodexUsageLimitRecoveryControl(readSnapshot);
  const reset = { kind: 'consumeResetCredit', issueFingerprint: 'fixture-usage-limit-issue' } as const;
  return { context, control, reset, request, nativeHome, resetsAt, attempts, debitCount: () => debited.size };
}

describe('Codex native Session reset credits', () => {
  it.each(['active', 'inactive'] as const)('spends once for two %s Sessions in one window and an approval replay', async activity => {
    const fixture = resetCreditFixture(activity);
    const spent = await fixture.control.execute(fixture.reset, fixture.context);
    expect(spent).toMatchObject({ status: 'ready' });
    expect(spent).not.toHaveProperty('diagnostic');
    await expect(fixture.control.execute(fixture.reset, fixture.context)).resolves.toMatchObject({ status: 'ready' });
    const anotherSession = { ...fixture.context, session: { ...fixture.context.session, id: 'another-session' } };
    await expect(fixture.control.execute({ ...fixture.reset, issueFingerprint: 'another-turn' }, anotherSession))
      .resolves.toMatchObject({ status: 'ready', diagnostic: { code: 'codex_reset_credit_not_used' } });
    expect(fixture.debitCount()).toBe(1);
    expect(fixture.attempts).toHaveLength(1);
  });

  it.each([401, 403])('reports HTTP %s as a native sign-in refusal', async status => {
    const fixture = resetCreditFixture('active', { status });
    await expect(fixture.control.execute(fixture.reset, fixture.context)).resolves.toMatchObject({
      status: 'rejected', retryable: false, diagnostic: { code: 'codex_reset_credit_sign_in_required' },
    });
    expect(fixture.debitCount()).toBe(0);
  });

  it('does not consume another credit while inventory says one is redeeming', async () => {
    const fixture = resetCreditFixture('active', { redeeming: true });
    await expect(fixture.control.execute(fixture.reset, fixture.context)).resolves.toMatchObject({
      status: 'unavailable', diagnostic: { code: 'outcome_unknown' },
    });
    expect(fixture.attempts).toHaveLength(0);
  });

  it.each([
    { label: 'already lifted', snapshot: { ordinaryUsageAllowed: true }, expected: { status: 'ready' } },
    { label: 'missing', snapshot: {}, expected: { status: 'unavailable',
      diagnostic: { code: 'codex_usage_limit_probe_failed' } } },
  ])('does not contact the credit provider when the live limit is $label', async ({ snapshot, expected }) => {
    const fixture = resetCreditFixture('active', { readQuota: () => snapshot });
    await expect(fixture.control.execute(fixture.reset, fixture.context)).resolves.toMatchObject(expected);
    expect(fixture.request).not.toHaveBeenCalled();
  });

  it.each([undefined, Math.floor(Date.now() / 1_000) + 60])(
    'does not contact the credit provider when an exhausted window has no reset timestamp (other reset: %s)',
    async (otherReset) => {
      const fixture = resetCreditFixture('active', { readQuota: () => ({ ordinaryUsageAllowed: false, rateLimits: {
        primary: { usedPercent: 100 },
        ...(otherReset === undefined ? {} : { secondary: { usedPercent: 100, resetsAt: otherReset } }),
      } }) });
      const nextSession = { ...fixture.context, session: { ...fixture.context.session, id: 'another-session' } };
      const first = await fixture.control.execute(fixture.reset, fixture.context);
      const second = await fixture.control.execute({ ...fixture.reset, issueFingerprint: 'another-turn' }, nextSession);
      expect(fixture.request).not.toHaveBeenCalled();
      expect(fixture.nativeHome.readFiles).not.toHaveBeenCalled();
      for (const result of [first, second]) {
        expect(result).toMatchObject({ status: 'unavailable', diagnostic: { code: 'codex_reset_credit_window_unavailable' } });
      }
    },
  );

  it('does not spend when every exhausted window has already reset', async () => {
    const expired = Math.floor(Date.now() / 1_000) - 1;
    const fixture = resetCreditFixture('active', { readQuota: () => ({ ordinaryUsageAllowed: false, rateLimits: {
      primary: { usedPercent: 100, resetsAt: expired - 60 },
      secondary: { usedPercent: 100, resetsAt: expired },
    } }) });
    await expect(fixture.control.execute(fixture.reset, fixture.context)).resolves.toMatchObject({
      status: 'unavailable', diagnostic: { code: 'codex_usage_limit_probe_failed' },
    });
    expect(fixture.request).not.toHaveBeenCalled();
  });

  it('refuses a Connected Account Session before opening native credentials or making a provider request', async () => {
    const fixture = resetCreditFixture('active');
    const context = { ...fixture.context, session: { ...fixture.context.session, connectedAccounts: [
      { purpose: 'model-source', account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
        accountId: 'fixture-connected-account' } },
    ] } };
    await expect(fixture.control.execute(fixture.reset, context)).resolves.toMatchObject({
      status: 'unsupported', diagnostic: { code: 'codex_reset_credit_connected_account' },
    });
    expect(fixture.nativeHome.readFiles).not.toHaveBeenCalled();
    expect(fixture.request).not.toHaveBeenCalled();
  });

  it('refuses external auth material even if the connected selection is missing', async () => {
    const fixture = resetCreditFixture('inactive');
    fixture.nativeHome.readFiles.mockResolvedValue({ 'auth.json': new TextEncoder().encode(JSON.stringify({
      auth_mode: 'chatgptAuthTokens',
      tokens: { access_token: 'fixture-connected-token', account_id: 'fixture-connected-account' },
    })) });
    await expect(fixture.control.execute(fixture.reset, fixture.context)).resolves.toMatchObject({
      status: 'unsupported', diagnostic: { code: 'codex_reset_credit_native_login_required' },
    });
    expect(fixture.request).not.toHaveBeenCalled();
  });

  it.each([{ backendMode: 'acp' }, { backendMode: 'appServer', appServerTransport: 'cloud' }])(
    'does not use a local native credit for a stopped Session in another runtime mode (%j)', async agent => {
      const fixture = resetCreditFixture('inactive');
      const context = { ...fixture.context, session: { ...fixture.context.session,
        runtimeDescriptorV1: { v: 1 as const, agentId: 'codex', agent },
      } };
      await expect(fixture.control.execute(fixture.reset, context)).resolves.toMatchObject({
        status: 'unsupported', diagnostic: { code: 'codex_reset_credit_unsupported' },
      });
      expect(fixture.request).not.toHaveBeenCalled();
    },
  );

  it.each([1, 4])('reuses the provider selector after a lost reply when the same window moves by %s second(s)', async seconds => {
    let resetsAt = Date.UTC(2090, 0, 1, 0, 2) / 1_000;
    const fixture = resetCreditFixture('inactive', {
      loseFirstReceipt: true,
      // The provider receipt was lost and the live limit still shows the same exhausted window.
      readQuota: () => ({ rateLimits: { primary: { usedPercent: 100, resetsAt } } }),
    });
    await expect(fixture.control.execute(fixture.reset, fixture.context)).resolves.toMatchObject({
      status: 'unavailable', diagnostic: { code: 'outcome_unknown' },
    });
    resetsAt += seconds;
    const anotherSession = { ...fixture.context, session: { ...fixture.context.session, id: 'another-session' } };
    const beforeRetry = Date.now();
    const result = await fixture.control.execute({ ...fixture.reset, issueFingerprint: 'later-failed-turn' }, anotherSession);
    expect(result).toMatchObject({ status: 'waiting', retryAfterMs: expect.any(Number) });
    if (result.status !== 'waiting') throw new Error('expected the exhausted window to remain visible');
    expect(result.retryAfterMs).toBeGreaterThanOrEqual(resetsAt * 1_000 - Date.now());
    expect(result.retryAfterMs).toBeLessThanOrEqual(resetsAt * 1_000 - beforeRetry);
    expect(fixture.debitCount()).toBe(1);
    expect(fixture.attempts).toHaveLength(2);
    expect(fixture.attempts[1]).toEqual(fixture.attempts[0]);
    // The provider answered already_redeemed: this request must not read as one that spent a credit.
    expect(result).toMatchObject({ diagnostic: { code: 'codex_reset_credit_not_used' } });
  });

  it.each([
    { firstHours: 5, secondHours: 168, label: 'a five-hour window and a weekly window' },
    { firstHours: 168, secondHours: 336, label: 'this week and next week' },
  ])('uses distinct provider selectors for $label', async ({ firstHours, secondHours }) => {
    const startsAt = Date.UTC(2090, 0, 1, 0, 2) / 1_000;
    let hours = firstHours;
    const fixture = resetCreditFixture('inactive', {
      readQuota: () => ({ rateLimits: { primary: {
        usedPercent: 100, resetsAt: startsAt + hours * 3_600, windowDurationMins: hours === 5 ? 300 : 10_080,
      } } }),
    });
    await expect(fixture.control.execute(fixture.reset, fixture.context)).resolves.toMatchObject({ status: 'waiting' });
    hours = secondHours;
    await expect(fixture.control.execute({ ...fixture.reset, issueFingerprint: 'later-failed-turn' }, fixture.context))
      .resolves.toMatchObject({ status: 'waiting' });
    expect(fixture.debitCount()).toBe(2);
    expect(fixture.attempts).toHaveLength(2);
    expect(fixture.attempts[1]).not.toEqual(fixture.attempts[0]);
  });
});

describe('Codex Session usage checks', () => {
  it('refuses a live spend without contacting the credit provider when the reset time is missing', async () => {
    let usedPercent = 20;
    let resetsAt: number | undefined;
    let debits = 0;
    const calls: string[] = [];
    const nativeHome = { root: '/fixture', readFiles: async () => ({
      'auth.json': new TextEncoder().encode(JSON.stringify({ auth_mode: 'chatgpt',
        tokens: { access_token: 'fixture-live-token', account_id: 'fixture-live-account' } })),
    }) };
    const http = createPluginHttpFixture({ async request({ url, method, headers }) {
      expect(headers).toMatchObject({ Authorization: 'Bearer fixture-live-token', 'ChatGPT-Account-Id': 'fixture-live-account' });
      let payload: unknown;
      if (url === OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDITS_URL && method === 'GET') {
        calls.push('inventory');
        payload = { available_count: 1 - debits, credits: [{ id: 'fixture-live-credit', status: debits ? 'redeemed' : 'available' }] };
      } else if (url === OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDIT_CONSUME_URL && method === 'POST') {
        calls.push('consume');
        debits += 1;
        usedPercent = 0;
        payload = { code: 'reset', windows_reset: 1 };
      } else {
        throw new Error(`Unexpected provider request ${method} ${url}`);
      }
      return { status: 200, finalUrl: url, headers: {}, body: new TextEncoder().encode(JSON.stringify(payload)) };
    } });
    const recordSnapshot = vi.fn<AgentAccountUsageService['recordSnapshot']>(async () => ({ status: 'recorded' }));
    await withCodexNativeAttachFixture(async fixture => {
      const session = await fixture.openConfiguredSession();
      expect(session.runtimeCapabilities?.sessionCapabilities?.usageLimitRecovery).toMatchObject({
        checkNow: 'supported', consumeResetCredit: 'supported',
      });
      const context = {
        signal: new AbortController().signal, services: { http },
        session: { id: 'actual-happier-session', cwd: fixture.directory, activity: 'active', connectedAccounts: [], nativeHome },
      } as unknown as AgentSessionControlContext;
      const published = () => recordSnapshot.mock.calls.at(-1)?.[0].snapshot;
      const reset = { kind: 'consumeResetCredit', issueFingerprint: 'live-limit' } as const;
      await vi.waitFor(() => expect(published()).toMatchObject({ recoveryCredits: { availableCount: 1 } }));
      calls.length = 0;
      recordSnapshot.mockClear();
      usedPercent = 100;

      await expect(session.usageLimitRecovery!.execute(reset, context)).resolves.toMatchObject({
        status: 'unavailable', diagnostic: { code: 'codex_reset_credit_window_unavailable' },
      });
      await vi.waitFor(() => expect(published()?.meters).toContainEqual(expect.objectContaining({ utilizationPct: 100 })));
      expect(calls).toEqual([]);
      expect(debits).toBe(0);

      resetsAt = Math.floor(Date.now() / 1_000) + 60;
      recordSnapshot.mockClear();
      await expect(session.usageLimitRecovery!.execute({ kind: 'checkNow' }, context)).resolves.toMatchObject({ status: 'waiting' });
      await vi.waitFor(() => expect(published()?.recoveryCredits).toMatchObject({
        availableCount: 1, credits: [{ id: 'fixture-live-credit', status: 'available' }],
      }));
      expect(calls).toEqual(['inventory']);
      calls.length = 0;

      await expect(session.usageLimitRecovery!.execute(reset, context)).resolves.toMatchObject({ status: 'ready' });
      await vi.waitFor(() => expect(published()?.recoveryCredits).toMatchObject({ availableCount: 0 }));
      expect(calls.slice(0, 2)).toEqual(['inventory', 'consume']);
      expect(debits).toBe(1);
    }, {
      runtimeAuthHost: { nativeHome }, http,
      accountUsage: { resolveSourceContext: async () => null, recordSnapshot, adoptProvisionalRecord: async () => ({ status: 'adopted' }) },
      rateLimitsRead: () => ({ rateLimits: { primary: { usedPercent, resetsAt } } }),
    });
  });

  it('publishes fresh live check evidence without waiting for the usage service', async () => {
    let usedPercent = 20;
    const publication = Promise.withResolvers<Awaited<ReturnType<AgentAccountUsageService['recordSnapshot']>>>();
    const recordSnapshot = vi.fn<AgentAccountUsageService['recordSnapshot']>(async ({ snapshot }) =>
      snapshot.meters.some(meter => meter.utilizationPct === 73) ? await publication.promise : { status: 'recorded' },
    );
    try {
      await withCodexNativeAttachFixture(async fixture => {
        const session = await fixture.openConfiguredSession();
        await vi.waitFor(() => expect(recordSnapshot).toHaveBeenCalled());
        recordSnapshot.mockClear();
        usedPercent = 73;
        const context = {
          signal: new AbortController().signal, services: { exec: fixture.exec },
          session: { id: 'actual-happier-session', cwd: fixture.directory, activity: 'active',
            connectedAccounts: [], launchEnvironment: fixture.launchEnvironment },
        } as unknown as AgentSessionControlContext;
        expect(await session.usageLimitRecovery!.execute({ kind: 'checkNow' }, context)).toEqual({ status: 'ready' });
        await vi.waitFor(() => expect(recordSnapshot.mock.calls.flatMap(([{ snapshot }]) => snapshot.meters))
          .toContainEqual(expect.objectContaining({ utilizationPct: 73 })));
      }, {
        accountUsage: {
          resolveSourceContext: async () => null,
          recordSnapshot,
          adoptProvisionalRecord: async () => ({ status: 'adopted' }),
        },
        rateLimitsRead: () => ({ rateLimits: { primary: { usedPercent } } }),
      });
    } finally {
      publication.resolve({ status: 'recorded' });
    }
  });

  it('reads fresh quota through the owning live client with zero new processes and retains it after failure', async () => {
    const engine = await createCodexAgentRuntime({
      plugin: { id: 'happier.agent.codex', version: '0.0.0' }, agent: { id: 'codex' }, signal: new AbortController().signal,
    });
    const sessions = engine.sessions!;
    let exhausted = false;
    let fail = false;
    await withCodexNativeAttachFixture(async fixture => {
      const session = await fixture.openConfiguredSession();
      const control = session.usageLimitRecovery ?? sessions.usageLimitRecovery!;
      const context = {
        signal: new AbortController().signal, services: { exec: fixture.exec },
        session: { id: 'actual-happier-session', cwd: fixture.directory, activity: 'active',
          providerSessionId: 'fresh-thread', connectedAccounts: [], launchEnvironment: fixture.launchEnvironment },
      } as unknown as AgentSessionControlContext;
      const spawn = vi.spyOn(fixture.exec, 'spawn');
      const run = vi.spyOn(fixture.exec, 'run');
      const spawnClient = vi.spyOn(fixture.exec.clients, 'spawn');
      const check = () => control.execute({ kind: 'checkNow' }, context);
      expect(await check()).toEqual({ status: 'ready' });
      // Count native launches, not quota reads: every explicit check stays fresh.
      expect(spawn.mock.calls.length + run.mock.calls.length + spawnClient.mock.calls.length).toBe(0);
      exhausted = true;
      expect(await check()).toMatchObject({ status: 'waiting' });
      fail = true;
      expect(await check()).toMatchObject({ status: 'unavailable', retryable: true });
      fail = false;
      exhausted = false;
      expect(await check()).toEqual({ status: 'ready' });
      const cancelled = new AbortController();
      cancelled.abort();
      expect(await control.execute({ kind: 'checkNow' }, { ...context, signal: cancelled.signal }))
        .toMatchObject({ status: 'unavailable' });
      expect(await check()).toEqual({ status: 'ready' });
      await session.dispose();
      expect(await check()).toMatchObject({ status: 'unavailable' });
      expect(spawn.mock.calls.length + run.mock.calls.length + spawnClient.mock.calls.length).toBe(0);
    }, {
      sessionFactory: sessions,
      rateLimitsRead: () => {
        if (fail) throw new Error('quota unavailable');
        return { rateLimits: { primary: { usedPercent: exhausted ? 100 : 20 } } };
      },
    });
  });

  it.each([
    [20, 120_000],
    [100, 120_000],
    [100, null],
  ])('reports the blocking reset through the inactive control (%s%% used, %s ms)', async (usedPercent, retryAfterMs) => {
    const now = 1_768_600_000_000;
    await withCodexNativeAttachFixture(async fixture => {
      const context = {
        signal: new AbortController().signal, services: { exec: fixture.exec },
        session: { id: 'inactive-target', cwd: fixture.directory, activity: 'inactive', connectedAccounts: [],
          launchEnvironment: fixture.launchEnvironment },
      } as unknown as AgentSessionControlContext;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
      try {
        const result = await createCodexNativeSessionControls().usageLimitRecovery.execute({ kind: 'checkNow' }, context);
        expect(result).toEqual(retryAfterMs === null ? { status: 'waiting' } : { status: 'waiting', retryAfterMs });
      } finally {
        clock.mockRestore();
      }
    }, { rateLimitsRead: () => ({ rateLimits: {
      primary: { usedPercent, ...(retryAfterMs === null ? {} : { resetsAt: now / 1_000 + 60 }) },
      secondary: { usedPercent: 100, resetsAt: now / 1_000 + 120 },
    } }) });
  });

  it('uses one short-lived client in the admitted inactive target scope', async () => {
    const launches: Array<Readonly<{ argv: readonly string[]; env?: Readonly<Record<string, string | undefined>> }>> = [];
    await withCodexNativeAttachFixture(async fixture => {
      const context = {
        signal: new AbortController().signal, services: { exec: fixture.exec },
        session: { id: 'inactive-target', cwd: fixture.directory, activity: 'inactive', connectedAccounts: [],
          launchEnvironment: { values: { CODEX_HOME: fixture.directory, CODEX_SQLITE_HOME: `${fixture.directory}/usage-sqlite` }, unset: [] } },
      } as unknown as AgentSessionControlContext;
      expect(await createCodexNativeSessionControls().usageLimitRecovery.execute({ kind: 'checkNow' }, context))
        .toEqual({ status: 'ready' });
      expect(launches).toHaveLength(1);
      expect(launches[0]?.env).toMatchObject(context.session.launchEnvironment!.values);
      expect(launches[0]?.argv).not.toContainEqual(expect.stringMatching(/^sqlite_home=/u));
    }, { observer: { recordAppServerRequest() {}, recordLaunch: input => { launches.push(input); } } });
  });
});
