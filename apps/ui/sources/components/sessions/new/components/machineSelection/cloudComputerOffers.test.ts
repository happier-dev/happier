import { describe, expect, it, vi } from 'vitest';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storageStore';

import { formatCloudComputerHoursReset } from '@/components/settings/machines/managed/cloudComputerPresentation';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import type { CloudComputerOffer } from '@/sync/api/machines/cloudComputerOfferApi';
import { t } from '@/text';
import { buildCloudComputerOffers } from './cloudComputerOffers';

const nowMs = Date.UTC(2026, 11, 24);

const homeId = 'srv_home-a';
const own = { includedMillicredits: 30_000, availableMillicredits: 24_500 };
const acme = { team: { id: 'acme', name: 'Acme' }, includedMillicredits: 30_000, availableMillicredits: 0 };
const north = { team: { id: 'north', name: 'North' }, includedMillicredits: null, availableMillicredits: null };

function preset(id: string, funding: { kind: 'home'; size: 'small' | 'standard'; teamId?: string }, over: Record<string, unknown> = {}) {
    return createPlainManagedMachinePresetFixture({ id, homeId, revision: 2, name: id, owner: { kind: 'account', accountId: 'me' }, funding, ...over }).opened;
}
function build(sources: CloudComputerOffer['sources'], over: Partial<Parameters<typeof buildCloudComputerOffers>[0]> = {}) {
    return buildCloudComputerOffers({ homeId, homeName: 'Studio', accountId: 'me', presets: [], projectTeamId: null, nowMs,
        offer: { sizes: ['small', 'standard'], sources, encrypted: false }, onChoose: () => {}, ...over });
}

