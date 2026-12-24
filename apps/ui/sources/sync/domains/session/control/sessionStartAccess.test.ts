import { describe, expect, it } from 'vitest';

import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import { canStartSession } from './sessionStartAccess';

describe('canStartSession', () => {
    it('lets a person start their own Session, also one that runs on somebody else’s computer', () => {
        expect(canStartSession({ access: createSessionAccessFixture('owner') })).toBe(true);
    });

    it.each(['edit', 'admin'] as const)('leaves a Session shared with this person (%s) for its owner to start', level => {
        expect(canStartSession({ access: createSessionAccessFixture(level) })).toBe(false);
    });

    it('lets a person who may send start a cloud Session on the Home, and nobody who may only read it', () => {
        const runtimePlacement = { kind: 'home' as const };
        expect(canStartSession({ access: createSessionAccessFixture('edit'), runtimePlacement })).toBe(true);
        expect(canStartSession({ access: createSessionAccessFixture('view'), runtimePlacement })).toBe(false);
    });
});
