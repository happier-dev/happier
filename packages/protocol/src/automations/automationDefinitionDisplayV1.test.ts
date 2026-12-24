import { describe, expect, it } from 'vitest';

import { AutomationDefinitionDisplayV1Schema, deriveAutomationDefinitionDisplayV1, shortenAutomationDefinitionName } from './automationDefinitionDisplayV1.js';

describe('a name derived from a longer title', () => {
  it('keeps a title that fits and cuts a longer one after a whole word', () => {
    expect(shortenAutomationDefinitionName('  Check the inbox  ')).toBe('Check the inbox');
    expect(shortenAutomationDefinitionName('a'.repeat(128))).toBe('a'.repeat(128));
    // The word that ends exactly at the limit is whole, so it stays.
    expect(shortenAutomationDefinitionName(`${'a'.repeat(120)} ${'b'.repeat(7)} more`)).toBe(`${'a'.repeat(120)} ${'b'.repeat(7)}`);
    expect(shortenAutomationDefinitionName(`${'a'.repeat(120)} ${'b'.repeat(8)} more`)).toBe('a'.repeat(120));
  });

  it.each([
    ['an emoji', '😀'],
    ['a joined emoji', '👩‍💻'],
    ['an emoji with a skin tone', '👍🏽'],
    ['a flag', '🇫🇷'],
    ['a letter with a combining accent', 'e\u0301'],
  ])('never cuts %s in half when there is no word to cut at', (_name, character) => {
    // One letter first moves the limit into the middle of a character.
    for (const lead of ['', 'x', 'xy', 'xyz']) {
      const name = shortenAutomationDefinitionName(lead + character.repeat(128));
      expect(name.length).toBeLessThanOrEqual(128);
      expect(name.length).toBeGreaterThan(128 - character.length);
      expect(name.slice(lead.length).split(character).join('')).toBe('');
    }
  });

  it('makes a display every Automation accepts from a Workflow of any length', () => {
    const display = deriveAutomationDefinitionDisplayV1({ title: 'Read the notes '.repeat(40), description: 'Why it exists '.repeat(400) });
    expect(AutomationDefinitionDisplayV1Schema.parse(display)).toEqual(display);
    expect(deriveAutomationDefinitionDisplayV1({ title: 'Review' })).toEqual({ name: 'Review', description: null });
  });
});
