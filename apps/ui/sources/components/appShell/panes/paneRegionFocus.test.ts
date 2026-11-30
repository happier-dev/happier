import { describe, expect, it } from 'vitest';
import { createPaneRegionFocusModel } from './paneRegionFocus';

describe('pane region keyboard focus', () => {
  it('targets a named visible region without falling through to another pane', () => {
    const model = createPaneRegionFocusModel();
    let focused = '';
    model.register('rail', () => ({ visible: true, containsFocus: false, focus: () => { focused = 'rail'; return true; } }));
    model.register('right', () => ({ visible: false, containsFocus: false, focus: () => { focused = 'right'; return true; } }));
    expect(model.focusRegion('rail')).toBe(true);
    expect(focused).toBe('rail');
    expect(model.focusRegion('right')).toBe(false);
    expect(model.focusRegion('navigation')).toBe(false);
    expect(focused).toBe('rail');
  });
  it('cycles visible regions in stable semantic order and wraps while skipping folded and hidden panes', () => {
    const model = createPaneRegionFocusModel();
    const visits: string[] = [];
    let focused = 'main';
    const register = (region: 'rail' | 'navigation' | 'right' | 'details' | 'main' | 'bottom', visible = true) => model.register(region, () => ({
      visible, containsFocus: focused === region, focus: () => { focused = region; visits.push(region); return true; },
    }));
    const cleanups = [register('main'), register('bottom'), register('rail'), register('navigation', false), register('details'), register('right', false)];
    expect(model.focus('next')).toBe(true);
    expect(model.focus('next')).toBe(true);
    expect(model.focus('previous')).toBe(true);
    expect(visits).toEqual(['bottom', 'rail', 'bottom']);
    cleanups.forEach(cleanup => cleanup());
    expect(model.focus('next')).toBe(false);
  });
  it('keeps the current focused destination authoritative when its previous registration retires', () => {
    const model = createPaneRegionFocusModel();
    const oldCleanup = model.register('main', () => ({ visible: true, containsFocus: false, focus: () => false }));
    model.register('main', () => ({ visible: true, containsFocus: false, focus: () => true }));
    oldCleanup();
    expect(model.focus('next')).toBe(true);
  });
});


it('uses the shared page boundary when no specialized pane is registered and restores it after a pane leaves', () => {
    const model = createPaneRegionFocusModel();
    let target = '';
    const stopPage = model.register('main', () => ({ visible: true, containsFocus: false, focus: () => { target = 'page'; return true; } }), true);
    expect(model.focusRegion('main')).toBe(true);
    expect(target).toBe('page');
    const stopPane = model.register('main', () => ({ visible: true, containsFocus: false, focus: () => { target = 'pane'; return true; } }));
    model.focusRegion('main'); expect(target).toBe('pane');
    stopPane();
    expect(model.focusRegion('main')).toBe(true); expect(target).toBe('page');
    stopPage(); expect(model.focusRegion('main')).toBe(false);
});
