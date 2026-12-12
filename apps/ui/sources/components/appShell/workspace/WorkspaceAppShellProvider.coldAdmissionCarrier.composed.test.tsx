/** @vitest-environment jsdom */
import { it } from 'vitest';

import { expectColdHomeLaunch } from './coldHomeLaunchTestHarness';
import { HOME_IDENTITY_MISMATCH_AUTH_CODE } from '@/auth/flows/authenticationFailure';

it('creates no pool entry and sends no bearer while carrier verification holds across online, recheck, Retry and unmount', async () => {
    await expectColdHomeLaunch('home', { title: 'held-carrier', carrier: { code: 'unavailable', held: true },
        code: 'unavailable', action: 'retry' });
});

it('ignores a prior idle URL/token pool entry while carrier verification is held', async () => {
    await expectColdHomeLaunch('home', { title: 'stale-carrier-entry',
        carrier: { code: 'unavailable', held: true, stalePoolEntry: true }, code: 'unavailable', action: 'retry' });
});

it.each([
    { carrierCode: 'unavailable', code: 'unavailable', action: 'retry' },
    // Another Home answering is the sign-in's own refusal.
    { carrierCode: 'identity_mismatch', code: HOME_IDENTITY_MISMATCH_AUTH_CODE, action: 'none' },
] as const)('shows the typed carrier result when the carrier answers $carrierCode', async ({ carrierCode, ...fixture }) => {
    await expectColdHomeLaunch('home', { title: carrierCode.replaceAll('_', '-'),
        carrier: { code: carrierCode }, ...fixture });
});

it('sends the first authenticated encryption identity read only over the selected Iroh carrier', async () => {
    await expectColdHomeLaunch('home', { title: 'selected-carrier',
        carrier: { code: 'unavailable', held: true, selected: true }, code: 'unavailable', action: 'retry' });
});

it('keeps the unavailable card visible while Retry acquires the carrier again', async () => {
    await expectColdHomeLaunch('home', {
        title: 'unavailable-on-retry', carrier: { code: 'unavailable' },
        code: 'unavailable', action: 'retry', retryPending: true,
    });
});
