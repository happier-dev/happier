import { describe, expect, it } from 'vitest';

import { serializePrivateLabelStoredV1 } from '@happier-dev/protocol/crypto/privateLabelV1';


import { projectTeamGroupNameForRecipient } from './privateLabels';

describe('Team Group private labels', () => {
    it('projects current envelopes and preserves raw historic names until normal save', () => {
        const stored = serializePrivateLabelStoredV1({
            content: { t: 'plain', v: 'Platform' },
            recipients: [],
        });

        expect(projectTeamGroupNameForRecipient({
            serialized: stored,
            recipientAccountId: 'account-1',
        })).toEqual({
            kind: 'available',
            label: { content: { t: 'plain', v: 'Platform' }, recipientEnvelope: null },
        });
        expect(projectTeamGroupNameForRecipient({
            serialized: 'Legacy plaintext must not escape',
            recipientAccountId: 'account-1',
        })).toEqual({ kind: 'available', label: { content: { t: 'plain', v: 'Legacy plaintext must not escape' }, recipientEnvelope: null, legacyPlaintext: true } });
    });
});
