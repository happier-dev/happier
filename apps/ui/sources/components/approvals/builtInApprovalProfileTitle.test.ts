import { describe, expect, it } from 'vitest';

import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, getBuiltInApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { ASK_ME_APPROVAL_PROFILE_ID, buildAskMeApprovalProfileIdV1, READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';

import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings } from '@/text';
import { builtInApprovalProfileTitle, withAskMeTitle } from './builtInApprovalProfileTitle';

describe('builtInApprovalProfileTitle', () => {
    it('names each built-in profile in the person\'s language, never in the Protocol\'s English', async () => {
        await preloadTranslations('de');
        const language = getPreferredLanguage();
        setPreferredLanguageFromSettings('de');
        try {
            for (const id of [READ_ONLY_APPROVAL_PROFILE_ID, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID]) {
                const title = builtInApprovalProfileTitle(id);
                expect(title).toBeTruthy();
                expect(title).not.toBe(getBuiltInApprovalProfileV1(id)!.name);
            }
        } finally {
            setPreferredLanguageFromSettings(language);
        }
    });

    it('leads the name with Ask me where that is on top of the profile', () => {
        const title = builtInApprovalProfileTitle(ASK_ME_APPROVAL_PROFILE_ID);
        expect(builtInApprovalProfileTitle(buildAskMeApprovalProfileIdV1(READ_ONLY_APPROVAL_PROFILE_ID)))
            .toBe(`${title} · ${builtInApprovalProfileTitle(READ_ONLY_APPROVAL_PROFILE_ID)}`);
        expect(withAskMeTitle(buildAskMeApprovalProfileIdV1('team'), 'Team')).toBe(`${title} · Team`);
        expect(withAskMeTitle('team', 'Team')).toBe('Team');
    });

    it('names nothing that is not a built-in profile', () => {
        for (const id of [null, undefined, 'builtin:read_only_v2', 'saved-profile-id']) expect(builtInApprovalProfileTitle(id)).toBeNull();
    });
});
