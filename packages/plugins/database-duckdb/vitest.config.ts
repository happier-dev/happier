import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { createWorkspacePackageSourcesPlugin } from '../../../scripts/testing/vitestWorkspacePackageResolution';

export default defineConfig({
    plugins: [createWorkspacePackageSourcesPlugin(['databases', 'plugin-sdk'].map(name => ({
        packageName: `@happier-dev/${name}`,
        packageSourceRoot: fileURLToPath(new URL(`../../${name}/src`, import.meta.url)),
    })))],
});
