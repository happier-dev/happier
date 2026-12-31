import { describe, expect, it, vi } from 'vitest';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { buildRoleArtifactHeaderV1, type RoleArtifactV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { readUiWorkflowRoleSelection } from './workflowActionDeps';

describe('readUiWorkflowRoleSelection', () => {
    it('reads the selected Role and its Account overrides concurrently', async () => {
        const roleId = 'role-1';
        const role = {
            name: 'Release reviewer',
            instructions: [{ kind: 'inline', id: 'release-instructions', scope: 'session', text: 'Review the release notes.' }],
            runsAs: { kind: 'session' },
            workspaceWrites: 'allow',
            secondOpinion: 'off',
            enabled: true,
        } satisfies RoleArtifactV1;
        const overrides = { [roleId]: { roleId, workspaceWrites: 'deny' } };
        const releaseReads = createDeferred<void>();
        const started = new Set<string>();
        const artifactPath = '/v1/artifacts/' + roleId;
        const overridesPath = PROMPT_LIBRARY_ROWS_ROUTE_V1 + '/role-overrides';
        const fixture = await createPlainArtifactHomeFixture('https://workflow-role-selection.example.test', {
            async handleRequest(path) {
                if (path === artifactPath || path === overridesPath) {
                    started.add(path);
                    await releaseReads.promise;
                }
                if (path === overridesPath) {
                    return Response.json({ status: 'present', revision: 1, content: {
                        t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides } },
                    } });
                }
                return null;
            },
        });
        try {
            const seeded = await fixture.boundary.handle('/v1/artifacts', {
                method: 'POST',
                body: JSON.stringify({
                    id: roleId,
                    header: encodePlainArtifactStoredContent(buildRoleArtifactHeaderV1(role)),
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify(role) }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                }),
            });
            expect(seeded?.ok).toBe(true);
            const account = await captureLazyActionAccountContext(fixture.home.id);
            try {
                const pending = readUiWorkflowRoleSelection(account, [roleId]);
                const settled = pending.catch(() => undefined);
                try {
                    await vi.waitFor(() => expect(started).toEqual(new Set([artifactPath, overridesPath])));
                } finally {
                    releaseReads.resolve();
                    await settled;
                }
                await expect(pending).resolves.toMatchObject({
                    roleSourceInventory: { status: 'ready', entries: expect.arrayContaining([{
                        roleId, role, revision: { headerVersion: 1, bodyVersion: 1 },
                        shared: false, viewOnly: false, migratedFromV0_2: false,
                    }]) },
                    settingsOverrides: overrides,
                });
            } finally { account.dispose(); }
        } finally { await fixture.dispose(); }
    });
});
