import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import type { RunnerPreparedAuthoringV1 } from '@happier-dev/protocol/ephemeralRunner/launchManifest';
import { createMaterializedRunnerProjectionFixture } from '@/dev/testkit/fixtures/runnerMaterializationFixtures';
import type { RunnerActivationProjectionV1 } from '@happier-dev/protocol/ephemeralRunner/projection';

const boundaries = vi.hoisted(() => ({
    localValues: new Map<string, string>(),
    stagedFiles: new Map<string, File>(),
    failRemovalFor: null as string | null,
    followUps: [] as unknown[],
    events: [] as string[],
}));

vi.mock('@/auth/storage/deviceLocalStorage', () => ({
    readDeviceLocalStorageString: async (key: string) => boundaries.localValues.get(key) ?? null,
    writeDeviceLocalStorageString: async (key: string, value: string) => { boundaries.localValues.set(key, value); },
    removeDeviceLocalStorageString: async (key: string) => { boundaries.localValues.delete(key); },
}));

vi.mock('@/components/sessions/reviews/comments/resolveReviewCommentDraftAnchorsForPrompt', () => ({
    resolveReviewCommentDraftAnchorsForPrompt: async (input: Readonly<{ drafts: readonly unknown[] }>) => input.drafts,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/followUpSpawnedSession', () => ({
    followUpSpawnedSessionWithServerScope: async (input: unknown) => {
        boundaries.events.push('followup');
        boundaries.followUps.push(input);
    },
}));

