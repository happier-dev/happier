import { describe, expect, it } from 'vitest';
import { describeApprovalActionFields, describeApprovalRequestFields, type ApprovalActionFieldRow } from '../actionApprovalPresentation.js';
import { settleApprovalRequestActionArgs } from '../../approvals/approvalRequestTransition.js';

const DELETE = 'usage.sources.history.delete';
const source = { serverId: 'home', machineId: 'machine-1', sourceId: 'source-1' };
const startMs = 1_797_000_000_000;
const endMs = 1_797_600_000_000;
const accountReset = { machineId: 'machine-1', sessionId: 'session-1', serviceId: 'openai-codex', profileId: 'work',
    providerCreditId: 'credit-1', sourceSnapshotFetchedAtMs: startMs };
const sessionReset = { sessionId: 'session-1', issueFingerprint: 'usage-limit:codex:turn-1:1000:5000' };

/** What a person reads before opening Technical details. */
function readable(rows: readonly ApprovalActionFieldRow[]) {
    return rows.flatMap(row => row.kind !== 'value' ? [row] : row.technical ? [] : [{ title: row.title, value: row.value,
        ...(row.valueFormat ? { valueFormat: row.valueFormat } : {}), ...(row.reference ? { reference: row.reference } : {}) }]);
}
function describeRequest(actionId: string, actionArgs: unknown, status: 'open' | 'executed') {
    const stored = status === 'open' ? actionArgs : settleApprovalRequestActionArgs({ v: 1, status: 'open', actionId, actionArgs } as never);
    return describeApprovalActionFields({ actionId, actionArgs: stored, status });
}
const machine = { title: 'Machine', value: 'machine-1', reference: { kind: 'machine', id: 'machine-1' } };
const collection = { title: 'Collection', value: 'Stops until you allow it again' };
const fileLoss = " Days whose files the Agent has already removed can't be read again.";
const keeps = { title: 'Keeps', value: "Usage from Happier sessions isn't affected." };
const named = { title: 'Source', value: 'source-1', reference: { kind: 'usageSource', id: 'source-1', machineId: 'machine-1' } };
const session = { title: 'Session', reference: { kind: 'session', id: 'session-1' } };

