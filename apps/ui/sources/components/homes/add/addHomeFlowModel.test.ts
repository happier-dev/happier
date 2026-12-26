import { describe, expect, it } from 'vitest';

import {
    resolveAddHomeFlowChoices,
    resolveAddHomeFlowStep,
    resolveAddHomePaths,
    shouldFocusConnectedHome,
    transitionAddHomePane,
} from './addHomeFlowModel';

describe('Add Home flow model', () => {
    it('offers the agreed paths in order and retains checking and retryable service states', () => {
        const base = { serviceStatus: 'ready', serviceHostsHome: true, canSetUpServerHome: true } as const;
        expect(resolveAddHomePaths(base).map((path) => path.id)).toEqual(['service', 'other_service', 'direct', 'use_service_as_home', 'server_home']);
        expect(resolveAddHomePaths({ ...base, serviceStatus: 'loading' })[0]).toEqual({ id: 'service', state: 'checking' });
        expect(resolveAddHomePaths({ ...base, serviceStatus: 'unavailable' })[0]).toEqual({ id: 'service', state: 'unavailable', reason: 'unreachable' });
        expect(resolveAddHomePaths({ ...base, serviceStatus: 'unsupported' })[0]).toEqual({ id: 'service', state: 'unavailable', reason: 'unsupported' });
    });

    it('offers another service and a direct Home without offering unsupported device or service paths', () => {
        expect(resolveAddHomePaths({ serviceStatus: 'not_offered', serviceHostsHome: false, canSetUpServerHome: false }))
            .toEqual([{ id: 'other_service', state: 'ready' }, { id: 'direct', state: 'ready' }]);
    });

    it('prefills a Home address handed over from service selection', () => {
        const address = 'https://home.example.test';
        expect(transitionAddHomePane({ pane: 'other_service' }, { kind: 'connect_as_home', address })).toEqual({ pane: 'direct', initialAddress: address });
    });

    it('prefills the address the person connected with when going back from Home sign-in', () => {
        const profile = {
            id: 'home', name: 'Home', serverUrl: 'https://kept.example.test',
            canonicalServerUrl: 'https://canonical.example.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1,
        };
        const address = 'https://typed.example.test:19520';
        const signIn = transitionAddHomePane({ pane: 'direct' }, { kind: 'home_connected', profile, address });
        expect(transitionAddHomePane(signIn, { kind: 'back' })).toEqual({ pane: 'direct', initialAddress: address });
    });

    it('projects the same Home paths into the signed-out place chooser', () => {
        expect(resolveAddHomePaths({
            entry: 'signed_out', cloudAvailable: true, localAvailable: false, sshAvailable: true, directAvailable: true,
        })).toEqual([
            { id: 'service', state: 'ready' },
            { id: 'server_home', state: 'ready', place: 'ssh' },
            { id: 'direct', state: 'ready' },
        ]);
    });

    it('focuses the first usable Home or a return to a Home usable at flow entry', () => {
        expect(shouldFocusConnectedHome([])).toBe(true);
        expect(shouldFocusConnectedHome(['existing-home'])).toBe(false);
        expect(shouldFocusConnectedHome(['existing-home'], 'existing-home')).toBe(true);
        expect(shouldFocusConnectedHome(['existing-home'], 'added-home')).toBe(false);
        expect(shouldFocusConnectedHome(null, 'existing-home')).toBe(false);
    });

    it('lists one sheet choice per path, the server Home once per place this computer admits', () => {
        const paths = resolveAddHomePaths({ serviceStatus: 'ready', serviceHostsHome: false, canSetUpServerHome: true });
        expect(resolveAddHomeFlowChoices(paths, ['thisComputer', 'ssh']))
            .toEqual(['service', 'other_service', 'direct', 'server_home.thisComputer', 'server_home.ssh']);
        // A computer that cannot host one sets it up over SSH only; with no place the path is gone.
        expect(resolveAddHomeFlowChoices(paths, ['ssh'])).toEqual(['service', 'other_service', 'direct', 'server_home.ssh']);
        expect(resolveAddHomeFlowChoices(paths, [])).toEqual(['service', 'other_service', 'direct']);
    });

    it('steps the sheet Where, Set up, Sign in, then the result', () => {
        expect(resolveAddHomeFlowStep({ pane: 'direct', connected: false, settingUp: false })).toBe('where');
        expect(resolveAddHomeFlowStep({ pane: 'server_home', connected: false, settingUp: false })).toBe('where');
        expect(resolveAddHomeFlowStep({ pane: 'server_home', connected: false, settingUp: true })).toBe('set_up');
        expect(resolveAddHomeFlowStep({ pane: 'home_sign_in', connected: false, settingUp: false })).toBe('sign_in');
        expect(resolveAddHomeFlowStep({ pane: 'home_sign_in', connected: true, settingUp: false })).toBe('result');
        // A set-up that handed its Home over to Connect is back on Where, not still setting up.
        expect(resolveAddHomeFlowStep({ pane: 'direct', connected: false, settingUp: true })).toBe('where');
    });
});
