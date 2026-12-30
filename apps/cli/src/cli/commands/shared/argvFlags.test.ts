import { describe, expect, it } from 'vitest';

import {
  argvBeforeOptionTerminator,
  assertCommandArguments,
  hasFlag,
  hasFlagValue,
  readCommandPositionals,
  readFlagValue,
  readFlagValueUnlessFlagToken,
  readIntFlagValue,
  readRawFlagValue,
  readRepeatedFlagValues,
} from './argvFlags';

describe('long option parsing', () => {
  it('accepts whitespace-only literal file names in an explicitly byte-preserving valued flag', () => {
    expect(() => assertCommandArguments(['command', '--source-path= '], { usage: 'command', startIndex: 1,
      valueFlags: ['--source-path'], literalValueFlags: ['--source-path'] })).not.toThrow();
    expect(readRawFlagValue(['command', '--source-path= '], '--source-path')).toBe(' ');
    expect(() => assertCommandArguments(['command', '--source-path='], { usage: 'command', startIndex: 1,
      valueFlags: ['--source-path'], literalValueFlags: ['--source-path'] })).toThrow();
  });
  it('exposes only pre-terminator bytes to global option consumers', () => {
    expect(argvBeforeOptionTerminator(['session', 'send', '--json', '--', '--help', '--tmux']))
      .toEqual(['session', 'send', '--json']);
  });

  it.each([
    ['a separate value', ['command', '--ui', 'reactNative']],
    ['an equals-form value', ['command', '--ui=reactNative']],
  ])('reads %s through the same valued-option owner', (_label, argv) => {
    expect(readFlagValue(argv, '--ui')).toBe('reactNative');
  });

  it('supports equals-form values for another safe long option', () => {
    expect(readFlagValue(
      ['command', '--sdk-registry=https://registry.example.test'],
      '--sdk-registry',
    )).toBe('https://registry.example.test');
  });

  it('keeps boolean flags exact and reports missing valued options as absent', () => {
    expect(hasFlag(['command', '--json'], '--json')).toBe(true);
    expect(hasFlag(['command', '--json=false'], '--json')).toBe(false);
    expect(readFlagValue(['command', '--ui'], '--ui')).toBeNull();
    expect(readFlagValue(['command', '--ui='], '--ui')).toBeNull();
    expect(readFlagValueUnlessFlagToken(['command', '--ui', '--json'], '--ui')).toBeNull();
  });

  it('does not recognize boolean, valued or repeated flags beyond the first separator', () => {
    const argv = ['command', '--skill', 'selected', '--', '--help', '--model=x', '--skill', 'literal'];

    expect.soft(hasFlag(argv, '--help')).toBe(false);
    expect.soft(hasFlagValue(argv, '--model')).toBe(false);
    expect.soft(readRawFlagValue(argv, '--model')).toBeNull();
    expect.soft(readRepeatedFlagValues(argv, '--skill')).toEqual(['selected']);
    expect(readRawFlagValue(['command', '--model', '--', 'literal'], '--model')).toBeNull();
  });

  it('names an unknown inline option without exposing its value', () => {
    const secret = '--synthetic=unsupported-password';
    const argv = ['command', `--password=${secret}`];
    expect(() => assertCommandArguments(argv, { usage: 'command', startIndex: 1 }))
      .toThrow(expect.objectContaining({ code: 'invalid_arguments', message: expect.not.stringContaining(secret) }));
  });

  it('can preserve caller-owned flag bytes for Protocol validation', () => {
    expect(readRawFlagValue(['command', '--request-id', ' correlation '], '--request-id'))
      .toBe(' correlation ');
    expect(readRawFlagValue(['command', '--request-id=correlation'], '--request-id'))
      .toBe('correlation');
  });
});

describe('readCommandPositionals', () => {
  it('excludes flags and their declared values from positional arguments', () => {
    expect(readCommandPositionals(
      ['wait', '--timeout', '15', '--json', 'session-id'],
      { startIndex: 1, valueFlags: ['--timeout'] },
    )).toEqual(['session-id']);
  });

  it('allows flag-looking positional values after the option terminator', () => {
    expect(readCommandPositionals(['send', 'session-id', '--', '--help'], { startIndex: 1 }))
      .toEqual(['session-id', '--help']);
  });

  it('leaves the separator and its full tail intact even after a value-taking flag', () => {
    expect(readCommandPositionals(['send', '--model', '--', '--help', '--'], {
      startIndex: 1, valueFlags: ['--model'],
    })).toEqual(['--help', '--']);
  });

  it('counts later separators as literal positional arguments', () => {
    expect(() => assertCommandArguments(['send', '--', '--', 'prompt'], {
      usage: 'send [prompt]', startIndex: 1, maxPositionals: 1,
    })).toThrow(expect.objectContaining({ code: 'invalid_arguments' }));
  });
});

describe('readIntFlagValue', () => {
  it('returns null when the flag is absent and accepts zero when the caller allows it', () => {
    expect(readIntFlagValue(['command'], '--limit', { min: 1 })).toBeNull();
    expect(readIntFlagValue(['command', '--cursor', '0'], '--cursor', { min: 0 })).toBe(0);
  });

  it('rejects integers outside the JavaScript safe-integer range', () => {
    expect(() => readIntFlagValue(['command', '--limit', '9007199254740992'], '--limit'))
      .toThrow(expect.objectContaining({ code: 'invalid_arguments' }));
  });

  it.each([
    ['a missing value', ['command', '--limit']],
    ['a partial integer', ['command', '--limit', '10oops']],
    ['a value below the caller bound', ['command', '--limit', '0']],
    ['a value above the caller bound', ['command', '--limit', '201']],
  ])('rejects %s', (_label, argv) => {
    expect(() => readIntFlagValue(argv, '--limit', { min: 1, max: 200 }))
      .toThrow(expect.objectContaining({ code: 'invalid_arguments' }));
  });
});
