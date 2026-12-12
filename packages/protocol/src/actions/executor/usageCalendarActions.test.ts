import { bundledUsageModelPriceCatalog } from '../../usage/usageModelPriceCatalog.js';
import { describe, expect, it, vi } from 'vitest';
import { executeUsageAction } from './usageActions.js';
import { createActionExecutor, type ActionExecutorDeps } from '../actionExecutor.js';
import { createEmptyActionAutomationPortV1 } from './actionAutomationAdmission.testkit.js';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema, type ApiTokenGrantV1 } from '../../auth/apiTokenGrant.js';
import { normalizeUsageQuery } from '../../inputs/usageQuery.js';
import { resolveUsagePageAggregation } from '../../usage/resolveUsagePageAggregation.js';
import { UsageFileResultSchema } from '../../usage/usageExport.js';
import { projectUsageScheduledEvents, UsageCalendarExportInputSchema } from '../../usage/usageCalendarExport.js';
import { decodeBase64 } from '../../crypto/base64.js';
import { ConnectedServiceQuotaGetResultV1Schema, type ConnectedServiceQuotaGetResultV1 } from '../../connect/providerAccountUsageHistorySchemasV1.js';
import { buildProviderAccountUsageRecordId } from '../../connect/providerAccountUsagePrimitives.js';

const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, timeZoneOffsetMinutes: -240 });
const account = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' };
const resetAtMs = Date.UTC(2026, 9, 10, 4, 30);
const renewalAtMs = Date.UTC(2026, 9, 11, 4, 30);
const recordKey = { providerId: 'openai', accountSubjectId: 'work', subjectKind: 'account' as const, quotaScope: 'account' as const };
const quota: ConnectedServiceQuotaGetResultV1 = {
  source: { bindingKind: 'account', ref: account },
  current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'openai',
    accountSubject: { kind: 'providerSubject', id: 'work' }, observedAtMs: 100, fetchedAtMs: 100,
    source: 'providerHttp', confidence: 'confirmed', staleAfterMs: 1000, state: 'loaded_data',
    meters: [{ meterId: 'week', label: `Week\nBEGIN:VEVENT${'🗓️'.repeat(30)}`, used: 20, limit: 100, usedPct: 20, utilizationPct: 20, unit: 'count', status: 'ok', resetAtMs, resetsAt: resetAtMs, details: {} }],
    subscription: { status: 'subscribed', observedAtMs: 100, staleAfterMs: 1000, renewal: 'on', currentPeriodEndAtMs: renewalAtMs } },
  pace: [], targets: [], waitingWork: { status: 'available', entries: [] },
};
const selectedEvents = [{ account, kind: 'reset', meterId: 'week' }, { account, kind: 'renewal' }] as const;
const read = (reads: readonly ConnectedServiceQuotaGetResultV1[]) => async (request: Parameters<typeof resolveUsagePageAggregation>[0]['queries']) =>
  resolveUsagePageAggregation({ queries: request, quota: { value: reads, status: 'available', asOfMs: 100 } }, bundledUsageModelPriceCatalog);

