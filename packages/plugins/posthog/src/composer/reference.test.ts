import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { ProtocolComposerReferenceResolutionV1Schema } from '@happier-dev/plugin-sdk/protocol';
import { deriveTriageConfiguredSourceInstanceDigestV1 } from '@happier-dev/triage-sources/runtime';
import { describe, expect, it, vi } from 'vitest';

import queryIssueEventsPage from '../api/__fixtures__/queryIssueEventsPage.json' with { type: 'json' };
import { POSTHOG_CONNECTED_ACCOUNT_PURPOSE } from '../posthogContracts.js';
import type { PosthogFrozenIssueEventsRequestV1 } from '../source/detail/issueEventsContract.js';
import { encodePosthogConfiguration } from '../source/instance.js';
import type { PosthogProjectedIssueEvent } from '../ui/detail/issueEventProjection.js';
import { POSTHOG_ACTION_IDS } from '../posthogContracts.js';
import { readPosthogSampledEvents } from '../source/operations.js';

import { decodePosthogEvidenceCandidate } from './candidate.js';
import {
    createPosthogEvidenceCandidate,
    resolvePosthogEvidenceReference,
} from './reference.js';

const ACCOUNT = {
    service: { pluginId: 'happier.posthog', localId: POSTHOG_CONNECTED_ACCOUNT_PURPOSE },
    accountId: 'account-1',
} as const;

const ENTRY_ID = '00000000-0000-4000-8000-000000000001';
const EVENT_ID = '00000000-0000-4000-8000-0000000000f1';
const SECOND_EVENT_ID = '00000000-0000-4000-8000-0000000000f2';

function configuredInstance() {
    const encoded = encodePosthogConfiguration({
        v: 1,
        organizationUuid: '00000000-0000-4000-8000-0000000000a1',
        environments: [{
            teamPathId: 4821,
            teamUuid: '00000000-0000-4000-8000-0000000000d1',
            displayName: 'Storefront production',
        }],
        scanWindowPolicy: {
            kind: 'exact',
            from: '2026-07-01T00:00:00.000Z',
            to: '2026-08-15T00:00:00.000Z',
        },
        detailWindowPolicy: {
            kind: 'exact',
            from: '2026-07-16T00:00:00.000Z',
            to: '2026-08-15T00:00:00.000Z',
        },
    });
    if (!encoded.ok) throw new Error('fixture configuration must encode');
    return {
        v: 1 as const,
        instance: {
            source: { pluginId: 'happier.posthog', localId: 'posthog-error-tracking' },
            sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05',
        },
        binding: { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account: ACCOUNT },
        localInstanceKey: 'posthog-org:https://eu.posthog.com:00000000-0000-4000-8000-0000000000a1',
        configuration: { v: 1 as const, token: encoded.token },
        locator: { v: 1 as const, displayLabel: 'PostHog production' },
    };
}

function selectedEvent(uuid = EVENT_ID): PosthogProjectedIssueEvent {
    return {
        uuid,
        timestampMs: 1_760_000_000_000,
        url: 'https://shop.example/checkout/summary',
        exceptions: [{
            type: 'TypeError',
            value: 'Cannot read properties of undefined (reading \'id\')',
            frames: [{
                function: 'renderSummary',
                source: 'app/checkout/summary.tsx',
                line: 128,
                column: 17,
                inApp: true,
            }],
        }],
    };
}

function sourceContext(
    response: unknown,
    currentInstance = configuredInstance(),
) {
    const materializeListedAccount = vi.fn(async () => ({
        kind: 'httpHeaders' as const,
        headers: { authorization: 'Bearer secret' },
    }));
    const request = vi.fn(async () => ({
        status: 200,
        finalUrl: 'https://eu.posthog.com/api/projects/4821/error_tracking/query/issue_events/',
        headers: { 'content-type': 'application/json' },
        body: new TextEncoder().encode(JSON.stringify(response)),
    }));
    // The Account Action transport is outside this plugin; execute its real read below.
    const executeAction = vi.fn(async (ref: { pluginId: string; localId: string }, input: unknown) => ref.localId === POSTHOG_ACTION_IDS.issueEvents
        ? await readPosthogSampledEvents(input, value) : ({
        kind: 'read' as const,
        instances: [{ v: 1 as const, lifecycle: 'active' as const, configured: currentInstance }],
        status: 'complete' as const,
    }));
    const value = {
            signal: new AbortController().signal,
            services: {
                actions: { execute: executeAction },
                connectedAccounts: { materializeListedAccount },
                http: { request },
            },
        } as unknown as PluginInvocationContext;
    return {
        value,
        executeAction,
        materializeListedAccount,
        request,
    };
}

