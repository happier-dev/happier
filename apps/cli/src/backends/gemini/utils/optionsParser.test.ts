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

  it('ignores incomplete options inside unclosed fences but detects them in prose', () => {
    expect(hasIncompleteOptions('```xml\n<options>')).toBe(false);
    expect(hasIncompleteOptions('```xml\n</options>\n```\n<options>')).toBe(true);
  });
});