describe('calendar export through admitted Usage Action reads', () => {
  it.each(['usage.calendar.export', 'usage.history.read'] as const)(
    'requires Account-wide usage scope for %s', async actionId => {
    const readQuota = vi.fn(async () => quota);
    const history = vi.fn(async () => ({ status: 'idle' as const, progress: { selected: 0, notRead: 0, completed: 0, failed: 0 } }));
    const executor = createActionExecutor({
      usageActions: { query: request => read([])(request.queries), readQuota },
      clientActionExecute: async () => ({ ok: true, result: await history() }),
      actionAutomations: createEmptyActionAutomationPortV1(),
    } as ActionExecutorDeps);
    const accountGrant = ApiTokenGrantV1Schema.parse({
      ...API_TOKEN_FULL_GRANT_V1, actions: { families: ['usage'], ids: [] },
    });
    const environmentGrant = ApiTokenGrantV1Schema.parse({
      ...accountGrant, targets: { sessions: [], machines: ['machine-1'], environments: ['staging'] },
    });
    const calendar = actionId === 'usage.calendar.export';
    const run = (grant: ApiTokenGrantV1) => executor.execute(actionId,
      calendar ? { query, selectedEvents } : { query, operation: 'status' }, {
        surface: 'api',
        externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
        externalActionCredential: { accountId: 'account-1', principalId: 'account-1', credentialId: 'token-1', grant },
      });

    expect(await run(accountGrant)).toMatchObject({
      ok: true, result: calendar ? { mediaType: 'text/calendar' } : { status: 'idle' },
    });
    const port = calendar ? readQuota : history;
    expect(port).toHaveBeenCalledOnce();
    port.mockClear();
    expect(await run(environmentGrant)).toMatchObject({
      ok: false, errorCode: 'credential_scope_denied', details: { reason: 'environment_not_granted' },
    });
    expect(port).not.toHaveBeenCalled();
  });

  it('returns only selected witnessed reset/renewal instants, stable identities and escaped calendar text', async () => {
    const selectionParse = vi.spyOn(UsageCalendarExportInputSchema, 'parse');
    const result = await executeUsageAction('usage.calendar.export', { query, selectedEvents }, {
      query: async request => read([quota])(request.queries),
    }, {}).finally(() => {
      const parses = selectionParse.mock.calls.length;
      selectionParse.mockRestore();
      expect(parses, 'calendar selection parses per export').toBe(1);
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const file = UsageFileResultSchema.parse(result.result);
    expect(file).toMatchObject({ mediaType: 'text/calendar', fileName: 'usage-calendar.ics', fields: ['resets', 'renewals'], asOfMs: 100 });
    const text = new TextDecoder().decode(decodeBase64(file.base64));
    expect(text).toContain('DTSTART:20261010T043000Z\r\n');
    expect(text).toContain('DTSTART:20261011T043000Z\r\n');
    expect(text.match(/\r\nBEGIN:VEVENT\r\n/g)).toHaveLength(2);
    expect(text).toContain('Week\\nBEGIN:VEVENT');
    expect(text.split('\r\n').every(line => new TextEncoder().encode(line).length <= 75)).toBe(true);
    expect(text.replace(/\r\n /g, '')).toContain('🗓️'.repeat(30));
    const reversed = await executeUsageAction('usage.calendar.export', { query, selectedEvents: [...selectedEvents].reverse() }, {
      query: async request => read([quota])(request.queries),
    }, {});
    expect(reversed).toEqual(result);
    const refreshed = await executeUsageAction('usage.calendar.export', { query, selectedEvents }, {
      query: async request => read([{ ...quota, current: { ...quota.current!, observedAtMs: 150, fetchedAtMs: 150 } }])(request.queries),
    }, {});
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    const refreshedText = new TextDecoder().decode(decodeBase64(UsageFileResultSchema.parse(refreshed.result).base64));
    expect(refreshedText.match(/UID:[^\r]+/g)).toEqual(text.match(/UID:[^\r]+/g));
    expect(text).not.toContain(account.accountId);
  });

  it('refuses missing dates and foreign selections instead of fabricating an empty calendar', async () => {
    const withoutDate = { ...quota, current: { ...quota.current!, meters: [{ ...quota.current!.meters[0]!, resetAtMs: null, resetsAt: null }] } };
    const outsideCalendarDate = { ...quota, current: { ...quota.current!, meters: [{ ...quota.current!.meters[0]!,
      resetAtMs: Date.UTC(10000, 0, 1), resetsAt: Date.UTC(10000, 0, 1) }] } };
    const invalidCalendarLabel = { ...quota, current: { ...quota.current!, meters: [{ ...quota.current!.meters[0]!, label: 'Week\u0000' }] } };
    for (const [reads, events] of [[ [withoutDate], [selectedEvents[0]] ], [ [outsideCalendarDate], [selectedEvents[0]] ],
      [ [invalidCalendarLabel], [selectedEvents[0]] ],
      [ [quota], [{ account: { ...account, accountId: 'foreign' }, kind: 'renewal' }] ]] as const) {
      expect(await executeUsageAction('usage.calendar.export', { query, selectedEvents: events }, {
        query: async request => read(reads)(request.queries),
      }, {})).toMatchObject({ ok: false, errorCode: 'usage_calendar_fact_unavailable' });
    }
  });

  it('exports the selected reset or refuses if the admitted meter has rolled over', async () => {
    const reset = projectUsageScheduledEvents([quota]).find(event => event.kind === 'reset')!;
    const input = { query, selectedEvents: [{ ...selectedEvents[0], eventKey: reset.key }] };
    const nextResetAtMs = resetAtMs + 7 * 86_400_000;
    const changed = { ...quota, current: { ...quota.current!, meters: [{
      ...quota.current!.meters[0]!, resetAtMs: nextResetAtMs, resetsAt: nextResetAtMs,
    }] } };
    const execute = (readQuota: () => Promise<ConnectedServiceQuotaGetResultV1>) =>
      executeUsageAction('usage.calendar.export', input, {
        query: async () => { throw new Error('Calendar selected B does not require accounting'); },
        readQuota,
      }, {});

    await expect(execute(async () => quota)).resolves.toMatchObject({ ok: true, result: { mediaType: 'text/calendar' } });
    await expect(execute(async () => changed)).resolves.toMatchObject({ ok: false, errorCode: 'usage_calendar_fact_unavailable' });
  });

  it('retires calendar bytes when the captured read is cancelled', async () => {
    const controller = new AbortController();
    expect(await executeUsageAction('usage.calendar.export', { query, selectedEvents }, {
      query: async request => { controller.abort(); return read([quota])(request.queries); },
    }, { signal: controller.signal })).toMatchObject({ ok: false, errorCode: 'cancelled' });
  });

  it('uses the explicit retained-B port without stale query fallback and verifies its exact qualified source', async () => {
    const requested: unknown[] = [];
    const quotaParse = vi.spyOn(ConnectedServiceQuotaGetResultV1Schema, 'safeParse');
    const explicit = await executeUsageAction('usage.calendar.export', { query, selectedEvents }, {
      query: async () => { throw new Error('Calendar selected B does not require accounting'); },
      readQuota: async input => { requested.push(input); return quota; },
    }, {}).finally(() => {
      const parses = quotaParse.mock.calls.length;
      quotaParse.mockRestore();
      expect(parses, 'extra full quota result parses after the admitted B read').toBe(0);
    });
    expect(explicit.ok).toBe(true);
    expect(requested).toEqual([{ source: quota.source }]);
    for (const result of [{ ok: false, errorCode: 'denied', error: 'denied' },
      { ...quota, source: { ...quota.source, ref: { ...account, accountId: 'foreign' } } }] as const) {
      expect(await executeUsageAction('usage.calendar.export', { query, selectedEvents }, {
        query: async request => read([quota])(request.queries), readQuota: async () => result,
      }, {})).toMatchObject({ ok: false, errorCode: 'ok' in result ? 'denied' : 'usage_quota_result_invalid' });
    }
    const controller = new AbortController();
    expect(await executeUsageAction('usage.calendar.export', { query, selectedEvents }, {
      query: async request => read([quota])(request.queries),
      readQuota: async () => { controller.abort(); return quota; },
    }, { signal: controller.signal })).toMatchObject({ ok: false, errorCode: 'cancelled' });
  });
});
