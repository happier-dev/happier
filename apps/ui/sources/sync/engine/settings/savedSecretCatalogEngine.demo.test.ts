import { afterEach, describe, expect, it } from 'vitest';

import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { markDemoRuntimeInstalled } from '@/sync/domains/state/demoRuntimeInstallation';
import { getSavedSecretCatalogSnapshot, resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { DEMO_UNAVAILABLE } from '@/sync/runtime/demoUnavailable';
import { refreshSavedSecretCatalog, resetSavedSecretCatalogEngineForTests } from './savedSecretCatalogEngine';

afterEach(() => {
    resetSavedSecretCatalogEngineForTests();
    resetSavedSecretCatalogSnapshotsForTests();
});

describe('saved Secret catalog in the Demo', () => {
    it('keeps the Demo refusal as the typed cause of its failed read instead of calling the Home unreachable', async () => {
        markDemoRuntimeInstalled();
        const scope = createServerAccountScope('srv_demo_northstar', 'demo-account')!;
        await refreshSavedSecretCatalog(scope).catch(() => undefined);
        const error = getSavedSecretCatalogSnapshot(scope)?.error;
        expect(error).toMatchObject({ code: DEMO_UNAVAILABLE, retryable: false });
        expect(error?.kind).not.toBe('unreachable');
    });
});
