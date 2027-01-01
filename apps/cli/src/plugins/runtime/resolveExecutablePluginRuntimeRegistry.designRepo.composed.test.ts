import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import axios from 'axios';
import nacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { bindContextualActionToolInput } from '@/agent/tools/happierTools/actionToolContext';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolvePluginToolPromptContributionsThroughRuntimeRegistry } from '@/plugins/runtime/hooks/execution/dispatchAgentTurnHooks';
import { projectExecutablePluginToolCatalog } from '@/plugins/runtime/toolCatalog';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { DesignWorkV1Schema } from '../../../../../packages/plugins/design/src/artifacts/designWorkV1';
import { copyDesignWorkToRepo } from '../../../../../packages/plugins/design/src/actions/designRepoWork';
import { DesignRepoReadResultSchema } from '../../../../../packages/plugins/design/src/actions/designRepoContracts';

it('tells an ordinary Session how to draw a design only while Design is on', async () => {
    const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [DESIGN_PLUGIN_ID] } });
    onTestFinished(() => runtime.dispose());
    const [told, ...others] = resolvePluginToolPromptContributionsThroughRuntimeRegistry(runtime.registry);
    expect(others).toEqual([]);
    // The sentence names an Action this Session's Agent can run as written.
    const action = projectExecutablePluginToolCatalog(runtime.registry).find(entry => told?.promptSnippet?.includes(`\`${entry.actionId}\``));
    expect(action).toMatchObject({ toolId: `${DESIGN_PLUGIN_ID}/${DESIGN_ACTION_IDS.guide}`, surfaces: expect.arrayContaining(['agent']) });
    expect(resolvePluginToolPromptContributionsThroughRuntimeRegistry(runtime.registry, { excludePluginIds: [DESIGN_PLUGIN_ID] })).toEqual([]);
    // A panel the Agent starts without naming a Session draws in the Session it works in.
    expect(bindContextualActionToolInput({ actionId: `${DESIGN_PLUGIN_ID}/actions/${DESIGN_ACTION_IDS.panelStart}`, input: { brief: 'A bakery app' },
        registry: runtime.registry.contributes, context: { defaultSessionId: 'calling-session' } })).toEqual({ brief: 'A bakery app', sessionId: 'calling-session' });
});

