import { defineConfig } from 'vitest/config';
import integration from './vitest.integration.config';

// This composed lane starts a real daemon child, including native process scope.
export default defineConfig({
    ...integration,
    test: {
        ...integration.test,
        globalSetup: ['./sources/dev/testkit/harness/installedDaemonNativeSetup.ts'],
        include: ['sources/sync/ops/actions/ownFullCloudBotCopyE2ee.composed.real.integration.test.ts'],
        exclude: [],
    },
});
