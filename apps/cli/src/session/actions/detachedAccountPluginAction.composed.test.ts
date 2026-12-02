import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import fastify from 'fastify';
import { expect, it } from 'vitest';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { z } from 'zod';

import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { DESIGN_ACTION_IDS } from '../../../../../packages/plugins/design/src/actions/designActionIds';
import { PLUGIN_MANIFEST as designManifest } from '../../../../../packages/plugins/design/src/manifest';

import { createCliActionExecutor } from './createCliActionExecutor';
import { registerAccountHomeHttp } from './widgetApproval.testkit';

it('discovers and invokes an Account Action through a detached Agent tool under its exact Home and requester', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'detached-account-action-'));
    const app = fastify();
    const accountId = 'detached-account-owner';
    const serverId = 'detached-account-home';
    const serverHttpBaseUrl = 'http://detached-account-action.test';
    registerAccountHomeHttp(app, { accountId, serverId });
    const authored = await registerAuthoredAccountActionRelease(app, accountId);
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    try {
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const executor = createCliActionExecutor({ token, credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
            happyHomeDir, sessionId: 'detached-run', mode: 'plain', ctx: null, serverId, serverHttpBaseUrl,
            pluginActionExecutionOwner: 'current_process' });
        const invoke = (scope: { serverId: string; expectedAccountId: string }) => createActionToolExecutorBridge({
            surface: 'agent', resolveRuntimeRunId: () => 'detached-run',
            executor: { execute: (actionId, input, context) => executor.execute(actionId, input, { ...context, ...scope }) },
        }).executeActionByToolName('action_execute', {
            actionId: formatQualifiedPluginActionId({ pluginId: authored.pluginId, localId: 'echo' }),
            input: { key: 'independent-variant' },
        }, undefined);
        await expect(invoke({ serverId, expectedAccountId: accountId }))
            .resolves.toEqual({ ok: true, result: { key: 'independent-variant', surface: 'agent' } });
        await expect(invoke({ serverId, expectedAccountId: 'other-account' }))
            .resolves.toMatchObject({ ok: false });
        await expect(invoke({ serverId: 'other-home', expectedAccountId: accountId }))
            .resolves.toMatchObject({ ok: false });
    } finally {
        restore();
        await app.close();
        resetActiveAccountSettingsSnapshotForTests();
        await rm(happyHomeDir, { recursive: true, force: true });
    }
});

it('creates and edits a Design Work through the detached Agent catalog', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'detached-design-work-'));
    const app = fastify();
    const accountId = 'detached-design-owner';
    const serverId = 'detached-design-home';
    const serverHttpBaseUrl = 'http://detached-design-action.test';
    registerAccountHomeHttp(app, { accountId, serverId, settings: { actionsSettingsV1: {
        v: 1, actions: {}, approvalWaivedSurfaces: { 'artifact.create': ['plugin'], 'artifact.update': ['plugin'] },
    } } });
    const projectRoot = resolve(import.meta.dirname, '../../../../../packages/plugins/design');
    const authored = await registerAuthoredAccountActionRelease(app, accountId, {
        primary: { manifest: designManifest, projectRoot, entryPath: join(projectRoot, 'src/manifest.ts') },
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    try {
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const executor = createCliActionExecutor({ token, credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
            happyHomeDir, sessionId: 'detached-design-run', mode: 'plain', ctx: null, serverId, serverHttpBaseUrl,
            pluginActionExecutionOwner: 'current_process' });
        const bridge = createActionToolExecutorBridge({
            surface: 'agent', resolveRuntimeRunId: () => 'detached-design-run',
            executor: { execute: (actionId, input, context) => executor.execute(actionId, input, {
                ...context, serverId, expectedAccountId: accountId, bypassApprovals: true,
            }) },
        });
        const invoke = (localId: string, input: unknown) => bridge.executeActionByToolName('action_execute', {
            actionId: formatQualifiedPluginActionId({ pluginId: designManifest.id, localId }), input,
        }, undefined);
        const created = await invoke(DESIGN_ACTION_IDS.create, { title: 'Detached variant' });
        expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
        if (!created.ok) throw new Error(created.errorCode);
        const output = z.object({ artifactId: z.string() }).parse(created.result);
        const ref = { serverId, artifactId: output.artifactId };
        const stored = authored.artifacts.read(ref.artifactId);
        expect(stored).toMatchObject({ ownerAccountId: accountId, headerVersion: 1, bodyVersion: 1 });
        const edited = await invoke(DESIGN_ACTION_IDS.update, { ref,
            expectedRevision: { headerVersion: 1, bodyVersion: 1 }, title: 'Edited detached variant' });
        expect(edited, JSON.stringify(edited)).toMatchObject({ ok: true });
        const updated = authored.artifacts.read(ref.artifactId);
        expect(updated).toMatchObject({ headerVersion: 2, bodyVersion: 2 });
        expect(decodePlainArtifactStoredContent(updated!.header)).toMatchObject({
            kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Edited detached variant',
        });
    } finally {
        restore();
        await app.close();
        resetActiveAccountSettingsSnapshotForTests();
        await rm(happyHomeDir, { recursive: true, force: true });
    }
}, 60_000);