describe.each(['open', 'executed'] as const)('an %s usage approval', status => {
    it('names the source, says what goes, what stays and that collection stops', () => {
        const described = describeRequest(DELETE, source, status);
        expect(described.unrepresentable).toBeNull();
        expect(readable(described.rows)).toEqual([
            named, machine, { title: 'Deletes', value: 'Everything collected from this source.' + fileLoss }, keeps, collection,
        ]);
    });

    const from = Date.UTC(2026, 11, 1, 10, 5);
    const until = Date.UTC(2026, 11, 1, 11, 9);
    it.each([
        ['both dates inside a quarter hour', { startMs: from, endMs: until }, [['From', from], ['Until', until]]],
        ['a start only', { startMs: from }, [['From', from]]],
        ['an end only', { endMs: until }, [['Until', until]]],
    ] as const)('discloses the deletion at the edge of a range with %s', (_name, dateRange, dates) => {
        const described = describeRequest(DELETE, { ...source, dateRange }, status);
        expect(described.unrepresentable).toBeNull();
        expect(readable(described.rows).slice(2)).toEqual([
            { title: 'Deletes', value: expect.stringMatching(/either end.*full 15-minute total.*outside the range.*can't be read again/u) },
            ...dates.map(([title, at]) => ({ title, value: String(at), valueFormat: 'timestamp' })), keeps, collection,
        ]);
    });

    it('reads an empty date range as everything, as the deletion does', () => {
        expect(readable(describeRequest(DELETE, { ...source, dateRange: {} }, status).rows))
            .toContainEqual({ title: 'Deletes', value: 'Everything collected from this source.' + fileLoss });
    });

    it('says that allowing also reads the records already there, and what is stored', () => {
        const described = describeRequest('usage.sources.consent.set', { ...source, enabled: true }, status);
        expect(described.unrepresentable).toBeNull();
        expect(readable(described.rows)).toEqual([named, machine,
            { title: 'Reads', value: 'Usage records already there that Happier hasn’t read yet, and new ones as they appear' },
            { title: 'Stores', value: 'Happier keeps usage numbers, never prompts, replies or files' },
            { title: 'Collection', value: 'Starts now and continues until you stop it' }]);
    });

    it.each([['usage.sources.consent.set', { ...source, enabled: false }], ['usage.sources.stop', source]] as const)(
        'says that stopping through %s keeps what was collected', (actionId, input) => {
            const described = describeRequest(actionId, input, status);
            expect(described.unrepresentable).toBeNull();
            expect(readable(described.rows)).toEqual([named, machine, { title: 'Collection', value: 'Stops. Usage already collected stays.' }]);
        });

    it.each([
        [{}, 'Hides this source. Nothing is collected or deleted.'],
        [{ dismissed: false }, 'Shows this source again. Nothing is collected until you allow it.'],
    ])('names the source a list change is about (%o)', (change, value) => {
        const described = describeRequest('usage.sources.dismiss', { ...source, ...change }, status);
        expect(described.unrepresentable).toBeNull();
        expect(readable(described.rows)).toEqual([named, machine, { title: 'Sources list', value }]);
    });

    const codexUnstated = { title: 'Limit', value: 'Codex doesn\'t say which limits this resets' };
    const claude = { ...accountReset, serviceId: 'claude-subscription' };
    const claudeAccount = { service: 'happier.agent.claude/claude-subscription' };

    it.each([
        ['Codex, even with a named credit', accountReset, { service: 'happier.agent.codex/openai-codex' }, codexUnstated],
        ['Claude with a named credit', claude, claudeAccount,
            { title: 'Limit', reference: { kind: 'usageResetLimits', id: 'credit-1', accountId: 'work', ...claudeAccount } }],
        ['Claude without a credit', { ...claude, providerCreditId: undefined }, claudeAccount,
            { title: 'Limit', value: 'Uses the first available reset; the limits it clears depend on that reset' }],
        ['another service without a credit', { ...accountReset, serviceId: 'acme.agent/acme', providerCreditId: undefined }, { service: 'acme.agent/acme' },
            { title: 'Limit', value: 'The provider doesn\'t say which limits this resets' }],
    ] as const)('names the account and what is known about the limit: %s', (_name, input, account, limit) => {
        const described = describeRequest('connectedServices.quota.reset', input, status);
        expect(described.unrepresentable).toBeNull();
        expect(readable(described.rows)).toMatchObject([
            { title: 'Account', reference: { kind: 'connectedAccount', id: 'work', ...account } },
            { title: 'Uses', value: 'One usage reset. It cannot be returned.' }, limit, machine, session,
        ]);
    });

    it.each([sessionReset, { ...sessionReset, provider: 'codex' }])(
        'says a Session reset is spent from the computer’s own Codex login', input => {
            const described = describeRequest('session.usageLimit.consumeResetCredit', input, status);
            expect(described.unrepresentable).toBeNull();
            expect(readable(described.rows)).toMatchObject([session,
                { title: 'Uses', value: 'One usage reset from the Codex login on that computer. It cannot be returned.' }, codexUnstated]);
        });
});

const NOT_USED = "This request didn't use a reset credit. The limit had already reset, or a credit was already applied to it.";
const ALREADY_USED = "This reset had already been used. It can't be used again.";
const receipt = (status: string) => ({ ok: true, result: { ok: true, snapshot: null, receipt: { idempotencyKey: 'attempt-1', status } } });
const nothingToReset = { ok: false, errorCode: 'connected_service_quota_recovery_credit_nothing_to_reset', error: 'nothing to reset' };
const settledRows = (actionId: string, actionArgs: unknown, status: string, execution: unknown) => describeApprovalRequestFields({ actionId, status, execution,
    actionArgs: settleApprovalRequestActionArgs({ v: 1, status: 'open', actionId, actionArgs } as never) } as never).rows
    .flatMap(row => row.kind === 'value' && !row.technical ? [row] : []);

describe.each(['openai-codex', 'claude-subscription'])('a settled %s reset', serviceId => {
    it.each([
        ['consumed', 'executed', receipt('consumed'), 'This reset was used.', true],
        ['nothing_to_reset', 'failed', nothingToReset, NOT_USED, false],
        ['already_consumed', 'executed', receipt('already_consumed'), ALREADY_USED, false],
        ['an unconfirmed result', 'outcome_unknown', { ok: false, errorCode: 'outcome_unknown', error: 'unknown' }, undefined, true],
        ['another refusal', 'failed', { ok: false, errorCode: 'connected_service_quota_recovery_credit_not_available', error: 'gone' }, undefined, true],
    ] as const)('claims only what %s proves', (_result, status, execution, text, keepsLimit) => {
        const rows = settledRows('connectedServices.quota.reset', { ...accountReset, serviceId }, status, execution);
        expect(rows.filter(row => row.path === 'spends').map(row => row.value)).toEqual(text ? [text] : []);
        expect(rows.some(row => row.title === 'Limit')).toBe(keepsLimit);
        expect(rows.flatMap(row => row.reference?.kind === 'usageResetLimits' ? [row.reference.used] : []))
            .toEqual(serviceId === 'claude-subscription' && keepsLimit ? [text ? true : undefined] : []);
    });
});

it.each(['selected', 'first available'])('shows actual cleared limits for a %s Claude reset', choice => {
    const actionArgs = { ...accountReset, serviceId: 'claude-subscription',
        providerCreditId: choice === 'selected' ? accountReset.providerCreditId : undefined };
    const execution = receipt('consumed');
    const rows = settledRows('connectedServices.quota.reset', actionArgs, 'executed', {
        ...execution, result: { ...execution.result, receipt: { ...execution.result.receipt,
            clearedProviderLimitIds: ['five_hour', 'seven_day_opus'] } },
    });
    expect(rows.find(row => row.title === 'Limit')).toMatchObject({
        reference: { kind: 'usageResetLimits', used: true, clearedProviderLimitIds: ['five_hour', 'seven_day_opus'] },
    });
    expect(rows.find(row => row.path === 'spends')?.value).toBe('This reset was used.');
});

it.each(['usage.sources.consent.set', 'usage.sources.stop', 'usage.sources.history.delete'])(
    'still reads a %s request settled before these lines were stored', actionId => {
        const stored = actionId === DELETE ? { ...source, scope: 'all', collection: 'stops' } : source;
        const described = describeApprovalActionFields({ actionId, actionArgs: stored, status: 'executed' });
        expect(described.unrepresentable).toBeNull();
        expect(readable(described.rows).slice(0, 2)).toEqual([named, machine]);
    });

const PRIVATE_RECAP = 'usage.recap.private.deliver';
const recap = (request: object) => ({ query: { period: { relative: '30days' } }, intent: 'save', ...request });
const facts = (actionId: string, actionArgs: unknown, status: 'open' | 'executed') => {
    const described = describeRequest(actionId, actionArgs, status);
    expect(described.unrepresentable).toBeNull();
    return Object.fromEntries(readable(described.rows).map(row => [row.title, 'value' in row ? row.value : null]));
};

describe.each(['open', 'executed'] as const)('an %s usage recap approval', status => {
    it.each([
        ['copy', /clipboard of the device you approve on.*isn’t sent anywhere/u],
        ['save', /Saved as a file on the device you approve on/u],
        ['share', /doesn’t say who gets it; you choose there/u],
    ])('says what %s does to the image and where', (intent, outcome) => {
        expect(facts(PRIVATE_RECAP, recap({ intent }), status)).toMatchObject({ Image: expect.stringMatching(outcome), Period: 'Last 30 days' });
    });

    it('takes costs, names and content from the admitted request, its defaults included', () => {
        expect(facts(PRIVATE_RECAP, recap({}), status)).toMatchObject({ Costs: 'Not shown', Names: expect.stringMatching(/^None\. Projects, people/u),
            'Also shows': 'Tokens, Active days, Model mix, Cache, Rhythm, Highlights', Usage: 'Whole usage' });
        expect(facts(PRIVATE_RECAP, recap({ selectedFields: ['tokens', 'agentMix', 'modelMix', 'names', 'dollars'], sourceSelection: 'happier_only' }), status))
            .toMatchObject({ Costs: 'Shown on the image', Names: expect.stringMatching(/^Agents and AI models\./u), 'Also shows': 'Tokens, Model mix, Agent mix', Usage: 'Happier only' });
        // The image names Agents without the names choice, and never a model.
        expect(facts(PRIVATE_RECAP, recap({ selectedFields: ['agentMix', 'modelMix'] }), status)).toMatchObject({ Names: expect.stringMatching(/^Agents\. /u) });
    });

    it('states the period, or that the request leaves it open', () => {
        expect(facts(PRIVATE_RECAP, recap({ query: { period: { startMs, endMs } } }), status))
            .toMatchObject({ Period: 'The dates below', From: String(startMs), Until: String(endMs) });
        expect(facts(PRIVATE_RECAP, recap({ query: {} }), status)).toMatchObject({ Period: 'All time' });
        expect(facts('usage.recap.deliver', { source: { kind: 'public_profile' }, intent: 'share' }, status)).toMatchObject({
            Period: expect.stringMatching(/^Not stated in the request/u), Costs: 'Not shown', Usage: 'What your public profile shows' });
    });

    it('says that a filtered request covers only part of the usage', () => {
        expect(facts(PRIVATE_RECAP, recap({ query: { period: { relative: 'all' }, projects: ['project-1'] } }), status))
            .toMatchObject({ 'Limited to': expect.stringMatching(/^Only part of your usage/u) });
        expect(facts(PRIVATE_RECAP, recap({}), status)).not.toHaveProperty('Limited to');
    });
});

it('still opens a recap settled before its facts were kept', () => {
    expect(describeApprovalActionFields({ actionId: PRIVATE_RECAP, actionArgs: null, status: 'executed' })).toMatchObject({ rows: [], unrepresentable: null });
});

it('leaves a settled Session reset to its own notice', () => {
    expect(settledRows('session.usageLimit.consumeResetCredit', sessionReset, 'executed', { ok: true, result: { ok: true } })
        .map(row => row.path)).toEqual(['sessionId', 'limit']);
});
