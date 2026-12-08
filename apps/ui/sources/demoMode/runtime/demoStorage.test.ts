// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';

it('selects volatile draft persistence and protects retained browser storage', async () => {
    const realLocalStorage = window.localStorage;
    const realSessionStorage = window.sessionStorage;
    realLocalStorage.setItem('retained-home', 'real-home');
    realSessionStorage.setItem('retained-tab', 'real-tab');
    const write = vi.spyOn(Storage.prototype, 'setItem');
    const remove = vi.spyOn(Storage.prototype, 'removeItem');
    const clear = vi.spyOn(Storage.prototype, 'clear');
    const cookieWrite = vi.spyOn(Document.prototype, 'cookie', 'set');
    const indexedDbOpen = vi.fn();
    vi.stubGlobal('indexedDB', { open: indexedDbOpen });
    const { installDemoBrowserStorage } = await import('./demoStorage');
    installDemoBrowserStorage();
    const { getSessionDraftPersistenceStorage, prepareSessionDraftPersistenceStorage } =
        await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');

    expect(window.indexedDB).toBeUndefined();
    window.localStorage.setItem('demo-profile', 'Northstar');
    window.sessionStorage.setItem('demo-tab', 'checkout');
    expect(Object.keys(window.localStorage)).toEqual(['demo-profile']);
    expect(window.localStorage.key(0)).toBe('demo-profile');
    expect(Object.keys(window.sessionStorage)).toEqual(['demo-tab']);
    expect(window.localStorage.getItem('retained-home')).toBeNull();
    expect(window.sessionStorage.getItem('retained-tab')).toBeNull();

    await prepareSessionDraftPersistenceStorage();
    const drafts = getSessionDraftPersistenceStorage();
    drafts.set('demo-draft', 'hello');
    expect(drafts.getString('demo-draft')).toBe('hello');
    drafts.delete('demo-draft');
    expect(drafts.getString('demo-draft')).toBeUndefined();
    installDemoBrowserStorage();
    expect(Object.keys(window.localStorage)).toEqual([]);
    expect(Object.keys(window.sessionStorage)).toEqual([]);
    expect(realLocalStorage.getItem('retained-home')).toBe('real-home');
    expect(realSessionStorage.getItem('retained-tab')).toBe('real-tab');
    expect(realLocalStorage.getItem('demo-profile')).toBeNull();
    expect(realSessionStorage.getItem('demo-tab')).toBeNull();
    expect(write).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(cookieWrite).not.toHaveBeenCalled();
    expect(indexedDbOpen).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});
