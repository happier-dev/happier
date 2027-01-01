import { describe, expect, it } from 'vitest';

import { hasIncompleteOptions, parseOptionsFromText } from './optionsParser';

describe('Gemini options', () => {
  it('respects fence width, marker and indentation when locating choices', () => {
    const example = [
      'Example:',
      '  ~~~~xml',
      '~~~',
      '```',
      '<options><option>Literal</option></options>',
      '  ~~~~~',
    ].join('\r\n');
    expect(parseOptionsFromText(example + '\r\n<options><option>Choose</option></options>')).toEqual({
      text: example,
      options: ['Choose'],
    });
  });

  it('does not pair option tags across a code block', () => {
    const text = '<options>\n```xml\n<option>Literal</option>\n```\n</options>';
    expect(parseOptionsFromText(text)).toEqual({ text, options: [] });
  });

  it('preserves an inline code example even when its XML matches a real choice', () => {
    const block = '<options><option>Continue</option></options>';
    const example = `Use \`${block}\` to offer a choice.`;
    expect(parseOptionsFromText(`${example}\n\n${block}`)).toEqual({
      text: example,
      options: ['Continue'],
    });
  });

  it('preserves an indented code example before real choices', () => {
    const example = 'Example:\n\n    <options><option>Literal</option></options>';
    expect(parseOptionsFromText(`${example}\n\n<options><option>Continue</option></options>`)).toEqual({
      text: example,
      options: ['Continue'],
    });
  });

  it('extracts choices with inline code in their labels', () => {
    const text = 'What next?\n\n<options>\n<option>Run `npm test`</option>\n<option>Stop</option>\n</options>';
    expect(parseOptionsFromText(text)).toEqual({
      text: 'What next?',
      options: ['Run `npm test`', 'Stop'],
    });
    expect(hasIncompleteOptions(text)).toBe(false);
  });

  it.each(['Continue', 'Run `</options>`'])('extracts indented choice lines after a blank line for %s', (label) => {
    const text = `What next?\n\n<options>\n\n    <option>${label}</option>\n    <option>Stop</option>\n\n</options>`;
    expect(parseOptionsFromText(text)).toEqual({
      text: 'What next?',
      options: [label, 'Stop'],
    });
    expect(hasIncompleteOptions(text)).toBe(false);
  });

  it('keeps literal XML as part of a choice label when it is inline code', () => {
    const label = 'Write `</option></options>`';
    const text = `<options><option>${label}</option></options>`;
    expect(parseOptionsFromText(text)).toEqual({ text: '', options: [label] });
  });

  it('ignores incomplete options inside unclosed fences but detects them in prose', () => {
    expect(hasIncompleteOptions('```xml\n<options>')).toBe(false);
    expect(hasIncompleteOptions('```xml\n</options>\n```\n<options>')).toBe(true);
  });
});
