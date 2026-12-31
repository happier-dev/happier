import { describe, expect, it } from 'vitest';
import { t } from '@/text';
import { discussionFailureLabel } from './discussionFailureLabel';

describe('discussionFailureLabel', () => {
    it.each(['database_connection_unavailable', 'database_transaction_timeout', 'database_transaction_conflict_exhausted'])('names %s on a safely repeatable Discussion operation', code => {
        expect(discussionFailureLabel(code)).toBe(t('approvals.transientFailureTitle'));
    });
    it('explains that the target Discussion is unavailable when it cannot be found', () => {
        expect(discussionFailureLabel('discussion_not_found')).toBe(t('session.collaboration.discussion.unavailable'));
    });

    it.each(['endpoint_offline', 'server_unreachable', 'transport_unavailable'])('says the Home can’t be reached for %s', code => {
        expect(discussionFailureLabel(code)).toBe(t('session.collaboration.discussion.offline'));
    });

    it('presents an access refusal as permission denied', () => {
        expect(discussionFailureLabel('discussion_access_forbidden')).toBe(t('errors.permissionDenied'));
    });

    it('says that this device lacks the key when the content can’t be opened here', () => {
        expect(discussionFailureLabel('encryption_material_unavailable')).toBe(t('machine.lockedReason.missingKey'));
    });

    it.each(['doc_passage_mismatch', 'server_target_mismatch', 'invalid_parameters', 'discussion_invalid_reply_target'])(
        'retains the closed send refusal %s instead of hiding it behind the generic failure', code => {
            expect(discussionFailureLabel(code)).toContain(code);
        },
    );

    it.each([undefined, 'private payload /home/person/secret'])('never displays an unrecognized diagnostic as a reason (%s)', code => {
        expect(discussionFailureLabel(code)).toBe(t('session.collaboration.discussion.sendFailed'));
    });
});
