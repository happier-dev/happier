import { describe, expect, it } from 'vitest';

import { describeProviderAccountSlashCommand } from './providerAccountSlashCommands';

describe('describeProviderAccountSlashCommand', () => {
  it.each([
    { text: '/logout', blocked: true },
    { text: 'why did my /logout fail?', blocked: true },
    { text: 'please\n/login again', blocked: true },
    { text: 'open src/logout/handler.ts', blocked: false },
    { text: 'the /logout-page route', blocked: false },
    { text: 'check http://host/login', blocked: false },
  ])('Antigravity, which runs a command anywhere in a prompt: $text', ({ text, blocked }) => {
    expect(describeProviderAccountSlashCommand('agy', text, 'Antigravity') !== null).toBe(blocked);
  });
});
