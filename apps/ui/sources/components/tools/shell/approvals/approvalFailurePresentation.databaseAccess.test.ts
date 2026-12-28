import { expect, it } from 'vitest';

import {
    DatabaseAccessRefusalV1Schema,
    databaseAccessRefusalMessageV1,
    type DatabaseAccessRefusalV1,
} from '@happier-dev/protocol/databases/databaseAccessSummaryV1';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t, type TranslationKey } from '@/text';
import { presentApprovalFailure, presentRecordedApprovalFailure } from './approvalFailurePresentation';
import { assertApprovalExecutionSucceeded } from './useApprovalDecisionHandler';

const expectedReasons = {
    database_editing_off: 'plugins.database.failure.database_editing_off',
    database_not_an_editor: 'plugins.database.failure.database_not_an_editor',
    database_agent_access_none: 'plugins.database.access.agentsOff',
    database_agent_access_read_only: 'approvals.databaseAgentReadOnly',
    database_statistics_manage_required: 'plugins.database.failure.database_statistics_manage_required',
} as const satisfies Record<DatabaseAccessRefusalV1, TranslationKey>;

it.each(DatabaseAccessRefusalV1Schema.options)('shows the localized %s reason on approval failure', async errorCode => {
    expect.assertions(3);
    const previousLanguage = getPreferredLanguage();
    await preloadTranslations('fr');
    setPreferredLanguageFromSettings('fr');
    try {
        const refusal = { ok: false as const, errorCode, error: databaseAccessRefusalMessageV1(errorCode) };
        const expected = { reason: t(expectedReasons[errorCode]), code: errorCode };
        expect(presentRecordedApprovalFailure(refusal)).toEqual(expected);
        for (const assertSucceeded of [
            () => requireActionSuccess(refusal),
            () => assertApprovalExecutionSucceeded({ ...refusal, executedAtMs: 1 }),
        ]) {
            try {
                assertSucceeded();
            } catch (error) {
                expect(presentApprovalFailure(error)).toEqual(expected);
            }
        }
    } finally {
        setPreferredLanguageFromSettings(previousLanguage);
    }
});
