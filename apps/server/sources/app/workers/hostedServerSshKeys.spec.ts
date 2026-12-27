import { expect, it } from 'vitest';
import { deriveHostedServerSshKeys } from './hostedServerSshKeys';

const homes = {
    'an auth keyring': (secret: string) => ({ HAPPIER_SERVER_AUTH_KEYRING: JSON.stringify({ active: { id: 'now', secret } }) }),
    'one master secret': (secret: string) => ({ HANDY_MASTER_SECRET: secret }),
};

it.each(Object.entries(homes))('gives every server its own two keys, the same after a restart, on a Home with %s', (_name, env) => {
    const keys = (secret: string, managedId: string) => {
        const { active: { login, host }, previous } = deriveHostedServerSshKeys(env(secret), managedId);
        expect(previous).toEqual([]);
        return [login.publicKey, host.publicKey];
    };
    const first = keys('secret-one', 'computer-1');
    expect(keys('secret-one', 'computer-1')).toEqual(first);
    const all = [...first, ...keys('secret-one', 'computer-2'), ...keys('secret-two', 'computer-1')];
    expect(new Set(all).size).toBe(6);
});

it('makes no key without a Home secret', () => {
    expect(() => deriveHostedServerSshKeys({}, 'computer-1')).toThrow(expect.objectContaining({ code: 'credential_unavailable' }));
});
