import { describe, expect, it } from 'vitest';

import {
    projectSessionBlockedSurfacePresentation,
    resolveSessionBlockedSurfaceState,
} from './sessionBlockedSurfaceState';
import { t } from '@/text';

const AUTH = { message: 'restore this account' } as const;

describe('Session blocked surface precedence', () => {
    it('puts Account recovery ahead of an unreadable cached Session', () => {
        expect(resolveSessionBlockedSurfaceState({
            authSurfaceState: AUTH,
            routeHydrationState: { kind: 'missing', sessionId: 's1', cause: 'unauthorized' },
            sessionPresent: true,
            contentAvailability: 'encrypted_access_pending',
        })).toEqual({ kind: 'account_recovery', auth: AUTH });
    });

    it.each([true, false])(
        'reports an explicit denial as access removed even when a Session is cached (cached: %s)',
        (sessionPresent) => {
            expect(resolveSessionBlockedSurfaceState({
                authSurfaceState: null,
                routeHydrationState: { kind: 'missing', sessionId: 's1', cause: 'forbidden' },
                sessionPresent,
                contentAvailability: sessionPresent ? 'ready' : null,
            })).toEqual({ kind: 'access_denied' });
        },
    );

    it.each([true, false])('names the Team sign-in a Session needs, with its one next step (cached: %s)', (sessionPresent) => {
        const state = resolveSessionBlockedSurfaceState({
            authSurfaceState: null,
            routeHydrationState: { kind: 'missing', sessionId: 's1', cause: 'team_authentication_required', signInTeamId: 'team-acme' },
            sessionPresent,
            contentAvailability: sessionPresent ? 'ready' : null,
        });
        expect(state).toEqual({ kind: 'team_sign_in_required', signInTeamId: 'team-acme' });
    });

    it('keeps denial ahead of encrypted delivery state', () => {
        expect(resolveSessionBlockedSurfaceState({
            authSurfaceState: null,
            routeHydrationState: { kind: 'missing', sessionId: 's1', cause: 'forbidden' },
            sessionPresent: true,
            contentAvailability: 'encrypted_access_needs_repair',
        })).toEqual({ kind: 'access_denied' });
    });

    it('leaves an ambiguous missing Session to the existing unavailable presentation', () => {
        expect(resolveSessionBlockedSurfaceState({
            authSurfaceState: null,
            routeHydrationState: { kind: 'missing', sessionId: 's1', cause: 'not_found' },
            sessionPresent: false,
        })).toBeNull();
    });

    it.each([
        'encrypted_access_pending',
        'recipient_encryption_setup_required',
        'encrypted_access_needs_repair',
        'encrypted_content_unavailable',
    ] as const)('blocks content for %s', (availability) => {
        expect(resolveSessionBlockedSurfaceState({
            authSurfaceState: null,
            sessionPresent: true,
            contentAvailability: availability,
        })).toEqual({ kind: 'content_blocked', availability });
    });

    it.each([
        ['ready', 'ready' as const],
        ['unknown', undefined],
    ])('does not block a %s Session', (_label, contentAvailability) => {
        expect(resolveSessionBlockedSurfaceState({
            authSurfaceState: null,
            sessionPresent: true,
            ...(contentAvailability ? { contentAvailability } : {}),
        })).toBeNull();
    });
});

describe('Session blocked surface presentation', () => {
    it('offers Account encryption setup regardless of who manages the Session', () => {
        const presentation = projectSessionBlockedSurfacePresentation(
            { kind: 'content_blocked', availability: 'recipient_encryption_setup_required' },
            { collaborationAvailable: false },
        );

        expect(presentation.action?.intent).toBe('account_encryption_setup');
        expect(presentation.testID).toBe('session-content-unavailable');
        expect(presentation.diagnosticCode).toBe('recipient_encryption_setup_required');
    });

    it('offers no setup while this device finishes the Account setup by itself', () => {
        const presentation = projectSessionBlockedSurfacePresentation(
            { kind: 'content_blocked', availability: 'recipient_encryption_setup_required' },
            { collaborationAvailable: true, selfEnrollment: { status: 'enrolling' } },
        );

        expect(presentation).toMatchObject({ action: null, secondaryAction: null,
            reason: t('session.access.setupFinishingBody'), diagnosticCode: 'recipient_encryption_setup_required' });
    });

    it('brings the setup action back with the reason when this device could not finish the setup', () => {
        expect(projectSessionBlockedSurfacePresentation(
            { kind: 'content_blocked', availability: 'recipient_encryption_setup_required' },
            { collaborationAvailable: true, selfEnrollment: { status: 'failed' } },
        )).toMatchObject({ kind: 'warning', action: { intent: 'account_encryption_setup' },
            reason: t('settingsAccount.accountEncryptionSetupModuleLoadFailed') });
    });

    it('waits for the key once this device has finished the setup', () => {
        const pending = projectSessionBlockedSurfacePresentation(
            { kind: 'content_blocked', availability: 'encrypted_access_pending' },
            { collaborationAvailable: true },
        );
        expect(projectSessionBlockedSurfacePresentation(
            { kind: 'content_blocked', availability: 'recipient_encryption_setup_required' },
            { collaborationAvailable: true, selfEnrollment: { status: 'enrolled' } },
        )).toMatchObject({ title: pending.title, reason: pending.reason, action: pending.action });
    });

    it('shows the update requirement without offering an access repair', () => {
        expect(projectSessionBlockedSurfacePresentation(
            { kind: 'content_blocked', availability: 'update_required' },
            { collaborationAvailable: true },
        )).toMatchObject({
            kind: 'warning',
            diagnosticCode: 'update_required',
            action: null,
            secondaryAction: null,
        });
    });

    it('separates a local repair retry from asking a manager', () => {
        const presentation = projectSessionBlockedSurfacePresentation(
            { kind: 'content_blocked', availability: 'encrypted_access_needs_repair' },
            { collaborationAvailable: true },
        );

        expect(presentation.action?.intent).toBe('retry_session_hydration');
        expect(presentation.secondaryAction?.intent).toBe('open_session_access');
    });

    it('leads to linking the App again when this App lacks the current Account key', () => {
        expect(projectSessionBlockedSurfacePresentation(
            { kind: 'content_blocked', availability: 'encrypted_access_needs_repair' },
            { collaborationAvailable: true, needsRelink: true },
        )).toMatchObject({ action: { intent: 'link_device_again' }, secondaryAction: null });
        // A key that was never delivered isn't repaired by linking.
        expect(projectSessionBlockedSurfacePresentation(
            { kind: 'content_blocked', availability: 'encrypted_access_pending' },
            { collaborationAvailable: true, needsRelink: true },
        ).action?.intent).toBe('open_session_access');
    });

    it('does not offer an access action a viewer cannot reach', () => {
        const presentation = projectSessionBlockedSurfacePresentation(
            { kind: 'content_blocked', availability: 'encrypted_access_pending' },
            { collaborationAvailable: false },
        );

        expect(presentation.action).toBeNull();
        expect(presentation.secondaryAction).toBeNull();
        expect(presentation.kind).not.toBe('loading');
    });

    it('presents removal as removed access rather than a deleted Session', () => {
        const presentation = projectSessionBlockedSurfacePresentation(
            { kind: 'access_denied' },
            { collaborationAvailable: true },
        );

        expect(presentation.testID).toBe('session-access-denied');
        expect(presentation.action).toBeNull();
        expect(presentation.title).toBe('Access removed');
    });
});