describe('cloud computer offers', () => {
    it('offers nothing without a source and uses the generic title for personal hours', () => {
        expect(build([])).toEqual([]);
        expect(build([own]).map(offer => offer.title)).toEqual([t('managedMachines.receipt.newCloudComputer')]);
        expect(build([own])[0]?.subtitle).toBe(t('cloudComputers.hoursLeft', { hours: '24.5' }));
        // Added hours outlast the month.
        expect(build([{ ...own, purchasedMillicredits: 10_000 }])[0]?.subtitle).toBe(t('cloudComputers.hoursLeftShort', { hours: '24.5' }));
        // Hours nobody counts have no number to show.
        expect(build([north])[0]?.subtitle).toBeUndefined();
        expect(build([north])[0]?.sectionNote).not.toContain(t('cloudComputers.hoursNote'));
        expect(build([own, north]).every(offer => offer.sectionNote?.includes(t('cloudComputers.hoursNote')))).toBe(true);
    });

    it('names the sole Team paying in hours before choosing its computer', () => {
        const onChoose = vi.fn();
        const [option] = build([{ ...acme, availableMillicredits: 12_000 }], { onChoose, compact: true });
        option?.onSelect?.();
        expect(onChoose).toHaveBeenCalledExactlyOnceWith({ kind: 'home', size: 'small', teamId: 'acme' }, null, undefined);
        expect([option?.title, option?.subtitle].join(' ')).toContain(acme.team.name);
        expect([build([north])[0]?.title, build([north])[0]?.subtitle].join(' ')).toContain(north.team.name);
    });

    it('shows a guest the Team that pays, unavailable, and what to ask for', () => {
        const refused = { sizes: ['small' as const], teamFundingRefusals: [{ team: north.team, code: 'team_seat_required' as const }] };
        const offers = build([own], { offer: { ...refused, sources: [own], encrypted: false } });
        expect(offers.map(({ title, disabled }) => [title, !!disabled])).toEqual([
            [t('managedMachines.receipt.newCloudComputer'), false], [t('cloudComputers.forTeam', { team: 'North' }), true]]);
        expect(offers[1]).toMatchObject({ unavailableText: t('cloudComputers.teamSeatRequired') });
        expect(offers[1]?.onSelect).toBeUndefined();
        // Also where nothing else pays.
        expect(build([], { offer: { ...refused, sources: [], encrypted: false } })).toMatchObject([
            { title: t('cloudComputers.forTeam', { team: 'North' }), disabled: true }]);
    });

    it('does not offer a Start when the Home explicitly reports native readiness false for a plain Account', () => {
        const source = { ...acme, directTeamProviderSizes: ['small' as const] };
        const options = build([source], { offer: { sizes: [], sources: [source], encrypted: false, encryptedStartReady: false } });
        expect(options).toHaveLength(1);
        expect(options[0]).toMatchObject({ disabled: true, unavailableText: t('cloudComputers.teamProviderNotReady') });
        expect(options[0]?.onSelect).toBeUndefined();
    });

    it.each([
        ['spend_limit_reached', () => t('cloudComputers.teamProviderLimitReached', { date: formatCloudComputerHoursReset(nowMs) })],
        ['concurrent_computer_limit_reached', () => t('cloudComputers.teamComputersInUse')],
    ] as const)(
        'keeps the capped Team’s row disabled and says what a member can do (%s)', (code, sentence) => {
            const options = build([], { offer: { sizes: [], sources: [], encrypted: false,
                teamFundingRefusals: [{ team: acme.team, code }] } });
            expect(options).toHaveLength(1);
            expect(options[0]).toMatchObject({ title: t('cloudComputers.forTeam', { team: acme.team.name }),
                disabled: true, unavailableText: sentence() });
            expect(options[0]?.onSelect).toBeUndefined();
        });

    it('keeps a phone line short and speaks of every computer when there are several', () => {
        expect(build([own], { compact: true })[0]?.subtitle).toBe(t('cloudComputers.hoursLeftShort', { hours: '24.5' }));
        expect(build([own])[0]?.sectionNote).toContain(t('cloudComputers.operatorNote', { home: 'Studio' }));
        expect(build([own, north])[0]?.sectionNote).toContain(t('cloudComputers.operatorNoteMany', { home: 'Studio' }));
    });

    it('names each source when there are several and puts the Project’s Team first', () => {
        expect(build([own, acme, north]).map(offer => offer.title))
            .toEqual([t('managedMachines.receipt.newCloudComputer'), t('cloudComputers.forTeam', { team: 'Acme' }), t('cloudComputers.forTeam', { team: 'North' })]);
        expect(build([own, acme, north], { projectTeamId: 'north' })[0]?.title).toBe(t('cloudComputers.forTeam', { team: 'North' }));
    });

    it('keeps a source without hours in its place, unavailable, and never swaps it for another', () => {
        const onChoose = vi.fn();
        const [first, second] = build([own, acme], { projectTeamId: 'acme', onChoose });
        expect(first).toMatchObject({ title: t('cloudComputers.forTeam', { team: 'Acme' }), disabled: true });
        expect(first?.unavailableText).toContain('Jan 1');
        expect(first?.onSelect).toBeUndefined();
        second?.onSelect?.();
        expect(onChoose).toHaveBeenCalledExactlyOnceWith({ kind: 'home', size: 'small' }, null, undefined);
    });

    it.each([false, true])('keeps the Team row disabled when all its hours are held and there is no Home size (encrypted: %s)', encrypted => {
        const source = { ...acme, includedMillicredits: 0, directTeamProviderSizes: [] };
        const options = build([source], { offer: { sizes: [], sources: [source], encrypted, encryptedStartReady: false } });
        expect(options).toHaveLength(1);
        expect(options[0]).toMatchObject({ id: `managed-machine:${homeId}:cloud:acme`, disabled: true,
            unavailableText: t('cloudComputers.noneUntil', { date: formatCloudComputerHoursReset(nowMs) }) });
        expect(options[0]?.onSelect).toBeUndefined();
    });

    it('says that a running computer holds hours, and leads to it where none are left', () => {
        const onOpenRunning = vi.fn();
        const running = [{ managedId: 'mine' }, { managedId: 'acme-1', teamId: 'acme' }];
        expect(build([own])[0]?.sectionNote).not.toContain(t('cloudComputers.heldWhileOn'));
        const offers = build([own, acme], { running, onOpenRunning });
        expect(offers[0]?.sectionNote).toContain(t('cloudComputers.heldWhileOn'));
        // Only the source without hours needs the way out, and only its own computers give hours back to it.
        expect(offers.map(offer => offer.title)).toEqual([t('managedMachines.receipt.newCloudComputer'), t('cloudComputers.forTeam', { team: 'Acme' }), t('cloudComputers.stopRunning')]);
        expect(offers[2]?.stopRunning?.computers).toEqual([{ managedId: 'acme-1', name: t('cloudComputers.forTeam', { team: 'Acme' }) }]);
        offers[2]?.stopRunning?.onOpen('acme-1');
        expect(onOpenRunning).toHaveBeenCalledExactlyOnceWith('acme-1');
        expect(build([own, acme], { running: running.slice(0, 1), onOpenRunning })).toHaveLength(2);
    });

    it('shows locally known running Sessions for the payer’s stoppable computers without requests', () => {
        const original = storage.getState();
        const fetch = vi.spyOn(globalThis, 'fetch');
        const publish = (serverId: string, sessions: readonly { id: string; machineId: string; active?: boolean }[]) => {
            storage.getState().applyServerScopedSessionListRows(serverId, sessions.map(({ id, machineId, active = true }) =>
                buildSessionListRenderableFromSession(createSessionFixture({
                    id, serverId, active, thinking: false,
                    metadata: { ...createSessionFixture().metadata!, machineId },
                }))), { source: 'ordinary', mode: 'append' });
        };
        try {
            publish(homeId, [
                { id: 'working-tree', machineId: 'enrolled-0' },
                { id: 'inactive', machineId: 'enrolled-0', active: false },
                { id: 'own-hours', machineId: 'personal-machine' },
            ]);
            publish('srv_different-home', [{ id: 'different-home', machineId: 'enrolled-0' }]);
            const running = Array.from({ length: 20 }, (_, index) => ({
                managedId: `rental-${index}`, teamId: 'acme', enrolledMachineId: index === 1 ? undefined : `enrolled-${index}`,
            }));
            const requestCounts = [2, 20].map(size => {
                fetch.mockClear();
                const stop = build([acme], { running: [...running.slice(0, size),
                    { managedId: 'own-rental', enrolledMachineId: 'personal-machine' }] })
                    .find(offer => offer.id.endsWith(':stop'));
                const computers = stop?.stopRunning?.readComputers();
                expect(computers).toHaveLength(size);
                expect(computers?.slice(0, 3)).toEqual([
                    { managedId: 'rental-0', sessionIds: ['working-tree'] },
                    { managedId: 'rental-1', sessionIds: null },
                    ...(size > 2 ? [{ managedId: 'rental-2', sessionIds: [] }] : []),
                ]);
                return fetch.mock.calls.length;
            });
            expect(requestCounts).toEqual([0, 0]);
        } finally {
            storage.setState(original, true);
            fetch.mockRestore();
        }
    });

    it('says that a Team’s own provider pays, also where the Home offers nothing itself, and starts a size that provider has', () => {
        const onChoose = vi.fn();
        const direct = { ...acme, includedMillicredits: 0, directTeamProviderSizes: ['standard' as const] };
        const [only] = build([direct], { onChoose, offer: { sizes: [], sources: [direct], encrypted: false } });
        expect(only).toMatchObject({ subtitle: t('cloudComputers.teamProviderPays', { team: 'Acme' }) });
        expect(only?.disabled).toBeUndefined();
        expect(only?.sectionNote).not.toContain(t('cloudComputers.hoursNote'));
        only?.onSelect?.();
        expect(onChoose).toHaveBeenCalledExactlyOnceWith({ kind: 'home', size: 'standard', teamId: 'acme' }, null, undefined);
    });

    it('names both where the Team’s provider pays before its hours, and leaves the other entries as they are', () => {
        const [mine, both] = build([own, { ...acme, availableMillicredits: 12_000, directTeamProviderSizes: ['small'] }]);
        expect(mine?.subtitle).toBe(build([own, acme])[0]?.subtitle);
        expect(both?.subtitle).toBe([t('cloudComputers.teamProviderPaysFirst', { team: 'Acme' }), t('cloudComputers.hoursLeft', { hours: '12' })].join(' · '));
    });

    it('uses the preset already made for exactly this source, whatever it is called', () => {
        const onChoose = vi.fn();
        const mine = preset('mine', { kind: 'home', size: 'small' });
        const north1 = preset('north-1', { kind: 'home', size: 'small', teamId: 'north' });
        const presets = [preset('archived', { kind: 'home', size: 'small' }, { archivedAt: 1 }), preset('other-size', { kind: 'home', size: 'standard' }),
            preset('somebody', { kind: 'home', size: 'small' }, { owner: { kind: 'account', accountId: 'other' } }),
            preset('with-tools', { kind: 'home', size: 'small' }, { setup: { scripts: [{ body: 'x' }] } }), north1, mine];
        const offers = build([own, north], { presets, onChoose });
        expect(offers.map(offer => [offer.presetId, offer.id])).toEqual([['mine', 'managed-machine:srv_home-a:preset:mine:2'], ['north-1', 'managed-machine:srv_home-a:preset:north-1:2']]);
        offers[1]?.onSelect?.();
        expect(onChoose).toHaveBeenCalledExactlyOnceWith({ kind: 'home', size: 'small', teamId: 'north' }, north1, undefined);
    });

    it.each([false, true])('shows a saved size refused by Team policy without allowing it to start (offers remain: %s)', otherSizes => {
        const onChoose = vi.fn();
        const team = { ...acme, directTeamProviderSizes: ['standard' as const] };
        const saved = preset('Saved small computer', { kind: 'home', size: 'small', teamId: team.team.id });
        const policy = { sizePolicyRefusals: [{ size: 'small' as const, teamId: team.team.id, code: 'team_compute_policy_excluded' as const }] };
        const sources = otherSizes ? [team] : [];
        const options = build(sources, { onChoose, presets: [saved],
            offer: { sizes: [], sources, encrypted: false, ...policy } });
        const unavailable = options.filter(option => option.presetId === saved.id);
        expect(unavailable).toMatchObject([{ title: saved.name, disabled: true,
            unavailableText: t('session.startFailure.cause.team_compute_policy_excluded') }]);
        expect(unavailable[0]?.onSelect).toBeUndefined();
        if (otherSizes) options.find(option => !option.disabled)?.onSelect?.();
        expect(onChoose.mock.calls).toEqual(otherSizes ? [[{ kind: 'home', size: 'standard', teamId: team.team.id }, null, undefined]] : []);
    });

    it('passes through the selected size and payer when the Home offers encrypted starts', () => {
        const onChoose = vi.fn();
        const [option] = build([own], { onChoose,
            offer: { sizes: ['small'], sources: [own], encrypted: true, encryptedStartReady: true } });
        expect(option?.disabled).toBeUndefined();
        expect(option?.sectionNote).toContain(t('cloudComputers.operatorNote', { home: 'Studio' }));
        expect(option?.sectionNote).toContain(t('cloudComputers.encryptedStartNote'));
        option?.onSelect?.();
        expect(onChoose).toHaveBeenCalledWith({ kind: 'home', size: 'small' }, null, undefined);
    });

    it('offers an authored encrypted Setup by its own name, exact payer, and offered size', async () => {
        const { createEncryptionFromAuthCredentials } = await import('@/auth/encryption/createEncryptionFromAuthCredentials');
        const { createSealingLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { createManagedPresetRecipientCensusFixture, sealManagedPresetForFixtureAccount } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
        const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        const { projectManagedMachinePresetForRecipientV1 } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetContentV1');
        const secret = new Uint8Array(32).fill(34);
        const encryption = await createEncryptionFromAuthCredentials({ token: 'fixture', secret: encodeBase64(secret, 'base64url') });
        const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId: 'me', homeId, secret });
        const recipient = createManagedPresetRecipientCensusFixture({ accountId: 'me', currentness, contentPublicKey: encryption.contentDataKey });
        async function authored(id: string, size: 'small' | 'standard', teamId: string) {
            const funding = { kind: 'home' as const, size, teamId };
            const setup = { scripts: [{ body: 'echo prepared' }] };
            const opened = preset(id, funding, { setup });
            const sealed = await sealManagedPresetForFixtureAccount({ homeId, accountId: 'me', encryption,
                preset: { presetId: id, content: { v: 1, name: id, funding, setup }, recipientCensus: [recipient],
                    randomBytes: length => new Uint8Array(length).fill(17) } });
            return { ...opened, contentEncryptionMode: 'e2ee' as const,
                recipientProjection: projectManagedMachinePresetForRecipientV1({ ...sealed, recipientAccountId: 'me' }) };
        }
        const direct = { ...acme, includedMillicredits: 0, directTeamProviderSizes: ['standard' as const] };
        const exact = await authored('Prepared build computer', 'standard', 'acme');
        const otherSize = await authored('Prepared small computer', 'small', 'acme');
        const otherPayer = await authored('North computer', 'standard', 'north');
        const encryptedOffer = { sources: [direct], encrypted: true, encryptedStartReady: true };
        const onChoose = vi.fn();
        const options = build([direct], { offer: { ...encryptedOffer, sizes: [] }, presets: [exact, otherSize, otherPayer], onChoose });
        expect(options.map(option => option.presetId)).toEqual([undefined, exact.id]);
        options[0]?.onSelect?.();
        expect(onChoose).toHaveBeenLastCalledWith(exact.funding, null, undefined);
        expect(options[1]).toMatchObject({ title: exact.name, id: `managed-machine:${homeId}:preset:${exact.id}:${exact.revision}` });
        options[1]?.onSelect?.();
        expect(onChoose).toHaveBeenLastCalledWith(exact.funding, exact, undefined);

        const withHomeSizes = build([direct], { offer: { ...encryptedOffer, sizes: ['small'] }, presets: [otherSize] });
        expect(withHomeSizes.find(option => option.presetId === otherSize.id)).toMatchObject({ disabled: true });
    });

    it('says once why an encrypted Account can start none', () => {
        const offers = build([own, north], { offer: { sizes: ['small'], sources: [own, north], encrypted: true } });
        expect(offers).toHaveLength(1);
        expect(offers[0]).toMatchObject({ disabled: true, unavailableText: t('cloudComputers.encrypted', { home: 'Studio' }) });
        expect(offers[0]?.onSelect).toBeUndefined();
    });
});
