import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IModal } from '@/modal/types';
import type { SessionSection } from '@/sync/domains/session/organization/sections';
import { preloadTranslations, setPreferredLanguageFromSettings, SUPPORTED_LANGUAGE_CODES, type SupportedLanguage } from '@/text';

const { alert, confirm } = vi.hoisted(() => ({
    alert: vi.fn<IModal['alert']>(),
    confirm: vi.fn<IModal['confirm']>(async () => false),
}));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alert, confirm } }).module;
});

import { buildSessionOrganizationListViewState, readSessionFolderDirectMemberCount } from '@/sync/domains/session/organization/viewState';
import { confirmSessionFolderArchive, confirmSessionSectionRemoval } from './sessionSectionEditing';

const release: SessionSection = {
    address: { serverId: 'home', sectionId: 'release' },
    display: { status: 'available', value: { name: 'Release', icon: null } },
    sortKey: null,
};
const hotfixes: SessionSection = {
    address: { serverId: 'home', sectionId: 'hotfixes' },
    display: { status: 'available', value: { name: 'Hotfixes', icon: null } },
    sortKey: null,
    parentId: release.address.sectionId,
};
const followUps: SessionSection = {
    address: { serverId: 'home', sectionId: 'follow-ups' },
    display: { status: 'available', value: { name: 'Follow-ups', icon: null } },
    sortKey: null,
    parentId: hotfixes.address.sectionId,
};
const folders = [release, hotfixes, followUps];
const remove = async () => {};

async function selectLanguage(language: SupportedLanguage): Promise<void> {
    await preloadTranslations(language);
    setPreferredLanguageFromSettings(language);
}

const countPhrases = {
    ca: ['1 sessió', '3 sessions'],
    de: ['1 Session', '3 Sessions'],
    en: ['1 Session', '3 Sessions'],
    es: ['1 sesión', '3 sesiones'],
    fr: ['1 session', '3 sessions'],
    it: ['1 sessione', '3 sessioni'],
    ja: ['1 件のセッション', '3 件のセッション'],
    pl: ['1 sesja', '3 sesje'],
    pt: ['1 sessão', '3 sessões'],
    ru: ['1 сессия', '3 сессии'],
    'zh-Hans': ['1 个会话', '3 个会话'],
    'zh-Hant': ['1 個工作階段', '3 個工作階段'],
} satisfies Record<SupportedLanguage, readonly [string, string]>;

describe('Folder removal confirmation', () => {
    afterEach(() => {
        setPreferredLanguageFromSettings('en');
        alert.mockClear();
        confirm.mockClear();
    });

    it('never asks to archive Sessions until their count is known', async () => {
        confirm.mockResolvedValueOnce(true);
        const section = { address: hotfixes.address, viewState: buildSessionOrganizationListViewState({ serverId: 'home', projection: null }) };
        expect(await confirmSessionFolderArchive(undefined, section)).toBe(false);
        expect(confirm).not.toHaveBeenCalled();
        expect(alert.mock.lastCall?.[1]).toMatch(/session count.+try again/i);

        expect(await confirmSessionFolderArchive(3, section)).toBe(true);
        expect(confirm.mock.lastCall?.[1]).toMatch(/3 sessions.+subfolders/i);
    });

    it('can confirm a known empty folder but asks to retry when the roster is incomplete', async () => {
        const remove = vi.fn(async () => {});
        await confirmSessionSectionRemoval('Hotfixes', hotfixes, folders, 0, remove);
        expect(confirm.mock.lastCall?.[2]?.destructive).toBe(true);
        expect(confirm.mock.lastCall?.[1]).toContain('Follow-ups');
        confirm.mockClear();

        const state = buildSessionOrganizationListViewState({ serverId: 'home', projection: null });
        const count = readSessionFolderDirectMemberCount(state, hotfixes.address);
        expect(await confirmSessionSectionRemoval('Hotfixes', hotfixes, folders, count, remove)).toBe(false);
        expect(confirm).not.toHaveBeenCalled();
        expect(alert.mock.lastCall?.[1]).toMatch(/session count.+try again/i);
        expect(remove).not.toHaveBeenCalled();
    });

    it.each(SUPPORTED_LANGUAGE_CODES)('counts Sessions and names direct child folders in %s', async (language) => {
        await selectLanguage(language);
        const [singular, plural] = countPhrases[language];
        for (const [folder, childTitle] of [[release, 'Hotfixes'], [hotfixes, 'Follow-ups']] as const) {
            await confirmSessionSectionRemoval(folder.address.sectionId, folder, folders, 1, remove);
            const single = confirm.mock.calls.at(-1)?.[1];
            await confirmSessionSectionRemoval(folder.address.sectionId, folder, folders, 3, remove);
            const several = confirm.mock.calls.at(-1)?.[1];
            expect(single).toContain(singular);
            if (singular.slice(2) !== plural.slice(2)) expect(single).not.toContain(`1 ${plural.slice(2)}`);
            expect(several).toContain(plural);
            expect(several).toContain(childTitle);
        }
    });
});
