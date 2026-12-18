import { describe, expect, it } from 'vitest';
import { rejectUnavailableSessionInputV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { readSessionComposerMessageAdmission } from './readSessionComposerMessageAdmission';

describe('Session message admission receipts', () => {
    it('distinguishes a rejected input from a held input with the same target failure', () => {
        const rejected = rejectUnavailableSessionInputV1('session.message.input_schema', new Error('Unavailable'));
        const held = { status: 'held', localId: 'held-input', code: rejected.code };
        expect(readSessionComposerMessageAdmission(held)).toEqual({ kind: 'accepted', receipt: held });
        expect(readSessionComposerMessageAdmission(rejected)).toEqual({
            kind: 'unaccepted', code: rejected.code, receipt: rejected,
        });
    });

    it('retains the uncertain input identity and discards malformed evidence', () => {
        const uncertain = { status: 'outcomeUnknown', localId: 'issued-input', code: 'machine_admission_acknowledgement_failed' };
        expect.soft(readSessionComposerMessageAdmission({ ...uncertain, localId: '' })).toEqual({
            kind: 'unaccepted', code: 'session_input_target_unavailable', receipt: null,
        });
        expect(readSessionComposerMessageAdmission(uncertain)).toEqual({
            kind: 'unaccepted', code: uncertain.code, receipt: uncertain,
        });
    });
});
