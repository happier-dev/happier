import {
    BUNDLED_PLUGIN_PUBLICATION_FAILURES_RELATIVE_PATH,
    parseBundledPluginPublicationFailures,
} from '@happier-dev/cli-common/bundledPluginPublicationPolicy';

import type { BundledPluginPublicationFailure } from '@/plugins/validation/diagnostics/types';

/** Filesystem boundary only: keep bundled ingestion and contribution projection real. */
export function createBundledPluginPublicationFsFixture(
    actual: typeof import('node:fs'),
    failures: readonly BundledPluginPublicationFailure[] = [],
): typeof import('node:fs') {
    const bytes = JSON.stringify(failures);
    const readFileSync = (...args: Parameters<typeof actual.readFileSync>) => {
        if (!String(args[0]).replaceAll('\\', '/').endsWith(`/${BUNDLED_PLUGIN_PUBLICATION_FAILURES_RELATIVE_PATH}`)) {
            return actual.readFileSync(...args);
        }
        // Checked at the read: the policy module itself imports the mocked `node:fs`,
        // so it is not evaluated yet while a mock factory builds this fixture.
        parseBundledPluginPublicationFailures(bytes);
        return bytes;
    };
    return { ...actual, readFileSync: readFileSync as typeof actual.readFileSync };
}
