import { describe, expect, it } from 'vitest';
import {
    SessionAccessErrorCodeV1Schema,
    type SessionAccessErrorCodeV1,
} from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { t } from '@/text';

import { createSessionAccessApiErrorFromResponse, SessionAccessApiError } from '@/sync/api/session/sessionAccessApi';

import { presentSessionAccessApprovalSettlement, presentSessionAccessFailure, presentSessionAccessReason } from './presentSessionAccessFailure';

describe('session access failure presentation', () => {
    const otherOwners: ReadonlySet<SessionAccessErrorCodeV1> = new Set([
        'session_initial_access_creator_mismatch', 'session_responsibility_assignee_unavailable', 'invalid_cursor',
        // Raised and presented by the embedded conversation, never by a Session access operation.
        'session_key_not_transferable',
    ]);
    const grantAndContextOutcomes: Partial<Record<SessionAccessErrorCodeV1, readonly [number, () => string]>> = {
        session_access_forbidden: [403, () => t('session.access.ownerOrAdminOnly')],
        session_access_session_not_found: [404, () => t('session.access.sessionNotAvailable')],
        session_transcript_not_shareable: [409, () => t('externalSessions.sharingImportIncomplete')],
        session_access_subject_not_found: [404, () => t('session.access.subjectNotFound')],
        session_access_subject_ineligible: [400, () => t('session.access.subjectIneligible')],
        session_access_owner_grant_invalid: [400, () => t('session.access.ownerGrantManaged')],
        session_access_self_grant_invalid: [400, () => t('session.access.selfGrantManaged')],
        session_access_permission_delegation_forbidden: [403, () => t('session.access.delegationForbidden')],
        session_access_permission_delegation_requires_edit: [400, () => t('session.access.delegationRequiresEdit', {
            view: t('shareSheet.levels.canView'), edit: t('session.access.edit'), admin: t('session.access.admin'),
        })],
        session_access_team_policy_required: [409, () => t('session.access.teamPolicyRequired')],
        session_access_authentication_required: [403, () => t('session.access.authenticationRequired')],
        session_access_authentication_unavailable: [503, () => t('session.access.authenticationUnavailable')],
        session_access_external_sharing_requires_team_admin: [403, () => `${t('teams.settings.externalSharingSection')}: ${t('teams.policy.externalSharingAdmins')}`],
        session_access_external_sharing_disabled: [403, () => `${t('teams.settings.externalSharingSection')}: ${t('teams.policy.externalSharingDisabled')}`],
        session_access_sharing_unavailable: [404, () => t('session.collaboration.accessUnavailableReason')],
        session_access_invalid_recipient_envelope: [400, () => t('session.access.repair')],
        invalid_request: [400, () => t('session.access.requestInvalid')],
        data_key_not_required: [400, () => t('session.access.notRequired')],
        recipient_envelope_required: [400, () => t('session.access.setup')],
        recipient_key_unavailable: [400, () => t('session.access.setup')],
        recipient_changed: [409, () => t('session.access.recipientChanged')],
    };

    it.each(SessionAccessErrorCodeV1Schema.options.filter(code => !otherOwners.has(code)))(
        'keeps the closed grant or context decision %s after HTTP or approval without Retry',
        (code) => {
            const outcome = grantAndContextOutcomes[code];
            if (!outcome) throw new Error(`Missing presentation for ${code}`);
            const [status, expectedMessage] = outcome;
            const fromHttp = presentSessionAccessFailure(createSessionAccessApiErrorFromResponse({ error: code }, status));
            expect(fromHttp.retryable).toBe(false);
            expect(fromHttp.code).toBe(code);
            expect(fromHttp.message).not.toBe(t('errors.operationFailed'));
            expect(fromHttp.message).toBe(expectedMessage());
            expect(presentSessionAccessApprovalSettlement(code)).toEqual(fromHttp);
        },
    );

    it('keeps the Home Team credential conflict and its reason after HTTP', () => {
        const code = 'session_team_credential_binding_rejected';
        const error = createSessionAccessApiErrorFromResponse({ error: code, reason: 'resource_changed' }, 409);

        expect(error).toMatchObject({ code, failureCause: { errorCode: code, nativeErrorReason: 'resource_changed' } });
        expect(presentSessionAccessFailure(error)).toEqual({
            code, message: t('session.startFailure.teamCredentialBinding.resource_changed'), retryable: false,
        });
        expect(presentSessionAccessApprovalSettlement(code)).toEqual({
            code, message: t('session.startFailure.cause.teamCredential'), retryable: false,
        });
    });

    it('omits Retry on bad HTTP input even when the Home cannot identify a field', () => {
        const failure = presentSessionAccessFailure(createSessionAccessApiErrorFromResponse({ error: 'Bad Request' }, 400));
        expect(failure.retryable).toBe(false);
    });

    it('preserves the confirmed transaction rollback through the HTTP adapter and presenter', () => {
        const failure = presentSessionAccessFailure(createSessionAccessApiErrorFromResponse({
            error: 'database_transaction_conflict_exhausted', statusCode: 503,
        }, 503), { outcomeUnknown: true });
        expect(failure).toEqual({
            code: 'database_transaction_conflict_exhausted',
            message: t('approvals.transientFailure'),
            retryable: true,
        });
    });

    it.each([
        { error: 'database_transaction_conflict_exhausted' },
        { error: 'database_transaction_conflict_exhausted', statusCode: 500 },
        { error: 'database_transaction_conflict_exhausted', statusCode: 503, unexpected: true },
    ])('requires the canonical strict rollback envelope before claiming no effect: %j', (payload) => {
        const failure = presentSessionAccessFailure(createSessionAccessApiErrorFromResponse(payload, 503));
        expect(failure.code).toBe('session_access_request_failed');
        expect(failure.message).not.toBe(t('approvals.transientFailure'));
    });

    it('keeps connection loss and lost mutation acknowledgement ambiguous', () => {
        const connectionLoss = presentSessionAccessFailure(createSessionAccessApiErrorFromResponse({
            error: 'database_connection_unavailable', statusCode: 503,
        }, 503), { outcomeUnknown: true });
        expect(connectionLoss).toEqual({
            code: 'database_connection_unavailable', message: t('session.access.outcomeUnknown'), retryable: true,
        });
        expect(presentSessionAccessFailure(new Error('response lost'), { outcomeUnknown: true })).toEqual({
            code: 'outcome_unknown', message: t('session.access.outcomeUnknown'), retryable: true,
        });
    });

    it.each([
        { status: 500, error: 'database_transaction_conflict_exhausted' },
        { status: 503, error: 'unrecognized_failure' },
    ])('does not promise rollback without a recognized availability refusal: $status/$error', ({ status, error }) => {
        const failure = presentSessionAccessFailure(createSessionAccessApiErrorFromResponse({ error }, status));
        expect(failure.code).toBe('session_access_request_failed');
        expect(failure.message).not.toBe(t('approvals.transientFailure'));
    });

    it.each([
        ['session_access_subject_ineligible', 'This person, group, or team can’t receive access. A person must first be your friend or in a Team with you.'],
        ['session_access_team_policy_required', 'Team policy requires this access.'],
    ] as const)('keeps %s distinct for locked manager controls', (code, message) => {
        expect(presentSessionAccessReason(code)).toEqual({ code, message });
    });

    it('explains a manager own-grant row instead of leaking the internal self-grant error', () => {
        const reason = presentSessionAccessReason('session_access_self_grant_invalid');
        expect(reason.code).toBe('session_access_self_grant_invalid');
        expect(reason.message).toBe('Another access manager must change your access.');
        expect(reason.message).not.toBe(presentSessionAccessReason('session_access_forbidden').message);
    });

    it('distinguishes a Home that cannot manage session access from unreadable encrypted content', () => {
        const unsupported = presentSessionAccessFailure(new SessionAccessApiError('unsupported_action'));
        expect(unsupported.message).toBe(
            "This Home doesn't support session access yet. Update it to manage who can open this session.",
        );
        expect(unsupported.message).not.toBe(
            presentSessionAccessFailure(new SessionAccessApiError('data_key_not_required')).message,
        );
    });

    it('explains a Home whose Session sharing is off without the update premise', () => {
        const sharingOff = presentSessionAccessFailure(new SessionAccessApiError('session_access_sharing_unavailable', 404));
        expect(sharingOff).toEqual({
            code: 'session_access_sharing_unavailable',
            message: 'This Home doesn’t support sharing Sessions with people.',
            retryable: false,
        });
        expect(sharingOff.message).not.toMatch(/update/i);
        // A Home that lacks a required capability keeps the genuine update copy.
        expect(presentSessionAccessFailure(new SessionAccessApiError('unsupported_action')).message).toMatch(/Update it/);
    });

    it('states that a Plain Session needs no encrypted-access preparation', () => {
        // `data_key_not_required` is the Home answering "this Session is not
        // encrypted", so it must never read as unreadable encrypted content.
        const notRequired = presentSessionAccessFailure(new SessionAccessApiError('data_key_not_required'));
        expect(notRequired.message).toBe('This session isn’t encrypted, so there’s nothing to prepare.');
        expect(notRequired.message).not.toBe(
            presentSessionAccessFailure(new SessionAccessApiError('session_access_invalid_recipient_envelope')).message,
        );
    });

    it('gives restricted-Team authentication failures actionable, distinct recovery copy', () => {
        const required = presentSessionAccessFailure(new SessionAccessApiError('session_access_authentication_required', 403));
        const unavailable = presentSessionAccessFailure(new SessionAccessApiError('session_access_authentication_unavailable', 503));

        expect(required).toMatchObject({
            code: 'session_access_authentication_required',
            message: 'Sign in with a method accepted by this Team, then try again.',
            retryable: false,
        });
        expect(unavailable).toMatchObject({
            code: 'session_access_authentication_unavailable',
            message: "This Team's required sign-in method is unavailable on this Home.",
            retryable: false,
        });
    });

    it('treats a generic 409 conflict as terminal without blind retry', () => {
        const conflict = presentSessionAccessFailure(new SessionAccessApiError('session_access_request_failed', 409));
        expect(conflict).toMatchObject({ code: 'session_access_request_failed', retryable: false });
    });

    it('treats missing public-link isolation as a Home prerequisite rather than a transient 503', () => {
        const unavailable = presentSessionAccessFailure(createSessionAccessApiErrorFromResponse({ error: 'public_share_isolation_unavailable' }, 503));
        // The person reads one sentence; what the Home's owner sets up is a technical detail.
        expect(unavailable).toMatchObject({ code: 'public_share_isolation_unavailable', retryable: false,
            message: t('session.collaboration.pane.linkUnavailable'), diagnosticDetail: t('session.collaboration.pane.linkUnavailableSetup') });
        expect(unavailable.message).not.toBe(
            presentSessionAccessFailure(new SessionAccessApiError('session_access_request_failed', 503)).message,
        );
        expect(presentSessionAccessFailure(new SessionAccessApiError('session_access_request_failed', 503)).retryable).toBe(true);
    });

    it('keeps a typed 403 capability denial as permission failure rather than login', () => {
        const forbidden = presentSessionAccessFailure(new SessionAccessApiError('session_access_forbidden', 403));
        expect(forbidden).toMatchObject({ code: 'session_access_forbidden', retryable: false });
        expect(forbidden.message).not.toMatch(/sign in/i);
    });

    it('uses the typed context-policy reason instead of generic operation failure copy', () => {
        const unavailable = presentSessionAccessFailure(new SessionAccessApiError('session_access_context_policy_unavailable'));
        expect(unavailable).toEqual({
            code: 'session_access_context_policy_unavailable',
            message: t('session.access.contextPolicyUnavailable'),
            retryable: true,
        });
    });
});
