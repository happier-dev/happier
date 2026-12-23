import { inspect } from 'node:util';

import { expect, it, vi } from 'vitest';

import { fillSecretField } from './fillSecretField';

const madeUp = 'postgresql://made-up-reader:made-up-7731@db.example.test/app';

it('fills the field with the given value', async () => {
    const fill = vi.fn(async () => {});
    await fillSecretField({ fill }, madeUp, 'the connection string');
    expect(fill).toHaveBeenCalledExactlyOnceWith(madeUp);
});

it('names the field and never the value when filling times out', async () => {
    // Playwright's shape for a field that resolves but never becomes editable.
    const log = [`  - fill("${madeUp}")`];
    const timeout = Object.assign(new Error(`locator.fill: Timeout 65000ms exceeded.\nCall log:\n${log[0]}`), { name: 'TimeoutError', log });
    const failure = await fillSecretField({ fill: async () => { throw timeout; } }, madeUp, 'the connection string').catch((error: unknown) => error);
    expect(failure).toMatchObject({ message: 'Could not fill the connection string (TimeoutError)' });
    expect(inspect(failure, { depth: null, showHidden: true })).not.toContain('made-up');
});
