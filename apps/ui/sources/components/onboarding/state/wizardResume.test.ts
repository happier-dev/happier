import { afterEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { resolveWizardAuthReturnToRoute } from './wizardResume';

describe('wizardResume', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        standardCleanup();
    });

    it('returns sign-in to the explicitly selected Home', () => {
        vi.stubGlobal('document', {});
        vi.stubGlobal('window', { location: { href: 'https://app.example.test/?server=https%3A%2F%2Fselected.example.test' } });
        expect(resolveWizardAuthReturnToRoute()).toBe('/?server=https%3A%2F%2Fselected.example.test');
    });

});