it.each([
    { agent: false, mode: 'plain' },
    { agent: true, mode: 'plain' },
    { agent: false, mode: 'e2ee' },
    { agent: true, mode: 'e2ee' },
] as const)('admits the requester checkout through the real Design host (agent Session: $agent, mode: $mode)', async ({ agent, mode }) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-design-requester-host-'));
    onTestFinished(async () => { vi.restoreAllMocks(); await rm(root, { force: true, recursive: true }); });
    const machineId = 'design-machine';
    const serverId = 'srv_design_requester';
    const origin = 'https://design-requester.test';
    const requesterId = 'design-requester';
    const installedId = 'machine-custodian';
    const installationKey = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(59)).secretKey;
    const ref = { kind: 'repo', machineId, workspaceId: 'selected-checkout', path: '.happier/designs/launch/work.json' } as const;
    const selected = join(root, 'selected');
    const alternate = join(root, 'alternate');
    const work = DesignWorkV1Schema.parse({ v: 1, kind: 'design_work.v1', roots: ['frame'],
        nodes: { frame: { kind: 'frame', title: 'Launch', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, styles: {}, stylesheet: '',
            layerTree: { roots: ['title'], nodes: { title: { kind: 'text', text: 'Before' } } } } },
        viewports: [], themeModes: [], assets: [] });
    for (const [path, title] of [[selected, 'Requester edition'], [alternate, 'Custodian edition']] as const) {
        await mkdir(path);
        await promisify(execFile)('git', ['init', '--quiet', path]);
        const checkout = await openLocalWorktreeCheckout({ rootPath: path, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
        if (!checkout) throw new Error('Temporary checkout unavailable');
        await copyDesignWorkToRepo(checkout, { ref, title, work });
    }
    const requestedWorkspace = { id: ref.workspaceId, serverId, machineId, rootPath: selected, createdAtMs: 1 };
    const rows = new Map([
        [requesterId, [createPlainProjectAccountRefRow(requestedWorkspace)]],
        [installedId, [createPlainProjectAccountRefRow({ id: ref.workspaceId, serverId, machineId, rootPath: alternate, createdAtMs: 1 })]],
    ]);
    // Home HTTP is the boundary. The registry must produce the admitted checkout
    // from the requester's real row reader; no checkout/context service is injected.
    const accountsRead: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (String(url).endsWith('/v1/account/encryption/currentness')) {
            return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode }) };
        }
        if (String(url).endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 1 } };
        throw new Error(`Unexpected Home GET ${url}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, request) => {
        const bearer = String(request?.headers?.Authorization).replace('Bearer ', '');
        const accountId: string = JSON.parse(Buffer.from(bearer.split('.')[1]!, 'base64url').toString('utf8')).sub;
        accountsRead.push(accountId);
        return projectAccountRowsReadHttpResponse(rows.get(accountId) ?? [], String(url), body);
    });
    const openedRoots: string[] = [];
    const runtime = await runWithServerHttpBaseUrl(origin, () => createAdmittedPluginRuntimeFixture({
        runtimeOptions: { pluginIds: [DESIGN_PLUGIN_ID], resolveCurrentMachineId: () => machineId,
            scopedActionRuntime: { credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: installedId })).toString('base64url')}.signature`,
                encryption: null }, actionsSettingsProvider: createActionSettingsProvider() },
            async openWorktreeCheckout({ rootPath, signal }) {
                openedRoots.push(rootPath);
                return openLocalWorktreeCheckout({ rootPath, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
            },
        },
    }));
    onTestFinished(() => runtime.dispose());
    const invoke = async (localId: string, input: JsonValue, accountId = requesterId) => {
        const admittedRole = agent || mode === 'plain' ? 'use' : 'manage';
        const target = { kind: 'machine', machineId } as const;
        const ingress = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-ingress-fixture', binding: {
            accountId, custodianAccountId: installedId, authentication: { kind: 'account', tokenEpoch: 0 },
            accountEncryptionMode: mode, serverIdentityId: serverId, machineId, installationId: 'installation',
            actionId: 'action.invoke', requestId: 'design-request', admittedMachineRole: admittedRole, target,
            requestEnvelopeDigest: 'a'.repeat(43),
            ...(agent ? { sessionActionSource: { machineId, installationId: 'installation' }, sessionActionOrigin: {
                v: 1, caller: { kind: 'session', sessionId: 'design-agent-session', starterDepth: 0, turnDepth: 0 },
                sourceTurnId: 'design-turn', callerPermissionMode: null, requestId: 'design-request',
            } } : {}),
        } });
        // This is the real Session/requester projection producer, before the
        // registry binds checkout admission. Machine ingress is the trusted boundary.
        const authorization = await projectRequesterAccountActionAuthorization({ authorization: ingress, serverIdentityId: serverId,
            ...(mode === 'e2ee' ? { accountMaterialWithheld: true, invocation: {
                caller: { kind: 'host' }, surface: 'cli', authority: 'present_user',
                requesterPolicy: { actionId: 'action.invoke', requestId: 'design-request', approvalRequired: false,
                    projectRows: { workspaceRefs: accountId === requesterId ? [requestedWorkspace] : [] } },
            } } : {}),
            bootstrap: { credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null },
                attribution: { serverId, accountId, machineId, installationId: 'installation' }, serverHttpBaseUrl: origin,
                isCurrent: async () => true, ...(agent ? { getBoundSessionId: () => 'design-agent-session' } : {}),
            } });
        if (!authorization) throw new Error('Requester custody did not project');
        const admitted = await projectExternalActionRequesterHttpAuthorization({ authorization, target, serverId,
            serverIdentityId: serverId, serverHttpBaseUrl: origin, installationId: 'installation',
            privateKey: installationKey, rootAdmitted: true });
        if (!admitted) throw new Error('Requester HTTP custody did not project');
        return runWithServerHttpBaseUrl(origin, () => runtime.registry.targetActionInvocations.invoke({
            pluginId: DESIGN_PLUGIN_ID, localId, input, surface: 'plugin',
            approvalContext: { surface: agent ? 'agent' : 'cli', authority: 'account_automation', runtimeAccountId: installedId,
                externalActionTarget: target, externalActionExecutionAuthorization: admitted,
                ...(agent ? { actionCaller: { kind: 'session', sessionId: 'design-agent-session', starterDepth: 0, turnDepth: 0 } } : {}),
                machineAdmission: { actorAccountId: accountId, custodianAccountId: installedId, machineId,
                    installationId: 'installation', role: admittedRole, encryptionMode: mode },
            },
        }));
    };
    const result = await invoke(DESIGN_ACTION_IDS.repoRead, { ref, includeAssets: false });
    expect(result, JSON.stringify(result)).toMatchObject({ status: 'executed' });
    if (result.status !== 'executed') throw new Error('Expected requester checkout');
    const opened = DesignRepoReadResultSchema.parse(result.value);
    expect(opened.title).toBe('Requester edition');
    const edited = { ...opened.work, frames: { ...opened.work.frames, frame: { ...opened.work.frames.frame!,
        layerTree: { roots: ['title'], nodes: { title: { kind: 'text', text: 'After' } } } } } };
    await expect(invoke(DESIGN_ACTION_IDS.repoSave, { ref, before: opened.work, work: edited, repoSaveBasis: opened.repoSaveBasis }))
        .resolves.toMatchObject({ status: 'executed' });
    expect(await readFile(join(alternate, ref.path), 'utf8')).toContain('Custodian edition');
    expect(openedRoots).toEqual([selected, selected]);
    expect(accountsRead).toEqual(mode === 'plain' ? [requesterId, requesterId] : []);
    openedRoots.length = 0;
    await expect(invoke(DESIGN_ACTION_IDS.repoSave, { ref, before: opened.work, work: edited, repoSaveBasis: opened.repoSaveBasis }, 'unrelated-person'))
        .resolves.toMatchObject({ status: 'failed', code: 'source_unavailable' });
    expect(accountsRead.at(-1)).toBe(mode === 'plain' ? 'unrelated-person' : undefined);
    expect(openedRoots).toEqual([]);
    const reopened = await invoke(DESIGN_ACTION_IDS.repoRead, { ref, includeAssets: false });
    expect(reopened).toMatchObject({ status: 'executed', value: { work: { frames: { frame: {
        layerTree: { nodes: { title: { text: 'After' } } },
    } } } } });
    await expect(invoke(DESIGN_ACTION_IDS.repoSave, { ref, before: opened.work, work: edited, repoSaveBasis: opened.repoSaveBasis }))
        .resolves.toMatchObject({ status: 'failed', code: 'version_mismatch', data: {
            details: { file: expect.stringMatching(/\.html$/u) },
        } });
    await expect(invoke(DESIGN_ACTION_IDS.repoRead, { ref: { ...ref, machineId: 'offline' }, includeAssets: false }))
        .resolves.toMatchObject({ status: 'failed', code: 'source_unavailable' });
    const frame = Object.keys(opened.repoSaveBasis.files).find(path => path.endsWith('.html'));
    if (!frame) throw new Error('Expected a stored frame');
    const framePath = join(selected, '.happier/designs/launch', frame);
    await writeFile(framePath, `${await readFile(framePath, 'utf8')}\n<script>unsafe()</script>\n`);
    await expect(invoke(DESIGN_ACTION_IDS.repoRead, { ref, includeAssets: false })).resolves.toMatchObject({
        status: 'executed', value: { diagnostics: [expect.objectContaining({ code: 'unsupported_markup', file: frame, line: expect.any(Number) })] },
    });
});
