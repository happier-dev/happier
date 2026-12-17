import { describe, expect, it } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { resolveActionTitle } from './actionTitles';
import { t } from '@/text';

describe('resolveActionTitle', () => {
    it('names the recovery-key approval with the UI name for the act the Security row starts, not the catalog title (R3-18)', () => {
        const spec = getActionSpec(ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1);
        const title = resolveActionTitle(ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1, spec);
        // The catalog title is agent-facing English; the person approving reads the localized UI name.
        expect(title).not.toBe(spec.title);
        expect(title).toBe(t('actionPresentation.titles.account_recoveryKey_rotate'));
    });
});
