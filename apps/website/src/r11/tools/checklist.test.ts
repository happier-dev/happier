import { describe, expect, it } from 'vitest';

import { buildAuditPrompt, CHECKLIST, CHECKLIST_ITEMS, parseProgress } from './checklist';

describe('SEO & GEO checklist', () => {
    it('gives every item a unique stable id', () => {
        const ids = CHECKLIST_ITEMS.map((item) => item.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(CHECKLIST.length).toBeGreaterThan(3);
    });

    it('reads stored progress defensively, keeping only known ids', () => {
        const known = CHECKLIST_ITEMS[0].id;
        expect(parseProgress(JSON.stringify({ [known]: true, nope: true, [CHECKLIST_ITEMS[1].id]: 'yes' }))).toEqual({ [known]: true });
        expect(parseProgress('not json')).toEqual({});
        expect(parseProgress(null)).toEqual({});
        expect(parseProgress('[1,2]')).toEqual({});
    });

    it('asks the agent to audit and fix only the unchecked items, grouped', () => {
        const done = Object.fromEntries(CHECKLIST_ITEMS.slice(1).map((item) => [item.id, true] as const));
        const prompt = buildAuditPrompt(done);
        expect(prompt).toContain(CHECKLIST_ITEMS[0].title);
        expect(prompt).not.toContain(`- ${CHECKLIST_ITEMS[1].title}`);
        expect(prompt).toContain(`## ${CHECKLIST[0].title}`);
    });

    it('audits everything when nothing is checked, and verifies when everything is', () => {
        expect(buildAuditPrompt({})).toContain(`- ${CHECKLIST_ITEMS.at(-1)!.title}`);
        const all = Object.fromEntries(CHECKLIST_ITEMS.map((item) => [item.id, true] as const));
        expect(buildAuditPrompt(all)).toContain('Verify');
    });
});
