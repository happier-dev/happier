import { describe, expect, it } from 'vitest';
import { arrangeFoldedOfferedChoices, arrangeOfferedChoices, resolveOfferedChoiceLayout, type OfferedChoice } from './offeredChoiceLayout.js';

const choice = (id: string, refusal = false): OfferedChoice => ({ id, label: id, refusal, available: true });

describe('offered choice presentation layout', () => {
  it('shares a row at every width while it fits and the primary leads', () => {
    const wide = { primaryLeadsApprovals: true, rowNaturalWidthPx: 480, containerWidthPx: 900 };
    expect(resolveOfferedChoiceLayout(wide)).toBe('row');
    expect(resolveOfferedChoiceLayout({ ...wide, rowNaturalWidthPx: 960 })).toBe('list');
    expect(resolveOfferedChoiceLayout({ ...wide, rowNaturalWidthPx: 260, containerWidthPx: 304 })).toBe('row');
    expect(resolveOfferedChoiceLayout({ ...wide, primaryLeadsApprovals: false })).toBe('list');
    expect(resolveOfferedChoiceLayout({ ...wide, rowNaturalWidthPx: null, containerWidthPx: null })).toBe('row');
  });

  it('reads inward from the row end in caller order and separates trailing refusals', () => {
    const arranged = arrangeOfferedChoices([choice('once'), choice('session'), choice('always'), choice('reject', true)]);
    expect(arranged.rowStart.map(c => c.id)).toEqual(['reject']);
    expect(arranged.rowEnd.map(c => c.id)).toEqual(['always', 'session', 'once']);
    expect(arranged.refusalsTrail).toBe(true);
    expect(arrangeOfferedChoices([choice('reject', true), choice('once')]).refusalsTrail).toBe(false);
  });

  // QA-DESIGN-R3 R5: an agent that offers its broadest choice first ("Always allow", then "Allow once") gets the
  // same row as one that offers the narrowest first, instead of a second, listed composition in the same Inbox.
  it('keeps the primary at the row end when the agent offers it last, in the agent order', () => {
    const choices = [choice('always'), choice('once'), choice('reject', true)];
    const arranged = arrangeOfferedChoices(choices, 'once');
    expect(arranged.rowEnd.map(c => c.id)).toEqual(['always', 'once']);
    expect(arranged.rowStart.map(c => c.id)).toEqual(['reject']);
    expect(arrangeOfferedChoices([choice('once'), choice('always')], 'once').rowEnd.map(c => c.id)).toEqual(['always', 'once']);
    // A primary between other approvals has no end edge that keeps the agent order: it lists.
    const between = arrangeOfferedChoices([choice('always'), choice('once'), choice('session')], 'once');
    expect(between.rowEnd[between.rowEnd.length - 1]?.id).not.toBe('once');
  });

  it('folds standing grants behind one trigger: start alone, then refusals, the trigger and the primary on the end edge', () => {
    const placed = (id: string, placement: OfferedChoice['placement'], refusal = false): OfferedChoice => ({ ...choice(id, refusal), placement });
    const arranged = arrangeFoldedOfferedChoices([
      choice('once'), placed('session', 'standing'), placed('always', 'standing'), choice('reject', true), placed('stop', 'start', true),
    ], 'once');
    expect(arranged.start.map(c => c.id)).toEqual(['stop']);
    expect(arranged.refusals.map(c => c.id)).toEqual(['reject']);
    // The folded grants keep the agent's own order in the menu.
    expect(arranged.standing.map(c => c.id)).toEqual(['session', 'always']);
    expect(arranged.approvals.map(c => c.id)).toEqual(['once']);
    // The primary always closes the row on its edge.
    expect(arrangeFoldedOfferedChoices([choice('yes'), choice('preview')], 'yes').approvals.map(c => c.id)).toEqual(['preview', 'yes']);
  });
});
