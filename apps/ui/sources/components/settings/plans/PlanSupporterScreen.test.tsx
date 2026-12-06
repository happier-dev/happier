import * as React from 'react';
import { AppState, Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountPlanResponseV1 } from '@happier-dev/protocol';

import { createReactNativeAppStateEmitter, renderScreen } from '@/dev/testkit';
import { resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';
import { resetLeavingSessionsResourceForTests } from '@/sync/domains/session/retention/leavingSessionsResource';
import { HAPPIER_CLOUD_SERVER_URL } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/components/qr', () => ({ QRCode: () => null }));
const modal = vi.hoisted(() => ({ show: null as null | ((...args: unknown[]) => unknown) }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    const mock = createModalModuleMock();
    modal.show = mock.spies.show as never;
    return mock.module;
});
const openBrowser = vi.hoisted(() => vi.fn(async (_url: string) => true));
vi.mock('@/utils/url/openExternalUrl', () => ({ openExternalUrl: openBrowser }));
// The platform clipboard (expo-clipboard): what a copy action hands the system.
const clipboard = vi.hoisted(() => ({ value: null as string | null }));
vi.mock('expo-clipboard', () => ({
    setStringAsync: async (value: string) => {
        clipboard.value = value;
        return true;
    },
}));

const limits = (sessions: number | null, subagents: number | null, pins: number | null) => ({
    sessionRetentionDays: sessions,
    subagentRetentionDays: subagents,
    toolOutputRetentionDays: null,
    pinnedSessions: pins,
    artifactStorageBytes: null,
});
const price = (amountMinor: number) => ({ interval: 'month' as const, amountMinor, currency: 'usd', checkoutUrl: 'https://buy.example.test/x' });

function freeOnCloud(plans: AccountPlanResponseV1['offers'] extends infer O ? O extends { plans: infer P } ? P : never : never): AccountPlanResponseV1 {
    return {
        plan: null,
        limits: limits(60, 7, 50),
        usage: { pinnedSessions: 31, artifactStorageBytes: null },
        supporter: { active: false, since: null, number: null, recurringSince: null },
        supporterRing: false,
        offers: {
            plans,
            baseLimits: limits(60, 7, 50),
            graceDays: 90,
            teams: null,
            supporter: { suggestedMonthlyMinor: 500, minimumMinor: 300, currency: 'usd', presets: { monthly: [300, 500], once: [1000] } },
            portalUrl: null,
        },
    };
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const texts = (root: { findAll: (predicate: (node: { type: unknown; props: Record<string, unknown> }) => boolean) => Array<{ props: { children?: unknown } }> }) =>
    root.findAll((node) => node.type === 'Text').map((node) => node.props.children).flat(Infinity).filter((value) => typeof value === 'string').join(' | ');

describe('PlanSupporterScreen', () => {
    let respond: () => Response;
    let leaving: () => Response;
    let summary: () => Response;
    let planReads = 0;

    const platformOS = Platform.OS;

    beforeEach(() => {
        // Hosted checkout is the web and desktop path; that is where the plan buttons exist.
        Platform.OS = 'web';
        resetAccountPlanResourceForTests();
        resetLeavingSessionsResourceForTests();
        upsertAndActivateServer({ serverUrl: HAPPIER_CLOUD_SERVER_URL });
        planReads = 0;
        leaving = () => new Response('{}', { status: 404 });
        summary = () => new Response('{}', { status: 404 });
        setRuntimeFetch(async (input) => {
            if (String(input).endsWith('/v1/account/plan')) {
                planReads += 1;
                return respond();
            }
            if (String(input).includes('/v2/sessions/leaving')) return leaving();
            if (String(input).includes('/v2/sessions/retention-summary')) return summary();
            return new Response('{}', { status: 200 });
        });
    });

    afterEach(() => {
        Platform.OS = platformOS;
        resetRuntimeFetch();
    });

    it('draws one column per offered plan with its server numbers, from a single read', async () => {
        const lite = { id: 'lite', name: 'Lite', limits: limits(90, 14, 100), prices: [price(299)] };
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        respond = () => new Response(JSON.stringify(freeOnCloud([lite, plus])), { status: 200 });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();

        expect(planReads).toBe(1);
        const ctas = screen.root.findAll((node) => typeof node.props.testID === 'string' && node.props.testID.startsWith('plan-ladder-cta-') && node.props.title !== undefined);
        expect(new Set(ctas.map((node) => node.props.testID))).toEqual(new Set(['plan-ladder-cta-lite', 'plan-ladder-cta-plus']));
        const shown = texts(screen.root as never);
        expect(shown).toContain('$2.99');
        expect(shown).toContain('$6.99');
        expect(shown).toContain('500');

        const onlyPlus = freeOnCloud([plus]);
        resetAccountPlanResourceForTests();
        respond = () => new Response(JSON.stringify(onlyPlus), { status: 200 });
        const second = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();
        const secondCtas = second.root.findAll((node) => typeof node.props.testID === 'string' && node.props.testID.startsWith('plan-ladder-cta-') && node.props.title !== undefined);
        expect(new Set(secondCtas.map((node) => node.props.testID))).toEqual(new Set(['plan-ladder-cta-plus']));
    });

    it('shows an error and no plan at all when the first read fails', async () => {
        respond = () => new Response('down', { status: 503 });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();

        expect(screen.root.findAll((node) => node.props.testID === 'plan-supporter-error').length).toBeGreaterThan(0);
        expect(screen.root.findAll((node) => node.props.testID === 'plan-ladder')).toHaveLength(0);
        expect(screen.root.findAll((node) => node.props.testID === 'plan-history-stats')).toHaveLength(0);
        expect(texts(screen.root as never)).not.toMatch(/\bFree\b/);
    });

    it('starts Discord linking from the enabled active supporter row and permits retry after an unavailable reply', async () => {
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const plan = freeOnCloud([]);
        const server = upsertAndActivateServer({ serverUrl: HAPPIER_CLOUD_SERVER_URL });
        const { profile, profileScope } = storage.getState();
        storage.setState({ profile: { ...profile, id: 'supporter-42' }, profileScope: { serverId: server.id, accountId: 'supporter-42' } });
        openBrowser.mockClear();
        const url = 'https://discord.com/oauth2/authorize?state=example';
        const start = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 404 })).mockResolvedValueOnce(Response.json({ url }));
        setRuntimeFetch(async (input, init) => {
            if (String(input).endsWith('/v1/supporter/discord/start')) return start(input, init);
            if (String(input).endsWith('/v1/account/plan')) return respond();
            if (String(input).includes('/v2/sessions/leaving')) return leaving();
            if (String(input).includes('/v2/sessions/retention-summary')) return summary();
            return Response.json({});
        });

        try {
            respond = () => Response.json({ ...plan, supporter: { active: true, since: 1, number: 42, recurringSince: null }, discordAvailable: true });
            const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            await flush();
            expect(screen.findAllByTestId('plan-supporter-ring').length).toBeGreaterThan(0);
            const row = 'plan-supporter-discord';
            expect(screen.findAllByTestId(row).length).toBeGreaterThan(0);
            expect(start).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync(row);
            expect(screen.root.findAllByProps({ testID: 'plan-supporter-discord-error' }).length).toBeGreaterThan(0);
            expect(openBrowser).not.toHaveBeenCalled();

            await screen.pressByTestIdAsync(row);
            expect(start).toHaveBeenLastCalledWith(`${HAPPIER_CLOUD_SERVER_URL}/v1/supporter/discord/start`, expect.objectContaining({ method: 'POST' }));
            // After approving on Discord, the supporter comes back to Plans & Supporter in the app.
            expect(JSON.parse(String(start.mock.lastCall?.[1]?.body))).toEqual({ returnUrl: expect.stringMatching(/\/settings\/plan$/) });
            expect(openBrowser).toHaveBeenCalledExactlyOnceWith(url);
            expect(screen.root.findAllByProps({ testID: 'plan-supporter-discord-error' })).toHaveLength(0);

            await screen.update(<PlanSupporterScreen plans supporter={false} />);
            expect(screen.findAllByTestId(row)).toHaveLength(0);
        } finally {
            await act(async () => { storage.setState({ profile, profileScope }); });
        }
    });

    it('offers no Discord link where the server has not set Discord up', async () => {
        respond = () => Response.json({ ...freeOnCloud([]), supporter: { active: true, since: 1, number: 42, recurringSince: null } });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();

        expect(screen.findAllByTestId('plan-supporter-ring').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('plan-supporter-discord')).toHaveLength(0);
    });

    it('previews the exact Supporter number someone would receive, and a blank one where the server cannot say', async () => {
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const offerText = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
            texts(screen.root.find((node) => node.props.testID === 'supporter-offer-block') as never);

        respond = () => Response.json({ ...freeOnCloud([]), nextSupporterNumber: 4 });
        const next = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(offerText(next)).toContain('Supporter No.');
        expect(offerText(next)).toContain('0004');

        resetAccountPlanResourceForTests();
        respond = () => Response.json(freeOnCloud([]));
        const unknown = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(offerText(unknown)).toContain('····');
        expect(offerText(unknown)).not.toContain('0004');
    });

    it('lets a Cloud supporter copy their supporter code on the web, and never offers it on iOS or Android', async () => {
        const code = 'ab12'.repeat(8);
        const codePosts: string[] = [];
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/supporter/code') && init?.method === 'POST') {
                codePosts.push(url);
                return Response.json({ code });
            }
            if (url.endsWith('/v1/account/plan')) return respond();
            if (url.includes('/v2/sessions/leaving')) return leaving();
            if (url.includes('/v2/sessions/retention-summary')) return summary();
            return Response.json({});
        });
        respond = () => Response.json({ ...freeOnCloud([]), supporter: { active: true, since: 1, number: 7, recurringSince: null } });
        clipboard.value = null;
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');

        const web = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        await web.pressByTestIdAsync('plan-supporter-copy-code');
        await flush();
        expect(codePosts).toHaveLength(1);
        expect(clipboard.value).toBe(code);
        expect(texts(web.root)).toContain('Copied');

        for (const os of ['ios', 'android'] as const) {
            Platform.OS = os;
            resetAccountPlanResourceForTests();
            const phone = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            await flush();
            expect(phone.findAllByTestId('plan-supporter-copy-code')).toHaveLength(0);
        }
    });

    it('previews the next Cloud Supporter number on a self-hosted server from the public list, and a blank one when it cannot be read', async () => {
        upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        let publicList: () => Response = () => Response.json({ total: 3, entries: [{ number: 1, name: null }, { number: 3, name: 'Mara K.' }], githubLabels: [] });
        const publicReads: Array<{ url: string; authorized: boolean }> = [];
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/supporters/public')) {
                publicReads.push({ url, authorized: new Headers(init?.headers).has('Authorization') });
                return publicList();
            }
            if (url.endsWith('/v1/account/plan')) return respond();
            if (url.includes('/v2/sessions/leaving')) return leaving();
            if (url.includes('/v2/sessions/retention-summary')) return summary();
            return Response.json({});
        });
        respond = () => Response.json(freeOnCloud([]));
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const offerText = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
            texts(screen.root.find((node) => node.props.testID === 'supporter-offer-block') as never);

        const read = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        await flush();
        // Supporter numbers come from Happier Cloud, never from the self-hosted server, and no credential goes with the read.
        expect(publicReads).toEqual([{ url: 'https://api.happier.dev/v1/supporters/public', authorized: false }]);
        expect(offerText(read)).toContain('0004');

        publicList = () => new Response('down', { status: 503 });
        resetAccountPlanResourceForTests();
        const offline = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        await flush();
        expect(offerText(offline)).toContain('····');
    });

    it('labels the unowned pass as a preview of the one they would get', async () => {
        respond = () => Response.json({ ...freeOnCloud([]), nextSupporterNumber: 4 });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();

        expect(texts(screen.root.find((node) => node.props.testID === 'supporter-offer-block') as never)).toContain('Preview of your pass');
    });

    it('lets someone who already supports claim their pass without going through the purchase, on the web only', async () => {
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const githubStarts: string[] = [];
        setRuntimeFetch(async (input) => {
            const url = String(input);
            if (url.endsWith('/v1/supporter/github/start')) {
                githubStarts.push(url);
                return Response.json({ url: 'https://github.com/login/oauth/authorize?state=example' });
            }
            // A self-hosted claim travels with the account's pending supporter code.
            if (url.endsWith('/v1/account/supporter')) {
                return Response.json({ record: { number: null, kind: null, grantedAt: null, recurringActive: false, revokedAt: null, code: 'c'.repeat(32), publicName: null } });
            }
            if (url.endsWith('/v1/account/plan')) return respond();
            if (url.includes('/v2/sessions/leaving')) return leaving();
            if (url.includes('/v2/sessions/retention-summary')) return summary();
            return Response.json({});
        });

        // Self-hosted: both ways in. Pasting a code opens the Supporter sheet on its code entry.
        const server = upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        const { profile, profileScope } = storage.getState();
        storage.setState({ profile: { ...profile, id: 'visitor-1' }, profileScope: { serverId: server.id, accountId: 'visitor-1' } });
        respond = () => Response.json(freeOnCloud([]));
        const selfHosted = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(selfHosted.findAllByTestId('plan-already-supporter').length).toBeGreaterThan(0);
        (modal.show as unknown as { mockClear: () => void }).mockClear();
        await selfHosted.pressByTestIdAsync('plan-already-paste-code');
        const shown = (modal.show as unknown as { mock: { calls: Array<[{ props?: Record<string, unknown> }]> } }).mock.calls.at(-1)?.[0];
        // Its own small dialog, never the purchase sheet: an existing supporter is not asked to pay again.
        const { SupporterCodeSheet } = await import('@/components/plans/offer/SupporterCodeSheet');
        expect((shown as { component?: unknown } | undefined)?.component).toBe(SupporterCodeSheet);
        expect(shown?.props).not.toHaveProperty('offer');

        openBrowser.mockClear();
        await selfHosted.pressByTestIdAsync('plan-already-github');
        await flush();
        expect(githubStarts).toHaveLength(1);
        expect(openBrowser).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?state=example');

        await act(async () => { storage.setState({ profile, profileScope }); });

        // Cloud bills the account itself, so there is no code to paste; GitHub still applies.
        upsertAndActivateServer({ serverUrl: HAPPIER_CLOUD_SERVER_URL });
        resetAccountPlanResourceForTests();
        const cloud = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(cloud.findAllByTestId('plan-already-paste-code')).toHaveLength(0);
        expect(cloud.findAllByTestId('plan-already-github').length).toBeGreaterThan(0);

        // Holding both passes leaves nothing to claim.
        resetAccountPlanResourceForTests();
        respond = () => Response.json({
            ...freeOnCloud([]),
            supporter: { active: true, since: 1, number: 7, recurringSince: null },
            contributor: { number: 3, since: '2026-11-29T00:00:00.000Z' },
        });
        const both = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(both.findAllByTestId('plan-already-supporter')).toHaveLength(0);

        // Never on iOS or Android.
        for (const os of ['ios', 'android'] as const) {
            Platform.OS = os;
            resetAccountPlanResourceForTests();
            respond = () => Response.json(freeOnCloud([]));
            const phone = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            await flush();
            expect(phone.findAllByTestId('plan-already-supporter')).toHaveLength(0);
        }
    });

    it('gives a contributor-only account its own numbered Contributor card and the perks, but no supporters wall row', async () => {
        respond = () => Response.json({ ...freeOnCloud([]), contributor: { number: 1, since: '2026-11-29T00:00:00.000Z' }, discordAvailable: true });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();

        const block = screen.root.find((node) => node.props.testID === 'plan-contributor-block');
        const shown = texts(block as never);
        expect(shown).toContain('Contributor No.');
        expect(shown).toContain('0001');
        expect(shown).toContain('happier.dev/contributors');
        expect(shown).not.toContain('Supporter No.');
        expect(screen.findAllByTestId('plan-supporter-ring').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('plan-supporter-discord').length).toBeGreaterThan(0);
        // Contributors are already credited on /contributors; the wall row is for financial backers.
        expect(screen.findAllByTestId('plan-supporter-credits-switch')).toHaveLength(0);
        // A contributor can still back Happier and get a Supporter number of their own.
        expect(screen.findAllByTestId('supporter-offer-block').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('plan-pass-switch:contributor')).toHaveLength(0);

        // Supporter offer first, the Contributor pass under it, the perks' settings below both.
        const firstIndex = (testID: string) => screen.root.findAll(() => true).findIndex((node) => node.props.testID === testID);
        const order = ['supporter-offer-block', 'plan-contributor-block', 'plan-supporter-ring'].map(firstIndex);
        expect(order.every((index) => index >= 0)).toBe(true);
        expect([...order].sort((left, right) => left - right)).toEqual(order);
        // One style picker on the page, on the pass they own, never on the unowned Supporter preview.
        const pickers = (node: typeof block) => node.findAll((candidate) => candidate.props.accessibilityRole === 'radiogroup');
        expect(pickers(block).length).toBeGreaterThan(0);
        expect(pickers(screen.root.find((node) => node.props.testID === 'supporter-offer-block'))).toHaveLength(0);
        // With no financial pass, the ring they can turn on is the Contributor one.
        expect(texts(screen.root.findAll((node) => node.props.testID === 'plan-supporter-ring')[0] as never)).toContain('Contributor ring');

        openBrowser.mockClear();
        await screen.pressByTestIdAsync('plan-contributors-page');
        expect(openBrowser).toHaveBeenCalledWith('https://happier.dev/contributors');
    });

    it('keeps the style picker on a Contributor pass shown on its own', async () => {
        respond = () => Response.json({ ...freeOnCloud([]), contributor: { number: 1, since: '2026-11-29T00:00:00.000Z' } });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        // No Supporter offer on this page, so the Contributor block is the only pass block.
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter={false} />);
        await flush();

        const block = screen.root.find((node) => node.props.testID === 'plan-contributor-block');
        expect(block.findAll((candidate) => candidate.props.accessibilityRole === 'radiogroup').length).toBeGreaterThan(0);
    });

    it('gives a supporter who also contributed their own Contributor block beside the Supporter one', async () => {
        respond = () => Response.json({
            ...freeOnCloud([]),
            supporter: { active: true, since: 1, number: 7, recurringSince: null },
            contributor: { number: 3, since: '2026-11-29T00:00:00.000Z' },
        });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();

        const supporterBlock = texts(screen.root.find((node) => node.props.testID === 'plan-supporter-block') as never);
        expect(supporterBlock).toContain('Supporter No.');
        expect(supporterBlock).toContain('0007');
        expect(supporterBlock).not.toContain('Contributor No.');
        const contributorBlock = texts(screen.root.find((node) => node.props.testID === 'plan-contributor-block') as never);
        expect(contributorBlock).toContain('Contributor No.');
        expect(contributorBlock).toContain('0003');
        expect(contributorBlock).toContain('happier.dev/contributors');
        // Each card carries its own export row.
        expect(screen.findAllByTestId('plan-pass-save-png').length).toBeGreaterThanOrEqual(2);
        expect(screen.findAllByTestId('plan-pass-switch:contributor')).toHaveLength(0);
        // Both sequences stay theirs: the financial supporter keeps the wall row and the Supporter ring.
        expect(screen.findAllByTestId('plan-supporter-credits-switch').length).toBeGreaterThan(0);
        expect(texts(screen.root.findAll((node) => node.props.testID === 'plan-supporter-ring')[0] as never)).toContain('Supporter ring');
    });

    it('saves the shown card as an SVG on the web and adds it to Google Wallet through the save link', async () => {
        respond = () => Response.json({ ...freeOnCloud([]), contributor: { number: 1, since: '2026-11-29T00:00:00.000Z' }, walletAvailable: { apple: true, google: true } });
        const walletPosts: unknown[] = [];
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/supporter/wallet/google') && init?.method === 'POST') {
                walletPosts.push(JSON.parse(String(init.body)));
                return Response.json({ saveUrl: 'https://pay.google.com/gp/v/save/example' });
            }
            if (url.endsWith('/v1/account/plan')) return respond();
            if (url.includes('/v2/sessions/leaving')) return leaving();
            if (url.includes('/v2/sessions/retention-summary')) return summary();
            return Response.json({});
        });
        // The browser's download handoff: an anchor with a Blob URL.
        const downloads: Array<{ name: string; blob: Blob }> = [];
        let pending: Blob | null = null;
        const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
            pending = blob as Blob;
            return 'blob:pass';
        });
        const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        const anchorDocument = {
            createElement: () => {
                const anchor = { href: '', download: '', click: () => downloads.push({ name: anchor.download, blob: pending! }) };
                return anchor;
            },
        };
        openBrowser.mockClear();
        try {
            const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
            const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            await flush();

            vi.stubGlobal('document', anchorDocument);
            await screen.pressByTestIdAsync('plan-pass-save-svg');
            await flush();
            vi.unstubAllGlobals();
            expect(downloads.map((download) => download.name)).toEqual(['happier-contributor-0001.svg']);
            const svg = await downloads[0]!.blob.text();
            expect(svg).toContain('CONTRIBUTOR NO.');
            expect(svg).toContain('happier.dev/contributors');

            expect(screen.findAllByTestId('plan-pass-wallet-apple').length).toBeGreaterThan(0);
            await screen.pressByTestIdAsync('plan-pass-wallet-google');
            await flush();
            expect(walletPosts).toEqual([{ card: 'contributor' }]);
            expect(openBrowser).toHaveBeenCalledExactlyOnceWith('https://pay.google.com/gp/v/save/example');
            expect(screen.findAllByTestId('plan-pass-export-error')).toHaveLength(0);
        } finally {
            createObjectURL.mockRestore();
            revokeObjectURL.mockRestore();
            vi.unstubAllGlobals();
        }
    });

    it('offers each wallet only on its platforms and only where the server can sign the pass', async () => {
        const supporter = { active: true, since: 1, number: 7, recurringSince: null };
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');

        Platform.OS = 'android';
        respond = () => Response.json({ ...freeOnCloud([]), supporter, walletAvailable: { apple: true, google: true } });
        const android = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(android.findAllByTestId('plan-pass-wallet-apple')).toHaveLength(0);
        expect(android.findAllByTestId('plan-pass-wallet-google').length).toBeGreaterThan(0);
        // On a phone the pass goes to the share sheet rather than two file buttons.
        expect(android.findAllByTestId('plan-pass-share').length).toBeGreaterThan(0);
        expect(android.findAllByTestId('plan-pass-save-png')).toHaveLength(0);

        Platform.OS = 'web';
        resetAccountPlanResourceForTests();
        respond = () => Response.json({ ...freeOnCloud([]), supporter });
        const unsigned = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(unsigned.findAllByTestId('plan-pass-save-png').length).toBeGreaterThan(0);
        expect(unsigned.findAllByTestId('plan-pass-wallet-apple')).toHaveLength(0);
        expect(unsigned.findAllByTestId('plan-pass-wallet-google')).toHaveLength(0);
    });

    it("opens the account's own signed-in billing portal from Manage, and the public portal when that fails", async () => {
        const member: AccountPlanResponseV1 = {
            ...freeOnCloud([{ id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] }]),
            plan: { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: Date.UTC(2027, 0, 12), renews: true, graceEndsAt: null, overdue: false, },
            supporter: { active: true, since: 1, number: 1, recurringSince: null },
        };
        member.offers = { ...member.offers!, portalUrl: 'https://polar.sh/happier/portal' };
        respond = () => Response.json(member);
        const signedIn = 'https://polar.sh/happier/portal/session?customer_session_token=abc';
        let portal: () => Response = () => Response.json({ url: signedIn });
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/billing/portal') && init?.method === 'POST') return portal();
            if (url.endsWith('/v1/account/plan')) return respond();
            if (url.includes('/v2/sessions/leaving')) return leaving();
            if (url.includes('/v2/sessions/retention-summary')) return summary();
            return Response.json({});
        });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();

        // The plan is named at the top of Your plan, not only inside a sentence.
        expect(screen.findAllByTestId('plan-member-name').length).toBeGreaterThan(0);
        expect(texts(screen.root as never)).toContain('Happier Plus');

        openBrowser.mockClear();
        await screen.pressByTestIdAsync('plan-manage');
        expect(openBrowser).toHaveBeenCalledExactlyOnceWith(signedIn);

        portal = () => Response.json({ error: 'unavailable' }, { status: 503 });
        openBrowser.mockClear();
        await screen.pressByTestIdAsync('plan-manage');
        expect(openBrowser).toHaveBeenCalledExactlyOnceWith('https://polar.sh/happier/portal');
    });

    it('lets a supporter appear in the credits and on the wall under a name they choose, and leave again', async () => {
        respond = () => Response.json({ ...freeOnCloud([]), supporter: { active: true, since: 1, number: 1, recurringSince: null } });
        // The supporter's own record carries the name they chose (Cloud).
        let publicName: string | null = null;
        const ownRecord = () => ({
            record: { number: 1, kind: 'supporter_once', grantedAt: 1, recurringActive: false, revokedAt: null, code: 'a'.repeat(32), publicName },
        });
        const patches: unknown[] = [];
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/account/supporter') && (init?.method ?? 'GET') === 'GET') return Response.json(ownRecord());
            if (url.endsWith('/v1/supporter/profile') && init?.method === 'PATCH') {
                patches.push(JSON.parse(String(init.body)));
                return Response.json({ ok: true });
            }
            if (url.endsWith('/v1/account/plan')) return respond();
            if (url.includes('/v2/sessions/leaving')) return leaving();
            if (url.includes('/v2/sessions/retention-summary')) return summary();
            return Response.json({});
        });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();

        const toggle = () => screen.root.find((node) => node.props.testID === 'plan-supporter-credits-switch' && typeof node.props.onValueChange === 'function');
        expect(toggle().props.value).toBe(false);
        expect(screen.findAllByTestId('plan-supporter-credits-name')).toHaveLength(0);

        await act(async () => { toggle().props.onValueChange(true); });
        await flush();
        const input = (id: string) => screen.root.find((node) => node.props.testID === id && typeof node.props.onChangeText === 'function');
        await act(async () => { input('plan-supporter-credits-name').props.onChangeText('  Ada Lovelace  '); });
        await screen.pressByTestIdAsync('plan-supporter-credits-save');
        await flush();
        // A name only: links on the wall are kept for company sponsorships, so any old one is cleared.
        expect(patches).toEqual([{ publicName: 'Ada Lovelace', publicLink: null }]);
        expect(screen.findAllByTestId('plan-supporter-credits-link')).toHaveLength(0);

        await act(async () => { toggle().props.onValueChange(false); });
        await flush();
        expect(patches.at(-1)).toEqual({ publicName: null, publicLink: null });

        // Someone already on the wall opens the screen with their name in place.
        publicName = 'Ada Lovelace';
        resetAccountPlanResourceForTests();
        const again = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(again.root.find((node) => node.props.testID === 'plan-supporter-credits-switch' && typeof node.props.onValueChange === 'function').props.value).toBe(true);
        expect(again.root.find((node) => node.props.testID === 'plan-supporter-credits-name' && typeof node.props.onChangeText === 'function').props.value).toBe('Ada Lovelace');
    });

    it('lets an existing supporter support again, opening the offer on a one-time amount', async () => {
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        respond = () => Response.json({ ...freeOnCloud([]), supporter: { active: true, since: 1, number: 7, recurringSince: null } });
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();

        (modal.show as unknown as { mockClear: () => void }).mockClear();
        await screen.pressByTestIdAsync('plan-support-again');
        const shown = (modal.show as unknown as { mock: { calls: Array<[{ props?: Record<string, unknown> }]> } }).mock.calls.at(-1)?.[0];
        expect(shown?.props).toEqual(expect.objectContaining({ initialInterval: 'once' }));
    });

    it('speaks only of supporting Happier where the server offers no plans', async () => {
        const selfHosted = freeOnCloud([]);
        respond = () => new Response(JSON.stringify({ ...selfHosted, offers: { ...selfHosted.offers, baseLimits: null } }), { status: 200 });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();

        expect(screen.root.findAll((node) => node.props.testID === 'plan-ladder')).toHaveLength(0);
        expect(screen.root.findAll((node) => node.props.testID === 'plan-history-stats')).toHaveLength(0);
        expect(screen.root.findAll((node) => node.props.testID === 'supporter-offer-block').length).toBeGreaterThan(0);
        expect(texts(screen.root as never)).toContain('Support Happier');
    });

    it('describes custom history limits without branding the self-hosted server as Cloud', async () => {
        upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        respond = () => Response.json(freeOnCloud([]));
        summary = () => Response.json({ rule: null, windowDays: 90, sessions: 12, ticks: [], pinnedOlderThanCutoff: 0 });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();

        const shown = texts(screen.root as never);
        expect(shown).toContain('Support Happier');
        expect(shown).toContain('Your history on this server');
        expect(shown).toContain('sessions on this server');
        expect(shown).not.toMatch(/Happier Cloud|\bFree\b/);
        expect(screen.root.findAllByProps({ testID: 'plan-history-stats' }).length).toBeGreaterThan(0);
    });

    it('leaves the history card out on a self-hosted server that keeps everything, and keeps export under Your history', async () => {
        upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        const keepsEverything = freeOnCloud([]);
        respond = () => Response.json({ ...keepsEverything, limits: limits(null, null, null) });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();

        expect(screen.root.findAll((node) => node.props.testID === 'plan-history-stats')).toHaveLength(0);
        expect(screen.root.findAllByProps({ testID: 'plan-export-everything' }).length).toBeGreaterThan(0);
        expect(texts(screen.root as never)).not.toContain('Your history on this server');
    });

    it('pitches only history to a supporter who already has the pack, and links the leaving batch to Keep or let go', async () => {
        const lite = { id: 'lite', name: 'Lite', limits: limits(90, 14, 100), prices: [price(299)] };
        const supporterOnly = freeOnCloud([lite]);
        respond = () => new Response(JSON.stringify({
            ...supporterOnly,
            supporter: { active: true, since: Date.UTC(2026, 10, 3), number: 42, recurringSince: null },
        }), { status: 200 });
        const day = 86_400_000;
        const activity = Date.now() - 57 * day;
        leaving = () => Response.json({
            rule: { retentionDays: 60, noticeDays: 7, floorAt: Date.now() - day },
            count: 4,
            newestLeavesAt: activity + 60 * day,
            sessions: ['a', 'b', 'c', 'd'].map((id) => ({ id, updatedAt: activity, activeAt: activity })),
            nextCursor: null,
        });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();
        await flush();

        const shown = texts(screen.root as never);
        expect(shown).toContain('Lite keep more of your history');
        expect(shown).not.toContain('include the Supporter pack');
        expect(shown).toContain('Supporter since 2026');
        expect(shown).not.toContain('Supporting for');
        const review = screen.root.findAll((node) => node.props.testID === 'plan-review-leaving' && typeof node.props.onPress === 'function');
        expect(review.length).toBeGreaterThan(0);
        expect(shown).toContain('Review 4 leaving');
        expect(shown).toContain('4 leave on');
    });

    it('shows completed calendar months under the pass using only the existing plan read', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2027-02-28T12:00:00Z'));
        try {
            respond = () => Response.json({
                ...freeOnCloud([]),
                supporter: { active: true, since: Date.UTC(2025, 0, 1), number: 42, recurringSince: Date.UTC(2027, 0, 31) },
            });
            const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
            const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            await flush();

            expect(texts(screen.root as never)).toContain('Supporting for 1 month · since January 2027');
            expect(planReads).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('celebrates a Lite or Plus purchase made here with that edition on the pass', async () => {
        const lite = { id: 'lite', name: 'Lite', limits: limits(90, 14, 100), prices: [price(299)] };
        respond = () => new Response(JSON.stringify(freeOnCloud([lite])), { status: 200 });
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();
        const shows = (modal.show as unknown as { mock: { calls: Array<[{ props?: Record<string, unknown> }]> } }).mock.calls;
        const before = shows.length;

        await screen.pressByTestIdAsync('plan-ladder-cta-lite');
        await flush();
        respond = () => new Response(JSON.stringify({
            ...freeOnCloud([lite]),
            plan: { id: 'lite', name: 'Lite', via: 'account', source: null, endsAt: null, renews: true, graceEndsAt: null, overdue: false },
            supporter: { active: true, since: Date.UTC(2026, 10, 3), number: 7, recurringSince: null },
        }), { status: 200 });
        await screen.pressByTestIdAsync('plan-check-again');
        await flush();

        const opened = shows.slice(before).map(([config]) => config.props);
        expect(opened).toEqual([expect.objectContaining({ editionLabel: 'Lite' })]);
    });
    it('links the privacy policy and the terms of sale in the plans\' fine print', async () => {
        const lite = { id: 'lite', name: 'Lite', limits: limits(90, 14, 100), prices: [price(299)] };
        respond = () => Response.json(freeOnCloud([lite]));
        const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
        const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
        await flush();
        openBrowser.mockClear();

        await screen.pressByTestIdAsync('purchase-legal-privacy');
        await screen.pressByTestIdAsync('purchase-legal-terms');
        expect(openBrowser.mock.calls.map(([url]) => url)).toEqual([
            'https://docs.happier.dev/legal/privacy',
            'https://docs.happier.dev/legal/terms-of-sale',
        ]);
    });

    describe('a GitHub claim from a self-hosted server', () => {
        const code = 'c'.repeat(32);
        const contributorSince = '2026-11-30T09:00:00.000Z';
        let lookup: () => Response;
        let lookups = 0;
        let puts: Array<Record<string, unknown>> = [];
        let restoreAppState: () => void = () => {};
        let restoreProfile: () => void = () => {};

        beforeEach(() => {
            lookups = 0;
            puts = [];
            // Cloud does not know the code yet: the person has not finished on GitHub.
            lookup = () => new Response('{}', { status: 404 });
            respond = () => Response.json(freeOnCloud([]));
            setRuntimeFetch(async (input, init) => {
                const url = String(input);
                if (url.endsWith('/v1/supporter/github/start')) return Response.json({ url: 'https://github.com/login/oauth/authorize?state=example' });
                if (url === `${HAPPIER_CLOUD_SERVER_URL}/v1/supporter/lookup`) {
                    lookups += 1;
                    return lookup();
                }
                if (url.endsWith('/v1/account/supporter')) {
                    if (init?.method === 'PUT') {
                        puts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
                        // The self-hosted server now holds the Contributor grant Cloud reported.
                        respond = () => Response.json({ ...freeOnCloud([]), contributor: { number: 12, since: contributorSince } });
                        return new Response(null, { status: 204 });
                    }
                    return Response.json({ record: { number: null, kind: null, grantedAt: null, recurringActive: false, revokedAt: null, code, publicName: null } });
                }
                if (url.endsWith('/v1/account/plan')) return respond();
                return Response.json({});
            });
            const server = upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
            const { profile, profileScope } = storage.getState();
            storage.setState({ profile: { ...profile, id: 'visitor-1' }, profileScope: { serverId: server.id, accountId: 'visitor-1' } });
            restoreProfile = () => storage.setState({ profile, profileScope });
        });

        afterEach(() => {
            restoreAppState();
            restoreAppState = () => {};
            restoreProfile();
        });

        it('waits with Check again, then imports the Contributor pass from Cloud when the person comes back', async () => {
            const appState = createReactNativeAppStateEmitter('active');
            restoreAppState = appState.install(AppState);
            const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
            const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            await flush();

            await screen.pressByTestIdAsync('plan-already-github');
            await flush();
            expect(screen.findAllByTestId('plan-checkout-pending').length).toBeGreaterThan(0);

            // Checking before GitHub is done changes nothing and keeps the page waiting.
            await screen.pressByTestIdAsync('plan-check-again');
            await flush();
            expect(lookups).toBe(1);
            expect(puts).toHaveLength(0);
            expect(screen.findAllByTestId('plan-checkout-pending').length).toBeGreaterThan(0);

            // The person finishes on GitHub and switches back: the page asks Cloud on its own.
            lookup = () => Response.json({
                number: null, kind: null, grantedAt: null, recurringActive: false, revokedAt: null,
                contributor: { number: 12, since: contributorSince },
            });
            await act(async () => { appState.emit('background'); });
            await act(async () => { appState.emit('active'); });
            await flush();
            await flush();

            expect(lookups).toBe(2);
            expect(puts).toEqual([{ code, facts: expect.objectContaining({ contributor: { number: 12, since: contributorSince } }) }]);
            expect(screen.findAllByTestId('plan-contributor-block').length).toBeGreaterThan(0);
            expect(screen.findAllByTestId('plan-checkout-pending')).toHaveLength(0);

            // Nothing is pending any more, so a later return asks nobody.
            await act(async () => { appState.emit('background'); });
            await act(async () => { appState.emit('active'); });
            await flush();
            expect(lookups).toBe(2);
        });

        it('checks once when GitHub sends the person back to this page', async () => {
            const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
            await renderScreen(<PlanSupporterScreen plans={false} supporter githubReturn />);
            await flush();
            await flush();

            expect(lookups).toBe(1);
        });
    });
});
