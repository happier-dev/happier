import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { buildKeyboardShortcutLabels, createKeyboardShortcutDispatcher, normalizeKeyboardEvent } from './runtime';
import { buildKeyboardShortcutSettingsModel } from '@/components/settings/keyboard/keyboardShortcutsSettingsModel';
import type { KeyboardCommandId } from './types';
afterEach(() => vi.unstubAllGlobals());
const settings = { keyboardSingleKeyShortcutsEnabled: true, keyboardShortcutDisabledCommandIdsV1: [], keyboardShortcutOverridesV1: {} };
describe('browser-delivered defaults', () => {
  it.each(['macos', 'windows', 'linux'] as const)('opens Side Chat from the browser shortcut on %s without claiming Terminal Jump', platform => {
    const sideChat = vi.fn();
    const terminal = vi.fn();
    const dispatch = createKeyboardShortcutDispatcher({ platform, surface: 'web', webHost: 'browser', singleKeyShortcutsEnabled: false,
      disabledCommandIds: [], overrides: {}, handlers: { 'sideChat.switcher.open': sideChat, 'terminal.jump': terminal },
      getContext: () => ({ isEditableTarget: true, isComposing: false }) });
    expect(dispatch({ key: 'Y', code: 'KeyY', shiftKey: true, metaKey: platform === 'macos', ctrlKey: platform !== 'macos', altKey: false, repeat: false, isComposing: false })).toBe(true);
    expect(sideChat).toHaveBeenCalledOnce();
    expect(terminal).not.toHaveBeenCalled();
  });

  it.each(['windows', 'linux'] as const)('preserves AltGr text entry on %s while accepting the actual Ctrl+Alt shortcut', platform => {
    const dom = new JSDOM();
    const select = vi.fn();
    const dispatch = createKeyboardShortcutDispatcher({ platform, surface: 'web', webHost: 'browser', singleKeyShortcutsEnabled: true,
      disabledCommandIds: [], overrides: {}, handlers: { 'workspace.tab.select5': select }, getContext: () => ({ isEditableTarget: true, isComposing: false }) });
    try {
      const typing = new dom.window.KeyboardEvent('keydown', { key: '€', code: 'Digit5', ctrlKey: true, altKey: true, modifierAltGraph: true });
      expect(typing.getModifierState('AltGraph')).toBe(true);
      expect(dispatch(normalizeKeyboardEvent(typing))).toBe(false);
      expect(select).not.toHaveBeenCalled();
      const shortcut = new dom.window.KeyboardEvent('keydown', { key: '5', code: 'Digit5', ctrlKey: true, altKey: true });
      expect(dispatch(normalizeKeyboardEvent(shortcut))).toBe(true);
      expect(select).toHaveBeenCalledOnce();
    } finally { dom.window.close(); }
  });
  it.each(['macos', 'windows', 'linux'] as const)('dispatches and projects host-specific keys on %s', platform => {
    for (const webHost of ['browser', 'desktop'] as const) {
      const model = buildKeyboardShortcutSettingsModel({ settings, platform, surface: 'web', webHost });
      const ids: KeyboardCommandId[] = ['workspace.tab.new', 'workspace.tab.close', 'workspace.tab.reopen', 'workspace.tab.closeAll',
        ...Array.from({ length: 9 }, (_, i) => `workspace.tab.select${i + 1}` as KeyboardCommandId), 'annotation.duplicate'];
      for (const id of ids) {
        const row = model.commandRows.find(row => row.commandId === id)!;
        const base = id === 'workspace.tab.new' ? 'T' : id === 'workspace.tab.close' ? 'W' : id === 'workspace.tab.reopen' ? 'Shift+T' : id === 'workspace.tab.closeAll' ? 'Shift+W' : id === 'annotation.duplicate' ? 'd' : id.slice(-1);
        const binding = `Mod+${webHost === 'browser' ? 'Alt+' : ''}${webHost === 'browser' ? base.replace('T', 'Y') : base}`;
        expect(row.bindingValue, id).toBe(binding);
        expect(row.bindings.filter(b => b.available).map(b => b.label)).toEqual([row.defaultLabel]);
        expect(buildKeyboardShortcutLabels(platform, 'web', { webHost, singleKeyShortcutsEnabled: true })[id], id).toBe(row.defaultLabel);
        const run = vi.fn();
        const dispatch = createKeyboardShortcutDispatcher({ platform, surface: 'web', webHost, singleKeyShortcutsEnabled: true,
          disabledCommandIds: [], overrides: {}, handlers: { [id]: run }, getContext: () => ({ isEditableTarget: false, isComposing: false }) });
        const key = (webHost === 'browser' ? base.replace('T', 'Y') : base).slice(-1);
        const event = { key, code: /[1-9]/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`, ctrlKey: platform !== 'macos', metaKey: platform === 'macos', altKey: webHost === 'browser', shiftKey: base.includes('Shift'), repeat: false, isComposing: false };
        expect(dispatch(event), id).toBe(true);
        expect(run).toHaveBeenCalledOnce();
        if (webHost === 'browser') expect(dispatch({ ...event, altKey: false }), id).toBe(false);
      }
      expect(model.conflicts.filter(c => c.commandIds.some(id => ids.includes(id)))).toEqual([]);
    }
  });
  it.each(['macos', 'windows', 'linux'] as const)('uses non-arrow browser pane keys without registry or browser conflicts on %s', platform => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla Chrome/130 Safari/537' });
    const model = buildKeyboardShortcutSettingsModel({ settings, platform, surface: 'web', webHost: 'browser' });
    const protectedIds: KeyboardCommandId[] = ['workspace.focusLeft', 'workspace.focusRight', 'workspace.focusUp', 'workspace.focusDown', 'panes.region.next', 'panes.region.previous', 'code.goToDefinition', 'code.showProblems', 'search.symbols'];
    expect(model.conflicts.filter(c => c.commandIds.some(id => protectedIds.includes(id)))).toEqual([]);
    const paneBindings = { 'workspace.focusLeft': 'Mod+Alt+Shift+H', 'workspace.focusDown': 'Mod+Alt+Shift+J', 'workspace.focusUp': 'Mod+Alt+Shift+K', 'workspace.focusRight': 'Mod+Alt+Shift+L' };
    for (const [id, binding] of Object.entries(paneBindings)) expect(model.commandRows.find(row => row.commandId === id)?.bindingValue).toBe(binding);
    expect(model.commandRows.find(row => row.commandId === 'code.goToDefinition')?.bindingValue).toBe('Mod+Alt+Shift+D');
    expect(model.commandRows.find(row => row.commandId === 'panes.region.next')?.bindingValue).toBe('Mod+Alt+Shift+F');
    expect(model.commandRows.find(row => row.commandId === 'panes.region.previous')?.bindingValue).toBe('Mod+Alt+Shift+Z');
    for (const id of protectedIds) {
      const row = model.commandRows.find(row => row.commandId === id)!;
      expect(row.bindingValue).not.toMatch(/^(Ctrl\+Alt\+Arrow|Alt\+(Shift\+)?F6|F12$|Mod\+Shift\+[MO]$)/);
    }
  });
  it.each([
    ['Mozilla Chrome/130 Safari/537', 'windows', 'Mod+Shift+T', true],
    ['Mozilla Chrome/130 Safari/537', 'windows', 'Mod+Shift+W', true],
    ['Mozilla Chrome/130 Safari/537', 'windows', 'Mod+3', true],
    ['Mozilla Firefox/130', 'linux', 'Alt+3', true],
    ['Mozilla Firefox/130', 'linux', 'Mod+3', false],
    ['Mozilla Version/18 Safari/605', 'macos', 'Mod+Alt+I', true],
    ['Mozilla Version/18 Safari/605', 'macos', 'Mod+Alt+J', false],
    ['Mozilla Chrome/130 Safari/537', 'macos', 'Mod+Alt+J', true],
    ['Mozilla Chrome/130 Safari/537', 'windows', 'Mod+Alt+I', false],
    ['Mozilla Firefox/130', 'windows', 'Mod+Shift+I', true],
    ['Mozilla Firefox/130', 'windows', 'Mod+Shift+M', true],
    ['Mozilla Firefox/130', 'macos', 'Mod+Shift+M', false],
    ['Mozilla Firefox/130', 'macos', 'Mod+Alt+M', true],
    ['Mozilla Chrome/130 Safari/537', 'macos', 'Mod+Alt+M', false],
    ['Mozilla Firefox/130', 'windows', 'Mod+Shift+K', true],
    ['Mozilla Firefox/130', 'macos', 'Mod+Alt+E', true],
    ['Mozilla Chrome/130 Safari/537', 'windows', 'Mod+D', true],
    ['Mozilla Chrome/130 Safari/537', 'windows', 'Mod+Shift+O', true],
  ] as const)('scopes browser advice for %s/%s/%s', (userAgent, platform, binding, conflict) => {
    vi.stubGlobal('navigator', { userAgent });
    const model = buildKeyboardShortcutSettingsModel({ platform, surface: 'web', webHost: 'browser', settings: { ...settings, keyboardShortcutOverridesV1: { 'settings.open': [{ binding }] } } });
    expect(model.conflicts.some(c => c.kind === 'browser-reserved' && c.commandIds.includes('settings.open'))).toBe(conflict);
  });
});

describe('Side Chat keys (lab side-chats-anywhere)', () => {
  const press = (key: string, code: string, modifiers: Partial<{ metaKey: boolean; altKey: boolean }>) => ({
    key, code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, isComposing: false, ...modifiers,
  });
  it('opens the highlighted Sessions row in Side Chat on Option+Return, and leaves Option+Return in a code editor to its quick fix', () => {
    const sideChat = vi.fn();
    const quickFix = vi.fn();
    let editable = false;
    const dispatch = createKeyboardShortcutDispatcher({ platform: 'macos', surface: 'web', webHost: 'browser', singleKeyShortcutsEnabled: true,
      disabledCommandIds: [], overrides: {}, handlers: { 'sessions.triage.openInSideChat': sideChat, 'code.quickFix': quickFix },
      getContext: () => ({ isEditableTarget: editable, isComposing: false }) });
    expect(dispatch(press('Enter', 'Enter', { altKey: true }))).toBe(true);
    expect(sideChat).toHaveBeenCalledOnce();
    editable = true;
    dispatch(press('Enter', 'Enter', { altKey: true }));
    expect(sideChat).toHaveBeenCalledOnce();
    expect(quickFix).toHaveBeenCalledOnce();
  });
  it.each([['desktop', true], ['browser', false]] as const)('docks or floats the front window on Option+Command+J in the %s host', (webHost, handled) => {
    const toggle = vi.fn();
    const dispatch = createKeyboardShortcutDispatcher({ platform: 'macos', surface: 'web', webHost, singleKeyShortcutsEnabled: true,
      disabledCommandIds: [], overrides: {}, handlers: { 'sideChat.window.togglePlacement': toggle },
      getContext: () => ({ isEditableTarget: true, isComposing: false }) });
    dispatch(press('j', 'KeyJ', { metaKey: true, altKey: true }));
    expect(toggle).toHaveBeenCalledTimes(handled ? 1 : 0);
    const model = buildKeyboardShortcutSettingsModel({ platform: 'macos', surface: 'web', webHost, settings });
    const ids: readonly KeyboardCommandId[] = ['sideChat.window.togglePlacement', 'sessions.triage.openInSideChat'];
    expect(model.conflicts.filter(conflict => conflict.commandIds.some(id => ids.includes(id)))).toEqual([]);
  });
});
