import { afterEach, describe, expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { TriageSourcesContributionProtocolV1 } from '@happier-dev/triage-protocol/v1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';

import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { executeContributedAction } from './executeContributedAction';

// Credential storage is an OS boundary. Source declarations, activation,
// and Action admission stay real. The mounted New Session path runs in the UI suite.
vi.mock('@/persistence', async original => ({ ...await original<typeof import('@/persistence')>(), readStoredCredentials: async () => null }));
afterEach(() => vi.unstubAllEnvs());

describe('Triage prepared New Session authoring', () => {
    it('admits the current forge manifests that consume the preparation role', async () => {
        const manifests = await Promise.all([
            import('../../../../../../../packages/plugins/scm-github/src/manifest'),
            import('../../../../../../../packages/plugins/scm-gitlab/src/manifest'),
            import('../../../../../../../packages/plugins/scm-bitbucket/src/manifest'),
            import('../../../../../../../packages/plugins/scm-azure-devops/src/manifest'),
        ]);
        for (const { PLUGIN_MANIFEST } of manifests) {
            const result = ingestPluginManifestV2(PLUGIN_MANIFEST);
            expect(result.ok, result.ok ? '' : JSON.stringify(result.diagnostics)).toBe(true);
        }
    });

    it('admits the source preparation role at the daemon with its original UI invocation', async () => {
        vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
        const values = createTriageSourceV1Fixture();
        const prepared = values.prepareReviewWorkspaceResult;
        if (prepared.kind !== 'prepared') throw new Error('Expected a prepared workspace fixture');
        const role = TriageSourcesContributionProtocolV1.operations.prepareReviewWorkspace.declaration;
        const source = values.configuredInstance.instance.source;
        const pluginId = source.pluginId;
        const action = { pluginId, localId: 'prepare-review-workspace' };
        const effects: unknown[] = [];
        const plugin = definePlugin({
            id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
            actions: {
                [action.localId]: {
                    title: 'Prepare review workspace',
                    surfaces: role.surfaces,
                    dangerLevel: role.dangerLevel,
                    confirmation: { title: 'Prepare review workspace', confirmLabel: 'Prepare workspace' },
                    confirmationWhen: { presentUserUi: false },
                    inputSchema: role.input.schema.jsonSchema,
                    resultSchema: role.resultSchema.jsonSchema,
                    run: async input => {
                        effects.push(input);
                        return prepared;
                    },
                },
            },
        });
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [{ manifest: plugin.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
                instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
            runtimeOptions: { resolveCurrentMachineId: () => 'machine-1',
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_home', machineId: 'machine-1' }) },
        });
        try {
            const dispatched = await executeContributedAction({
                runtimeRegistry: fixture.registry,
                actionId: `${action.pluginId}/${action.localId}`,
                input: values.prepareReviewWorkspaceInput,
                approvalContext: { surface: 'ui', authority: 'present_user' },
                context: { surface: 'ui', invocationSurface: 'ui', caller: {
                    kind: 'plugin', pluginId: 'happier.triage',
                    contribution: { id: 'triage-app', qualifiedId: 'happier.triage/triage-app' },
                    occurrenceId: 'triage-occurrence',
                    sourceCustody: { kind: 'development', registeredRootId: 'triage-root' },
                    materialization: { machineId: 'machine-1', materializationId: 'triage-materialization', pluginId: 'happier.triage' },
                    originSurface: 'ui',
                } },
            });
            expect(dispatched).toMatchObject({ matched: true, result: { ok: true, result: prepared } });
            expect(effects).toEqual([values.prepareReviewWorkspaceInput]);
        } finally {
            await fixture.dispose();
        }
    });
});