import { stageRunnerAttachments } from '@/sync/domains/ephemeralRunner/stageRunnerAttachments';
import {
    acceptRunnerCreatorActivationBinding,
    readRunnerCreatorAttachmentUploadCustody,
    writePreparedRunnerCreatorLaunchCustody,
} from '@/sync/domains/ephemeralRunner/runnerCreatorLaunchCustody';
import { storage } from '@/sync/domains/state/storage';
import { buildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import {
    recoverMaterializedTemporaryComputerSessionForSession,
    settlePersistedMaterializedTemporaryComputerSession,
} from './settleMaterializedTemporaryComputerSession';

const scope = { serverId: 'srv_runner', accountId: 'creator' } as const;
const workspace = { serverId: scope.serverId, machineId: 'machine-a', rootPath: '/work/project' } as const;
const comment = {
    id: 'comment-frozen',
    filePath: 'src/example.ts',
    source: 'file' as const,
    anchor: { kind: 'fileLine' as const, startLine: 4, lineHash: 'lh1:1234567890abcdef' as const },
    snapshot: { selectedLines: ['const answer = 41;'], beforeContext: [], afterContext: [] },
    body: 'Use 42.',
    includeInPrompt: true,
    createdAt: 1,
};

function materializedProjection(input: Readonly<{
    activationId: string;
    preparedAuthoring: RunnerPreparedAuthoringV1;
}>): RunnerActivationProjectionV1 {
    return createMaterializedRunnerProjectionFixture({ ...input, scope, draftId: 'draft-a',
        sessionId: 'session-a', machineId: workspace.machineId });
}

describe('materialized Runner attachment recovery integration', () => {
    const testPlatform = Platform.OS;
    beforeEach(() => {
        Reflect.set(Platform, 'OS', 'web');
        boundaries.localValues.clear();
        boundaries.stagedFiles.clear();
        boundaries.failRemovalFor = null;
        vi.stubGlobal('navigator', {
            storage: {
                getDirectory: async () => ({
                    getFileHandle: async (name: string, options?: { create?: boolean }) => {
                        if (options?.create) boundaries.stagedFiles.set(name, new File([], name));
                        const file = boundaries.stagedFiles.get(name);
                        if (!file) throw new DOMException('missing staged file', 'NotFoundError');
                        return {
                            getFile: async () => boundaries.stagedFiles.get(name) ?? file,
                            createWritable: async () => {
                                const chunks: BlobPart[] = [];
                                return {
                                    write: async (bytes: Uint8Array) => { chunks.push(bytes.slice()); },
                                    close: async () => { boundaries.stagedFiles.set(name, new File(chunks, name)); },
                                };
                            },
                        };
                    },
                    removeEntry: async (name: string) => {
                        if (boundaries.failRemovalFor === name) {
                            boundaries.failRemovalFor = null;
                            throw new Error('staged file removal interrupted');
                        }
                        if (!boundaries.stagedFiles.delete(name)) throw new DOMException('missing staged file', 'NotFoundError');
                    },
                }),
            },
        });
        boundaries.followUps.length = 0;
        boundaries.events.length = 0;
        storage.getState().deleteWorkspaceReviewCommentDraft(buildWorkspaceCacheKey(workspace), comment.id);
    });

    afterEach(() => {
        Reflect.set(Platform, 'OS', testPlatform);
        vi.unstubAllGlobals();
    });

    it('resumes verified files after remount and retries partially completed OPFS cleanup', async () => {
        const staged = await stageRunnerAttachments([
            {
                id: 'file-one',
                source: { kind: 'memory', name: 'one.txt', mimeType: 'text/plain', bytes: new Uint8Array([1, 2, 3]) },
                status: 'pending',
            },
            {
                id: 'file-empty',
                source: { kind: 'memory', name: 'empty.txt', mimeType: 'text/plain', bytes: new Uint8Array() },
                status: 'pending',
            },
        ], { maxFileBytes: 1024 });
        const [firstEntry, secondEntry] = staged.custodyFiles.map(({ custody }) => {
            if (custody.kind !== 'web_opfs') throw new Error('expected staged OPFS file');
            return custody.entryName;
        });
        const preparedAuthoring: RunnerPreparedAuthoringV1 = {
            v: 1,
            actionsSettings: { v: 1, actions: {} },
            mcpMaterial: null,
            agentPluginDistribution: null,
            authoring: {
                targetType: 'new_session',
                executionTarget: { kind: 'temporary_computer', serverId: scope.serverId, artifactTarget: 'linux-x64', workspace: { kind: 'choose_on_endpoint' } },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.codex', localId: 'codex' } },
                permissionMode: 'default',
                modelSelection: null,
                transcriptStorage: 'persisted',
                profileId: null,
                environmentVariables: null,
                capabilitySelection: { mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: [], forceExcludeServerIds: [] } },
                connectedServices: null,
                checkoutCreationDraft: null,
                resumeSessionId: null,
                terminal: null,
                windowsRemoteSessionLaunchMode: null,
                windowsRemoteSessionConsole: null,
                windowsTerminalWindowName: null,
                acpSessionModeId: null,
                sessionConfigOptionOverrides: null,
                access: null,
                primaryTeamId: null,
                organizationPlacement: { folderId: null, tagIds: [] },
            },
            composer: {
                text: 'Inspect @issue-42',
                references: [{ kind: 'acme.issue', ref: 'issue:42', token: '@issue-42', label: 'Issue #42', start: 8, end: 17 }],
                attachments: [],
            },
            reviewComments: { workspace, comments: [comment] },
            files: [...staged.reviewedFiles],
            attachmentDestination: {
                uploadLocation: 'workspace',
                workspaceRelativeDir: '.happier/uploads',
                vcsIgnoreStrategy: 'git_info_exclude',
                vcsIgnoreWritesEnabled: true,
            },
        };
        const activationId = '00000000-0000-4000-8000-000000000091';
        const projection = materializedProjection({ activationId, preparedAuthoring });
        await writePreparedRunnerCreatorLaunchCustody({
            scope,
            activationId,
            preparedAuthoring,
            attachmentUpload: {
                attachmentMessageLocalId: 'attachment-message-a',
                firstTurnLocalId: 'first-turn-a',
                maxFileBytes: 1024,
                files: staged.custodyFiles,
            },
        });
        await acceptRunnerCreatorActivationBinding(scope, projection);
        const workspaceCacheKey = buildWorkspaceCacheKey(workspace);
        storage.getState().upsertWorkspaceReviewCommentDraft(workspaceCacheKey, comment);

        const uploadCounts = new Map<string, number>();
        let failEmptyOnce = true;
        const uploadFile: NonNullable<Parameters<typeof settlePersistedMaterializedTemporaryComputerSession>[0]['uploadFile']> = async ({ file }) => {
            if (file.kind !== 'web') throw new Error('expected attachment from OPFS');
            const name = file.file.name;
            const bytes = new Uint8Array(await file.file.arrayBuffer());
            uploadCounts.set(name, (uploadCounts.get(name) ?? 0) + 1);
            boundaries.events.push(`upload:${name}:${bytes.byteLength}`);
            if (name === 'empty.txt' && failEmptyOnce) {
                failEmptyOnce = false;
                return { success: false, error: 'transfer interrupted' };
            }
            const reviewed = staged.reviewedFiles.find((file) => file.name === name)!;
            return {
                success: true,
                path: `.happier/uploads/${name}`,
                sizeBytes: bytes.byteLength,
                sha256: reviewed.sha256,
                attachmentHandle: { v: 1, sessionId: 'session-a', id: `issued-${reviewed.id}` },
            };
        };
        const present = async () => { boundaries.events.push('present'); };

        await expect(settlePersistedMaterializedTemporaryComputerSession({
            scope,
            draftId: 'draft-a',
            activationId,
            launchUserAttemptId: null,
            sessionId: 'session-a',
            projection,
            present,
            uploadFile,
        })).rejects.toMatchObject({ code: 'runner_attachment_upload_failed' });

        expect(boundaries.events).toEqual(['present', 'upload:one.txt:3', 'upload:empty.txt:0']);
        expect(boundaries.followUps).toHaveLength(0);
        expect(storage.getState().reviewCommentsDraftsByWorkspaceCacheKey[workspaceCacheKey]).toEqual([comment]);
        await expect(readRunnerCreatorAttachmentUploadCustody(scope, activationId)).resolves.toMatchObject({
            resumedUploads: [{ id: 'file-one', path: '.happier/uploads/one.txt', sizeBytes: 3,
                attachmentHandle: { v: 1, sessionId: 'session-a', id: 'issued-file-one' } }],
        });

        boundaries.failRemovalFor = secondEntry!;
        await expect(recoverMaterializedTemporaryComputerSessionForSession({
            scope,
            sessionId: 'session-a',
            candidates: [{ draftId: 'draft-a', activationId, launchUserAttemptId: null }],
            readActivation: async () => projection,
            settle: (input) => settlePersistedMaterializedTemporaryComputerSession({
                ...input,
                present,
                uploadFile,
            }),
        })).rejects.toThrow('staged file removal interrupted');
        expect(boundaries.followUps).toHaveLength(1);
        expect(boundaries.stagedFiles.has(firstEntry!)).toBe(false);
        expect([...boundaries.stagedFiles.keys()]).toEqual([secondEntry]);

        await expect(recoverMaterializedTemporaryComputerSessionForSession({
            scope,
            sessionId: 'session-a',
            candidates: [{ draftId: 'draft-a', activationId, launchUserAttemptId: null }],
            readActivation: async () => projection,
            settle: (input) => settlePersistedMaterializedTemporaryComputerSession({ ...input, present, uploadFile }),
        })).resolves.toBe('settled');

        expect(uploadCounts).toEqual(new Map([['one.txt', 1], ['empty.txt', 2]]));
        expect(boundaries.events).toEqual([
            'present',
            'upload:one.txt:3',
            'upload:empty.txt:0',
            'present',
            'upload:empty.txt:0',
            'followup',
            'present',
            'followup',
        ]);
        expect(boundaries.followUps).toHaveLength(2);
        expect(boundaries.followUps.map((followUp) => (followUp as { messageLocalId?: string }).messageLocalId))
            .toEqual(['first-turn-a', 'first-turn-a']);
        const followUp = boundaries.followUps[0] as Readonly<{
            initialMessageText: string;
            messageLocalId?: string;
            metaOverrides?: Record<string, unknown>;
        }>;
        expect(followUp.messageLocalId).toBe('first-turn-a');
        // Attachments travel as structured message metadata; the prompt text no longer lists their paths.
        expect(followUp.metaOverrides).toMatchObject({
            happierStructuredInputV1: {
                sessionAttachments: [
                    { v: 1, sessionId: 'session-a', id: 'issued-file-one' },
                    { v: 1, sessionId: 'session-a', id: 'issued-file-empty' },
                ],
            },
        });
        expect(followUp.metaOverrides).toMatchObject({
            happier: {
                kind: 'review_comments.v1',
                payload: { sessionId: 'session-a', comments: [{ id: comment.id, body: comment.body }] },
            },
        });
        expect(readHappierStructuredInputV1FromMeta(followUp.metaOverrides)?.mentions)
            .toEqual([expect.objectContaining({ kind: 'acme.issue', ref: 'issue:42' })]);
        expect(storage.getState().reviewCommentsDraftsByWorkspaceCacheKey[workspaceCacheKey]).toBeUndefined();
        await expect(readRunnerCreatorAttachmentUploadCustody(scope, activationId))
            .rejects.toMatchObject({ code: 'runner_creator_launch_custody_unavailable' });
        expect(boundaries.stagedFiles.size).toBe(0);
    });
});
