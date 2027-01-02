import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveRightSidebarMobileProjection } from '@/components/appShell/rightSidebar/rightSidebarMobileProjection';
import { resolveRightSidebarTabs } from '@/components/appShell/rightSidebar/rightSidebarTabRegistry';
import { clearPersistenceStorage, getPersistenceStorage } from './persistenceStorage';
import { sessionLastMobileSurfaceState, projectLastMobileSurfaceState } from './navigationUiState';

beforeEach(() => clearPersistenceStorage());

describe('persisted navigation surface admission', () => {
    it('opens and remembers a Session surface for this page when device storage is full', () => {
        const quota = vi.spyOn(getPersistenceStorage(), 'set').mockImplementation(() => {
            throw new DOMException('Device storage is full', 'QuotaExceededError');
        });
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const selected = vi.fn(() => sessionLastMobileSurfaceState.read('session'));
        const stop = sessionLastMobileSurfaceState.subscribeKey('session', selected);
        try {
            sessionLastMobileSurfaceState.set('session', 'terminal');
            sessionLastMobileSurfaceState.set('session', 'terminal');
            expect(sessionLastMobileSurfaceState.read('session')).toBe('terminal');
            expect(selected).toHaveReturnedWith('terminal');
            expect(quota).toHaveBeenCalledTimes(1);
            expect(warning).toHaveBeenCalledTimes(1);
        } finally {
            stop();
            quota.mockRestore();
            warning.mockRestore();
        }
    });
    it('restores all declared Session surfaces while ignoring an unknown retained value', () => {
        const surfaces = ['chat', 'tabs', 'companion', ...resolveRightSidebarMobileProjection({
            scope: 'session', tabs: resolveRightSidebarTabs({ scope: 'session', presentation: 'mobile', terminalTabAvailable: true }),
        }).map(entry => entry.surface)];
        for (const surface of surfaces) {
            getPersistenceStorage().set(`ui-state:session-mobile-surfaces-v1:${surface}`, JSON.stringify(surface));
            expect(sessionLastMobileSurfaceState.read(surface)).toBe(surface);
        }
        getPersistenceStorage().set('ui-state:session-mobile-surfaces-v1:unknown', JSON.stringify('browser-preview'));
        expect(sessionLastMobileSurfaceState.read('unknown')).toBeUndefined();
    });

    it('retains canonical Project pages and every supported companion selection', () => {
        for (const surface of ['overview', 'code', 'changes', 'scripts', 'services', 'context', 'plugin:acme.tools:builds',
            'browse', 'git', 'tabs', 'terminal', 'browser']) {
            getPersistenceStorage().set(`ui-state:project-mobile-surfaces-v1:${surface}`, JSON.stringify(surface));
            expect(projectLastMobileSurfaceState.read(surface)).toBe(surface);
        }
    });
});
