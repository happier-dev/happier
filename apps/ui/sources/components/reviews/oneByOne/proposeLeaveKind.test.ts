import { describe, expect, it } from 'vitest';

import { proposeLeaveKind } from './proposeLeaveKind';

describe('proposeLeaveKind', () => {
    it('turns the title into an instruction and leaves out the impact', () => {
        const finding = {
            title: 'Mixed spelling in internal notes',
            category: 'style',
            whyItMatters: 'The notes look inconsistent. Customers never see them.',
        };
        expect(proposeLeaveKind(finding)).toBe('Leave findings like “Mixed spelling in internal notes”.');
    });

    it('still builds an instruction when the explanation contains code', () => {
        const finding = {
            title: 'Alternance des majuscules dans les notes internes',
            category: 'style',
            whyItMatters: '\x60\x60\x60ts\nconst flag = true;\n\x60\x60\x60',
        };
        expect(proposeLeaveKind(finding)).toBe('Leave findings like “Alternance des majuscules dans les notes internes”.');
    });

    it('uses the plain title when the explanation identifies a person, file, or code', () => {
        const finding = {
            title: '**Mixed spelling** in `docs/internal.md`',
            category: 'style',
            whyItMatters: 'Sana reads docs/internal.md and uses `readNotes()`.',
        };
        expect(proposeLeaveKind(finding, 'Sana')).toBe('Leave findings like “Mixed spelling”.');
    });

    it('offers no draft when the title has no usable text either', () => {
        expect(proposeLeaveKind({ title: '`src/index.ts`' })).toBeNull();
    });
});
