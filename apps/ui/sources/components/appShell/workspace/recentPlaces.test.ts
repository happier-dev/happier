import { describe, expect, it, vi } from 'vitest';
import { createRecentPlacesSwitcher, type RecentPlace } from './recentPlaces';

const places: RecentPlace[] = ['current', 'previous', 'other-window'].map(id => ({ id, title: id, subtitle: '',
    mark: { kind: 'agent', agentId: null },
    request: { actionId: 'workspace.tabs.activate', input: { tabId: id } } }));
function setup() {
    let available = places;
    const activate = vi.fn();
    const restoreFocus = vi.fn();
    const read = vi.fn(() => available);
    const switcher = createRecentPlacesSwitcher({ read, activate, restoreFocus });
    switcher.keyDown({ key: 'Tab', ctrlKey: true });
    return { ...switcher, activate, restoreFocus, read,
        replace: (next: RecentPlace[]) => { available = next; } };
}
describe('recent places held gesture', () => {
    it('captures order once, cycles/reverses without navigation, commits the captured cross-window target once', () => {
        const s = setup();
        s.cycle(1);
        expect(s.store.getState()?.places[s.store.getState()!.index].id).toBe('previous');
        s.replace([...places].reverse());
        s.cycle(1);
        expect(s.store.getState()?.places[s.store.getState()!.index].id).toBe('other-window');
        s.cycle(-1);
        expect(s.store.getState()?.places[s.store.getState()!.index].id).toBe('previous');
        expect(s.read).toHaveBeenCalledTimes(1);
        expect(s.activate).not.toHaveBeenCalled();
        s.keyUp({ key: 'Shift' });
        expect(s.activate).not.toHaveBeenCalled();
        s.keyUp({ key: 'Control' });
        s.commit();
        expect(s.activate).toHaveBeenCalledExactlyOnceWith(places[1]);
        expect(s.store.getState()).toBeNull();
    });
    it('Escape and window blur cancel and restore focus without navigation', () => {
        const s = setup();
        s.cycle(-1);
        expect(s.store.getState()?.index).toBe(2);
        expect(s.keyDown({ key: 'Escape' })).toBe(true);
        s.cycle(1);
        s.cancel(); // provider blur lifecycle
        s.keyUp({ key: 'Alt' });
        expect(s.activate).not.toHaveBeenCalled();
        expect(s.restoreFocus).toHaveBeenCalledTimes(2);
    });
    it('Enter settles once, even if the target disappeared (the Action owns unavailable feedback)', () => {
        const s = setup();
        s.cycle(1);
        s.replace([]);
        s.keyDown({ key: 'Enter' });
        s.keyUp({ key: 'Alt' });
        expect(s.activate).toHaveBeenCalledExactlyOnceWith(places[1]);
    });
    it('does not commit a palette invocation or an unrelated modifier release', () => {
        const s = setup();
        s.open(); // pointer invocation in the palette has no held modifier
        s.keyUp({ key: 'Control' });
        expect(s.activate).not.toHaveBeenCalled();
        s.cancel();
        s.keyDown({ key: 'PageDown', altKey: true });
        s.cycle(1);
        s.keyUp({ key: 'Control' });
        expect(s.activate).not.toHaveBeenCalled();
        s.keyUp({ key: 'Alt' });
        expect(s.activate).toHaveBeenCalledOnce();
    });
    it('holding publishes only to the overlay store and never reprojects the page inventory', () => {
        const s = setup();
        s.cycle(1);
        for (let i = 0; i < 100; i++) s.cycle(1);
        expect(s.read).toHaveBeenCalledTimes(1);
        expect(s.activate).not.toHaveBeenCalled();
        expect(s.store.getState()?.index).toBe(2);
    });
});
