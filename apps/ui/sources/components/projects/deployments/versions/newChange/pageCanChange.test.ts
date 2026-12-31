import { expect, it } from 'vitest';

import { pageCanChange } from './pageCanChange';

it('allows a served website, including a site deployed to a computer', () => {
    expect(pageCanChange({ address: 'https://site.example.test', runtimeTarget: { accepts: ['compose'] }, released: true })).toBe('yes');
});

it('distinguishes a native-only app target from a website without a public address', () => {
    expect(pageCanChange({ address: 'https://app.example.test', runtimeTarget: { accepts: ['native'] }, released: true })).toBe('app');
    expect(pageCanChange({ address: null, runtimeTarget: { accepts: ['native'] }, released: true })).toBe('app');
    expect(pageCanChange({ address: null, runtimeTarget: null, released: false })).toBe('noAddress');
    expect(pageCanChange({ address: null, runtimeTarget: null, released: true })).toBe('noDomain');
});

it('allows a public page when its target can deploy both websites and native apps', () => {
    expect(pageCanChange({ address: 'https://site.example.test', runtimeTarget: { accepts: ['native', 'static'] }, released: true })).toBe('yes');
});