function disclosedCandidate(options: Readonly<{
    selected?: PosthogProjectedIssueEvent;
    selectedAbsoluteOffset?: number;
    pageOffset?: number;
}> = {}) {
    const candidate = createPosthogEvidenceCandidate({
        instance: configuredInstance(),
        localRef: {
            kindId: 'error-issue',
            collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
            entryId: ENTRY_ID,
        },
        selected: options.selected ?? selectedEvent(),
        frozenRequest: {
            v: 1,
            issueId: ENTRY_ID,
            from: '2026-07-16T00:00:00.000Z',
            to: '2026-08-15T00:00:00.000Z',
            filterTestAccounts: false,
            onlyAppFrames: false,
            include: ['exception', 'stacktrace', 'navigation', 'correlation'],
            limit: 20,
            offset: options.pageOffset ?? 0,
        },
        // Every candidate names an absolute row position, even when this fixture uses
        // the first row; a later case proves a non-first row cannot replay page start.
        selectedAbsoluteOffset: options.selectedAbsoluteOffset ?? 0,
    });
    if (candidate === null) throw new Error('fixture evidence candidate must encode');
    return candidate;
}

describe('the PostHog selected-evidence Composer reference', () => {
    it('retains selection identity and the frozen query without persisting account, origin, or route authority', () => {
        const exactFrozenQuery = {
            v: 1,
            issueId: ENTRY_ID,
            from: '2026-07-16T00:00:00.000Z',
            to: '2026-08-15T00:00:00.000Z',
            filterTestAccounts: false,
            onlyAppFrames: false,
            include: ['exception', 'stacktrace', 'navigation', 'correlation'],
            limit: 3,
            offset: 0,
        } as unknown as PosthogFrozenIssueEventsRequestV1;
        const candidate = createPosthogEvidenceCandidate({
            instance: configuredInstance(),
            localRef: {
                kindId: 'error-issue',
                collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
                entryId: ENTRY_ID,
            },
            selected: selectedEvent(),
            frozenRequest: exactFrozenQuery,
            selectedAbsoluteOffset: 0,
        });

        expect(candidate).not.toBeNull();
        const decoded = decodePosthogEvidenceCandidate(candidate?.candidate.id ?? '');
        expect(decoded).toMatchObject({
            sourceInstanceId: configuredInstance().instance.sourceInstanceId,
            teamUuid: '00000000-0000-4000-8000-0000000000d1',
            filterTestAccounts: false,
            onlyAppFrames: false,
            include: ['exception', 'stacktrace', 'navigation', 'correlation'],
        });
        expect(decoded).not.toHaveProperty('accountId');
        expect(decoded).not.toHaveProperty('origin');
        expect(decoded).not.toHaveProperty('teamPathId');
        expect(candidate?.candidate.id).not.toContain('account-1');
        expect(candidate?.candidate.id).not.toContain('https://eu.posthog.com');

        for (const override of [
            { include: ['exception', 'navigation'] },
            { filterTestAccounts: true },
            { onlyAppFrames: true },
        ]) {
            const alteredRequest = { ...exactFrozenQuery, ...override } as unknown as PosthogFrozenIssueEventsRequestV1;
            expect(createPosthogEvidenceCandidate({
                instance: configuredInstance(),
                localRef: {
                    kindId: 'error-issue',
                    collisionScope: 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1',
                    entryId: ENTRY_ID,
                },
                selected: selectedEvent(),
                frozenRequest: alteredRequest,
                selectedAbsoluteOffset: 0,
            })).toBeNull();
        }
    });

    it.each([
        ['account binding', {
            ...configuredInstance(),
            binding: {
                purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE,
                account: { ...ACCOUNT, accountId: 'account-2' },
            },
        }],
        ['deployment origin', {
            ...configuredInstance(),
            localInstanceKey: 'posthog-org:https://us.posthog.com:00000000-0000-4000-8000-0000000000a1',
        }],
    ] as const)('refuses a candidate after its configured %s changes before materializing credentials', async (_label, currentInstance) => {
        const candidate = disclosedCandidate();
        const host = sourceContext({
            ...queryIssueEventsPage,
            results: [queryIssueEventsPage.results[0]],
            hasMore: false,
            limit: 1,
            offset: 0,
        }, currentInstance);

        await expect(resolvePosthogEvidenceReference(candidate.candidate.id, host.value))
            .rejects.toMatchObject({ code: 'posthog/evidence-unavailable' });
        expect(host.executeAction).toHaveBeenCalledTimes(1);
        expect(host.materializeListedAccount).not.toHaveBeenCalled();
        expect(host.request).not.toHaveBeenCalled();
    });

    it('re-reads one exact selected occurrence through the configured account before publishing bounded evidence', async () => {
        const candidate = disclosedCandidate();
        const host = sourceContext({
            ...queryIssueEventsPage,
            results: [queryIssueEventsPage.results[0]],
            hasMore: false,
            limit: 1,
            offset: 0,
        });

        const resolved = await resolvePosthogEvidenceReference(candidate.candidate.id, host.value);

        expect(host.request).toHaveBeenCalledTimes(1);
        const request = host.request.mock.calls[0]?.[0] as Readonly<{ body: Uint8Array }>;
        expect(JSON.parse(new TextDecoder().decode(request.body))).toEqual({
            issueId: ENTRY_ID,
            dateRange: {
                date_from: '2026-07-16T00:00:00.000Z',
                date_to: '2026-08-15T00:00:00.000Z',
            },
            filterTestAccounts: false,
            onlyAppFrames: false,
            include: ['exception', 'stacktrace', 'navigation', 'correlation'],
            limit: 1,
            offset: 0,
        });
        expect(resolved.id).toBe(candidate.candidate.id);
        expect(resolved.context).toContain('TypeError');
        expect(resolved.context).toContain('renderSummary');
        // The resolver gets a provider-shaped properties bag, but selected evidence is
        // built only from the boundary projector’s allowlist after exact UUID equality.
        expect(resolved.context).not.toContain('person-distinct-id-must-not-survive');
        expect(resolved.context).not.toContain('buyer@example.invalid');
        expect(resolved.context).not.toContain('sentinel-must-not-survive');
        expect(resolved.context).not.toContain('00000000-0000-4000-8000-0000000000c1');
    });

    it('does not invent a second eight-frame excerpt of the already bounded event projection', async () => {
        const candidate = disclosedCandidate();
        const frames = Array.from({ length: 9 }, (_, index) => ({
            function: `projectedFrame${String(index + 1)}`,
            source: `app/frame-${String(index + 1)}.ts`,
            line: index + 1,
            column: 1,
            in_app: true,
        }));
        const host = sourceContext({
            ...queryIssueEventsPage,
            results: [{
                ...queryIssueEventsPage.results[0],
                properties: {
                    ...queryIssueEventsPage.results[0]?.properties,
                    $exception_list: [{
                        type: 'TypeError',
                        value: 'all projected frames remain selected evidence',
                        stacktrace: { type: 'resolved', frames },
                    }],
                },
            }],
            hasMore: false,
            limit: 1,
            offset: 0,
        });

        const resolved = await resolvePosthogEvidenceReference(candidate.candidate.id, host.value);

        expect(resolved.context).toContain('projectedFrame9');
    });

    it('fits whole selected-event evidence against the canonical Composer resolution contract', async () => {
        const candidate = disclosedCandidate();
        const padding = '\\\"'.repeat(192);
        const frames = Array.from({ length: 80 }, (_, index) => ({
            function: `projectedFrame${String(index + 1)}-${padding}`,
            source: `app/frame-${String(index + 1)}-${padding}.ts`,
            line: index + 1,
            column: 1,
            in_app: true,
        }));
        const host = sourceContext({
            ...queryIssueEventsPage,
            results: [{
                ...queryIssueEventsPage.results[0],
                properties: {
                    ...queryIssueEventsPage.results[0]?.properties,
                    $exception_list: [{
                        type: 'TypeError',
                        value: 'large selected occurrence',
                        stacktrace: { type: 'resolved', frames },
                    }],
                },
            }],
            hasMore: false,
            limit: 1,
            offset: 0,
        });

        const resolved = await resolvePosthogEvidenceReference(candidate.candidate.id, host.value);

        expect(ProtocolComposerReferenceResolutionV1Schema.safeParse(resolved).success).toBe(true);
        expect(resolved.context).toContain('projectedFrame1');
        expect(resolved.context).not.toContain('projectedFrame80');
        expect(resolved.context).toMatch(/Agent evidence omitted to fit Composer context: \d+ frames?\./);
        // The fitted boundary drops whole rendered frames rather than slicing
        // provider-controlled strings at an arbitrary character boundary.
        const expectedFrameLines = new Set(frames.map((frame) => (
            `  at ${frame.function} (${frame.source}:${String(frame.line)}:${String(frame.column)})`
        )));
        const admittedFrameLines = resolved.context.split('\n').filter((line) => line.startsWith('  at '));
        expect(admittedFrameLines.length).toBeGreaterThan(0);
        expect(admittedFrameLines.every((line) => expectedFrameLines.has(line))).toBe(true);
    });

    it('refuses a changed or multiply returned occurrence instead of publishing selection bytes', async () => {
        const candidate = disclosedCandidate();
        const host = sourceContext({
            ...queryIssueEventsPage,
            results: [
                queryIssueEventsPage.results[0],
                { ...queryIssueEventsPage.results[0], uuid: '00000000-0000-4000-8000-0000000000f2' },
            ],
            hasMore: false,
            limit: 1,
            offset: 0,
        });

        await expect(resolvePosthogEvidenceReference(candidate.candidate.id, host.value))
            .rejects.toMatchObject({ code: 'posthog/evidence-unavailable' });
        expect(host.request).toHaveBeenCalledTimes(1);
    });

    it('replays an occurrence from a saved draft using the previous candidate format', async () => {
        const digest = deriveTriageConfiguredSourceInstanceDigestV1(configuredInstance());
        const id = [
            'ph2', configuredInstance().instance.sourceInstanceId, digest,
            '00000000-0000-4000-8000-0000000000d1', ENTRY_ID,
            '2026-07-16T00:00:00.000Z', '2026-08-15T00:00:00.000Z',
            'q1', '3', '0', '0', EVENT_ID,
        ].join('|');
        const host = sourceContext({
            ...queryIssueEventsPage,
            results: [queryIssueEventsPage.results[0]],
            hasMore: false,
            limit: 1,
            offset: 0,
        });

        await expect(resolvePosthogEvidenceReference(id, host.value)).resolves.toMatchObject({ id });
    });

    it('replays the selected row\'s absolute offset rather than the frozen page start', async () => {
        const candidate = disclosedCandidate({
            selected: selectedEvent(SECOND_EVENT_ID),
            selectedAbsoluteOffset: 21,
            pageOffset: 20,
        });
        const host = sourceContext({
            ...queryIssueEventsPage,
            results: [{ ...queryIssueEventsPage.results[0], uuid: SECOND_EVENT_ID }],
            hasMore: false,
            limit: 1,
            offset: 21,
        });

        await expect(resolvePosthogEvidenceReference(candidate.candidate.id, host.value))
            .resolves.toMatchObject({ id: candidate.candidate.id });

        const request = host.request.mock.calls[0]?.[0] as Readonly<{ body: Uint8Array }>;
        expect(JSON.parse(new TextDecoder().decode(request.body))).toMatchObject({
            limit: 1,
            offset: 21,
        });

        const changed = sourceContext({
            ...queryIssueEventsPage,
            results: [queryIssueEventsPage.results[0]],
            hasMore: false,
            limit: 1,
            offset: 21,
        });
        await expect(resolvePosthogEvidenceReference(candidate.candidate.id, changed.value))
            .rejects.toMatchObject({ code: 'posthog/evidence-unavailable' });
    });
});
