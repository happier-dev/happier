import { expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { Settings } from '@/sync/domains/settings/settings';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';

const sentry = vi.hoisted(() => ({ captureException: vi.fn(), init: vi.fn(), close: vi.fn(async () => true) }));

// The reporting SDK is the crash transport boundary.
vi.mock('@sentry/react-native', () => sentry);
vi.mock('@/config', async (importOriginal) => {
    const { config } = await importOriginal<typeof import('@/config')>();
    return { config: { ...config, happierAnalyticsUrl: 'https://analytics.example.test/events', happierAnalyticsKey: 'pub_test' } };
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);

const events = ['own opt-out', 'own language', 'another tab saves an opt-out', 'another tab allows reporting', 'an opt-out waits in another tab', 'push', 'late push', 'accepted', 'refused', 'reload'] as const;
type Event = (typeof events)[number];

/**
 * Shown and stored = the newest document the Home accepted, with the changes still waiting laid over it, whatever happens
 * in whatever order. A refused change is no longer waiting, except the person's own "off", which counts here until the Home takes it.
 */
it.each([{ start: 'nothing waits', optedOut: false }, { start: 'an own opt-out waits', optedOut: true }])(
    'keeps settings and reporting right for every pair of events when $start', async ({ optedOut }) => {
    vi.stubEnv('EXPO_PUBLIC_SENTRY_DSN', 'https://public@crashes.example.test/1');
    const accountId = `owner-${optedOut}`;
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await harness.addHome({ name: 'Orders', serverUrl: 'https://orders.example', accountId, currentAccount: true,
        accountEncryptionMode: 'plain', credentials });
    const scope = { serverId, accountId };
    const { loadAccountSettings, loadPendingAccountSettings, saveAccountSettings, savePendingAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
    const { loadStartupAccountPrivacyChoices, loadStartupAccountSettings } = await import('@/sync/domains/state/startupAccountSettings');
    const { getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { handleSocketUpdate } = await import('@/sync/engine/socket/socket');
    const { applySettingsLocalDelta, syncSettings } = await import('./syncSettings');
    const { isAccountSettingsDocumentRefused } = await import('./writeback/postAccountSettingsV2');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { tracking } = await import('@/track');
    const { captureExceptionIfEnabled, resetCrashReportsOnLogout } = await import('@/utils/system/sentry');

    /** What waits on this device is in the one record all tabs share. */
    const waiting = () => loadPendingAccountSettings(scope);
    const keepWaiting = (next: Partial<Settings>) => savePendingAccountSettings(scope, next);
    type Doc = { analyticsOptOut: boolean; crashReportsOptOut: boolean; preferredLanguage: string | null };
    const allowed: Doc = { analyticsOptOut: false, crashReportsOptOut: false, preferredLanguage: null };
    const off = { analyticsOptOut: true, crashReportsOptOut: true };
    let home = { version: 10, doc: allowed };
    let known = home;
    let expectedWaiting: Partial<Doc> = {};
    let untouched = false;
    const reported: string[] = [];
    let posted: (() => void) | undefined;
    let writes = 0;
    /** The Home has saved the next write; its answer arrives when this settles. */
    let delivery = Promise.resolve();
    let reply: Promise<'accepted' | 'refused'> = Promise.resolve('accepted');

    harness.answer(serverId, '/v1/account/encryption', { body: { mode: 'plain', updatedAt: 1 } });
    harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname !== '/v2/account/settings') return harness.request(input, init);
        const content = () => ({ t: 'plain', v: home.doc });
        if (init?.method !== 'POST') return Response.json({ content: content(), version: home.version });
        const write = JSON.parse(String(init.body));
        writes += 1;
        posted?.();
        if (await reply === 'refused') return Response.json({ success: false, error: 'invalid', reason: 'tooLarge' });
        if (write.expectedVersion !== home.version) return Response.json({ success: false, error: 'version-mismatch',
            currentVersion: home.version, currentContent: content() }, { status: 409 });
        home = { version: home.version + 1, doc: { ...allowed, ...write.content.v } };
        const accepted = Response.json({ success: true, version: home.version });
        const late = delivery;
        delivery = Promise.resolve();
        await late;
        return accepted;
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
        reported.push(...JSON.parse(String(init?.body)).events.map((event: { name: string }) => event.name));
        return new Response();
    }));

    const change = (delta: Partial<Doc>) => {
        // Choosing what is shown already changes nothing.
        const { settings } = storage.getState();
        if (Object.entries(delta).some(([key, value]) => settings[key as keyof Doc] !== value)) {
            expectedWaiting = { ...expectedWaiting, ...delta };
            untouched = false;
        }
        applySettingsLocalDelta({ expectedSettingsScope: scope, delta, settingsSecretsKey: null, getPendingSettings: waiting,
            setPendingSettings: keepWaiting, trySavePendingSettings: keepWaiting,
            schedulePendingSettingsFlush: () => {} });
    };
    const push = async (version: number, doc: Doc) => {
        const noop = () => {};
        await handleSocketUpdate({
            update: { id: `settings-${version}`, seq: version, createdAt: version, body: { t: 'update-account', id: accountId,
                settingsV2: { content: { t: 'plain', v: doc }, version } } },
            credentials, encryption: null, settingsScope: scope, sourceServerId: serverId, getPendingSettings: waiting,
            artifactDataKeys: new Map(), applySessions: noop, fetchSessions: noop, applyMessages: noop, onSessionVisible: noop,
            isSessionMessagesLoaded: () => false, getSessionMaterializedMaxSeq: () => 0, markSessionMaterializedMaxSeq: noop,
            onMessageGapDetected: noop, assumeUsers: async () => {}, applyTodoSocketUpdates: async () => {},
            invalidateMachines: noop, invalidateSessions: noop, invalidateArtifacts: noop, invalidateFriends: noop,
            invalidateFeed: noop, invalidateAutomations: noop, invalidateTodos: noop, log: { log: noop },
        });
    };
    const send = (sync: typeof syncSettings) => sync({ credentials, encryption: null, settingsScope: scope, pendingSettings: waiting(),
        getPendingSettings: waiting, clearPendingSettings: keepWaiting,
        requestContext: { scope, endpointUrl: 'https://orders.example', request: account.request } });
    /** `during` happens while the Home has the write and has not answered yet. */
    const save = async (answer: 'accepted' | 'refused', during?: () => Promise<void>) => {
        const submitted = { ...expectedWaiting };
        const read = home;
        const answered = createDeferred<'accepted' | 'refused'>();
        const arrived = createDeferred<void>();
        posted = arrived.resolve;
        reply = answered.promise;
        const sent = send(syncSettings).then(() => 'accepted', (error: unknown) => isAccountSettingsDocumentRefused(error) ? 'refused' : error);
        const sends = Object.keys(submitted).length > 0;
        if (sends) await Promise.race([arrived.promise, sent]);
        await during?.();
        answered.resolve(answer);
        const outcome = sends ? answer : 'accepted';
        expect(await sent).toBe(outcome);
        for (const key of Object.keys(submitted) as (keyof Doc)[]) {
            const keepsOwnOff = outcome === 'refused' && key !== 'preferredLanguage' && submitted[key] === true;
            if (!keepsOwnOff && expectedWaiting[key] === submitted[key]) delete expectedWaiting[key];
        }
        const newest = outcome === 'refused' ? read : home;
        if (newest.version > known.version) known = newest;
    };
    const run = async (event: Event, during?: () => Promise<void>) => {
        // An older push is dropped before it reaches the settings.
        if (!event.startsWith('own') && !(event === 'late push' && untouched)) untouched = event.includes('another tab');
        if (event === 'own opt-out') change(off);
        else if (event === 'own language') change({ preferredLanguage: storage.getState().settings.preferredLanguage === 'fr' ? 'de' : 'fr' });
        else if (event === 'accepted' || event === 'refused') await save(event, during);
        else if (event === 'late push') await push(known.version - 1, allowed);
        else if (event === 'reload') {
            storage.getState().clearSettingsScope();
            await storage.getState().activateSettingsScope(scope);
        } else if (event === 'an opt-out waits in another tab') {
            keepWaiting({ ...waiting(), ...off });
            expectedWaiting = { ...expectedWaiting, ...off };
            // The browser tells this tab.
            storage.getState().applySettingsLocal({}, true, waiting());
            untouched = false;
        } else {
            home = { version: home.version + 1, doc: event === 'another tab saves an opt-out' ? { ...home.doc, ...off } : allowed };
            if (event === 'push') await push(home.version, home.doc);
            // The other tab writes the record both tabs share; this App has not touched its settings since.
            else saveAccountSettings(scope, settingsParse(home.doc), home.version);
            known = home;
        }
    };
    const check = async (label: string) => {
        const shown = { ...known.doc, ...expectedWaiting };
        const stored = loadAccountSettings(scope);
        expect({ label, version: stored.version, waiting: waiting() })
            .toEqual({ label, version: known.version, waiting: expectedWaiting });
        // What the next start and every other reader of this device's record would take.
        const { analyticsOptOut, crashReportsOptOut } = shown;
        expect({ label, stored: stored.settings, started: loadStartupAccountSettings(), privacy: loadStartupAccountPrivacyChoices() })
            .toMatchObject({ label, stored: shown, started: { scope, settings: shown }, privacy: { analyticsOptOut, crashReportsOptOut } });
        // Until this App touches its settings again it cannot know what another tab saved.
        if (untouched) { await tracking?.flush(); reported.length = 0; sentry.captureException.mockClear(); return; }
        expect({ label, shown: storage.getState().settings, version: storage.getState().settingsVersion })
            .toMatchObject({ label, shown, version: known.version });
        tracking?.screen(label);
        tracking?.capture('message_sent');
        captureExceptionIfEnabled(new Error(label));
        await tracking?.flush();
        expect({ label, reported: reported.splice(0).filter(name => shown.analyticsOptOut || name !== 'setting_changed'), crashes: sentry.captureException.mock.calls.length })
            .toEqual({ label, reported: shown.analyticsOptOut ? [] : ['$screen', 'message_sent'], crashes: shown.crashReportsOptOut ? 0 : 1 });
        sentry.captureException.mockClear();
    };
    const begin = async () => {
        savePendingAccountSettings(scope, {});
        expectedWaiting = {};
        home = { version: home.version + 2, doc: allowed };
        known = home;
        await push(home.version, home.doc);
        if (optedOut) change(off);
        await tracking?.flush();
        reported.length = 0;
        sentry.captureException.mockClear();
    };

    saveAccountSettings(scope, settingsParse(allowed), home.version);
    await storage.getState().activateSettingsScope(scope);
    const account = await captureLazyActionAccountContext(serverId);
    try {
        for (const first of events) for (const second of events) {
            await begin();
            await run(first);
            await check(first);
            await run(second);
            await check(`${first}, then ${second}`);
            if ((first !== 'accepted' && first !== 'refused') || second === 'accepted' || second === 'refused') continue;
            await begin();
            // Something has to be under way for the second event to overtake.
            await run('own language');
            await tracking?.flush();
            reported.length = 0;
            await run(first, () => run(second));
            await check(`${second} while the ${first} save is under way`);
        }
        // The Home already has what the other tab chooses while this tab's opposite choice is on its way.
        const mutationOrder = './accountSettingsMutationOrder';
        vi.doMock(mutationOrder, () => ({ runAccountSettingsMutation: (_scope: unknown, work: () => Promise<unknown>) => work() }));
        const otherTabModule: string = './syncSettings?other-tab';
        const otherTab = await import(/* @vite-ignore */ otherTabModule) as typeof import('./syncSettings');
        vi.doUnmock(mutationOrder);
        const on = { analyticsOptOut: false, crashReportsOptOut: false };
        for (const { choice, older, newer } of [{ choice: 'off', older: on, newer: off }, { choice: 'allow', older: off, newer: on }])
            for (const firstAtHome of ['this tab', 'the other tab']) {
            const label = `${choice} in another tab while the opposite is on its way, ${firstAtHome} first`;
            await begin();
            if (optedOut) await run('accepted');
            home = { version: home.version + 1, doc: { ...allowed, ...newer } };
            await push(home.version, home.doc);
            known = home;
            change(older);
            const answered = createDeferred<'accepted' | 'refused'>();
            const arrived = createDeferred<void>();
            posted = arrived.resolve;
            reply = answered.promise;
            const sent = send(syncSettings);
            await arrived.promise;
            reply = Promise.resolve('accepted');
            keepWaiting({ ...waiting(), ...newer });
            if (firstAtHome === 'the other tab') await send(otherTab.syncSettings);
            answered.resolve('accepted');
            await sent;
            if (firstAtHome === 'this tab') await send(otherTab.syncSettings);
            expect({ label, home: home.doc }).toMatchObject({ label, home: newer });
            expectedWaiting = {};
            known = home;
            untouched = false;
            await tracking?.flush();
            reported.length = 0;
            sentry.captureException.mockClear();
            await check(label);
        }
        for (const later of ['this device', 'this device, its answer still on its way', 'another device'] as const) {
            const label = `the answer to an older choice arrives after a later one on ${later}`;
            await begin();
            if (optedOut) await run('accepted');
            const older = later === 'another device' ? on : off;
            home = { version: home.version + 1, doc: { ...allowed, ...(later === 'another device' ? off : on) } };
            await push(home.version, home.doc);
            const late = createDeferred<void>();
            const arrived = createDeferred<void>();
            posted = arrived.resolve;
            reply = Promise.resolve('accepted');
            delivery = late.promise;
            change(older);
            const sent = send(syncSettings);
            await arrived.promise;
            let otherSent: Promise<unknown> = Promise.resolve();
            const otherLate = createDeferred<void>();
            if (later !== 'another device') {
                await vi.waitFor(() => expect(home.doc).toMatchObject(off));
                known = home;
                if (later !== 'this device') delivery = otherLate.promise;
                keepWaiting({ ...waiting(), ...on });
                otherSent = send(otherTab.syncSettings);
                if (later === 'this device') await otherSent;
                else await vi.waitFor(() => expect(home.doc).toMatchObject(on));
                keepWaiting({ ...waiting(), ...off });
                expectedWaiting = off;
            } else {
                await vi.waitFor(() => expect(home.doc).toMatchObject(on));
                home = { version: home.version + 1, doc: { ...home.doc, ...off } };
                await push(home.version, home.doc);
                expectedWaiting = {};
            }
            const settle = async () => {
                untouched = false;
                await tracking?.flush();
                reported.length = 0;
                sentry.captureException.mockClear();
                await check(`${label}, before the next save`);
            };
            if (later !== 'this device, its answer still on its way') known = home;
            late.resolve();
            await sent;
            await settle();
            otherLate.resolve();
            await otherSent;
            known = home;
            await settle();
            await send(syncSettings);
            expect({ label, home: home.doc }).toMatchObject({ label, home: off });
            expectedWaiting = {};
            known = home;
            untouched = false;
            await tracking?.flush();
            reported.length = 0;
            sentry.captureException.mockClear();
            await check(label);
        }
        const persistence = getPersistenceStorage();
        const original = persistence.set;
        const onFullDevice = async (refusedKeys: readonly string[], work: () => Promise<unknown>) => {
            const set = vi.spyOn(persistence, 'set').mockImplementation((key, value) => {
                if (refusedKeys.some(prefix => key.startsWith(prefix))) throw new Error('This device is full.');
                original.call(persistence, key, value);
            });
            await work().finally(() => set.mockRestore());
        };
        const saveOnFullDevice = (answer: 'accepted' | 'refused', refusedKeys: readonly string[]) =>
            onFullDevice(refusedKeys, () => save(answer));
        const record = 'account-settings:v2:';
        for (const answer of ['accepted', 'refused'] as const) for (const reload of [false, true]) {
            const label = `${answer} without room for the record${reload ? ', reload' : ''}`;
            await begin();
            await run('own opt-out');
            await run('own language');
            await saveOnFullDevice(answer, [record]);
            await check(label);
            if (reload) { await run('reload'); await check(label); }
            const sent = writes;
            await run('accepted');
            await check(`${label}, next save`);
            // The Home has it already: nothing is sent twice.
            if (answer === 'accepted') expect(writes).toBe(sent);
            // A choice the Home took is no longer this device's own: a newer document decides.
            await begin();
            change(off);
            await run('accepted');
            change({ analyticsOptOut: false, crashReportsOptOut: false });
            await saveOnFullDevice('accepted', [record]);
            home = { version: home.version + 1, doc: { ...home.doc, ...off } };
            known = home;
            await push(home.version, home.doc);
            await tracking?.flush();
            reported.length = 0;
            sentry.captureException.mockClear();
            await check(`${label}, then off from elsewhere`);
            if (reload) { await run('reload'); await check(`${label}, then off from elsewhere`); }
            const settled = writes;
            await run('accepted');
            await check(`${label}, then off from elsewhere, next save`);
            expect(writes).toBe(settled);
        }
        // A device that can store nothing at all keeps the person's own "off", and only that.
        await begin();
        change(off);
        await run('own language');
        const anyRecord = [record, 'account-settings-newer:'];
        await saveOnFullDevice('accepted', anyRecord);
        const sent = writes;
        await onFullDevice(anyRecord, () => send(syncSettings));
        await onFullDevice(anyRecord, () => send(syncSettings));
        // The Home confirmed it: it waits here for the next start only.
        expect(writes).toBe(sent);
        expect(loadPendingAccountSettings(scope)).toEqual(off);
        expect(loadStartupAccountPrivacyChoices()).toEqual(off);
        await run('reload');
        expect(storage.getState().settings).toMatchObject(off);
    } finally {
        account.dispose();
        storage.getState().clearSettingsScope();
        resetCrashReportsOnLogout();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        await harness.reset();
    }
}, 120_000);
