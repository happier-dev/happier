import { describe, expect, it } from 'vitest';

import { buildSessionTerminalNewMenuItems, buildSessionTerminalPaneMenuItems, buildSessionTerminalTabMenuItems } from './sessionTerminalMenus';

describe('terminal script menu', () => {
    it('offers Find only for the actual mounted searchable renderer, including a native xterm fallback', () => {
        const tab = { tabId: 'tab', title: 'Shell', mark: { kind: 'shell' as const }, status: null, members: [] };
        const input = { tab, terminalId: 'leaf', canSplit: true, canRestart: true, canOpenInDetails: false, hasOtherTabs: false };
        const mounted = { copySelection: false, paste: true, clear: true, restart: true };
        expect(buildSessionTerminalTabMenuItems({ ...input, mounted: { ...mounted, find: false } }, () => null).some((item) => item.id === 'find')).toBe(false);
        expect(buildSessionTerminalTabMenuItems({ ...input, mounted: { ...mounted, find: true } }, () => null).some((item) => item.id === 'find')).toBe(true);
    });
    it('offers Copy selection only with a mounted renderer that can copy', () => {
        const tab = { tabId: 'tab', title: 'Shell', mark: { kind: 'shell' as const }, status: null, members: [] };
        const copies = (copySelection: boolean) => buildSessionTerminalTabMenuItems({
            tab, terminalId: 'leaf', canSplit: true, canRestart: true, canOpenInDetails: false, hasOtherTabs: false,
            mounted: { copySelection, paste: true, clear: true, restart: true },
        }, () => null).filter(item => item.id === 'copySelection');
        expect(copies(false)).toEqual([]);
        expect(copies(true)).toHaveLength(1);
    });
    it('offers the full script inventory after the runnable scripts', () => {
        const items = buildSessionTerminalNewMenuItems({
            folder: 'happier', machineName: 'MacBook Pro', agent: null, running: [], machines: [], hasScriptsPage: true,
            scripts: [{ id: 'dev', title: 'dev', command: 'yarn dev', folder: 'happier' }],
        }, () => null, () => null);
        expect(items.findIndex((item) => item.id === 'allScripts')).toBeGreaterThan(items.findIndex((item) => item.id === 'script:dev'));
        expect(items.find((item) => item.id === 'allScripts')?.disabled).not.toBe(true);
    });
    it('names the folder of a script that is not in the own folder or shares its name', () => {
        const items = buildSessionTerminalNewMenuItems({
            folder: 'repo', machineName: null, agent: null, running: [], machines: [],
            scripts: [
                { id: 'root-dev', title: 'dev', command: 'npm run dev', folder: 'repo' },
                { id: 'web-dev', title: 'dev', command: 'npm run dev', folder: 'apps/web' },
                { id: 'web-lint', title: 'lint', command: 'npm run lint', folder: 'apps/web' },
            ],
        }, () => null, () => null);
        const subtitleOf = (id: string) => items.find((item) => item.id === `script:${id}`)?.subtitle;
        expect(subtitleOf('root-dev')).toContain('repo');
        expect(subtitleOf('web-dev')).toContain('apps/web');
        expect(subtitleOf('web-lint')).toContain('apps/web');
        // The own folder's script is running, so it is no longer offered. The other one still says where it runs.
        const [other, own] = [{ id: 'web-dev', title: 'dev', command: 'npm run dev', folder: 'apps/web' }, { id: 'root-lint', title: 'lint', command: 'npm run lint', folder: 'repo' }];
        const left = buildSessionTerminalNewMenuItems({ folder: 'repo', machineName: null, agent: null, running: [], machines: [], scripts: [other, own] }, () => null, () => null);
        expect(left.find((item) => item.id === 'script:web-dev')?.subtitle).toContain('apps/web');
        expect(left.find((item) => item.id === 'script:root-lint')?.subtitle).not.toContain('repo');
    });
    it('points Hide terminals where the pane goes, as the strip\'s own Hide does', () => {
        const glyphOf = (hideToward?: 'bottom' | 'end') => buildSessionTerminalPaneMenuItems({ showList: false, canJump: false, canOpenSettings: false,
            ...(hideToward ? { hideToward } : {}) }, (name) => name as never).find((item) => item.id === 'hide')?.icon;
        expect(glyphOf()).toBe('caret-down');
        expect(glyphOf('bottom')).toBe('caret-down');
        expect(glyphOf('end')).toBe('caret-right');
    });
});
