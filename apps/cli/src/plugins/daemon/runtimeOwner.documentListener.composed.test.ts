import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

import { createPackedTestConnectedAccountsRuntime } from './packedTestConnectedAccounts';
import { createDaemonPluginRuntimeOwner } from './runtimeOwner';

it('opens a private document route for the admitted requester at boot and after registry replacement', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-daemon-document-listener-'));
    const happyHomeDir = join(root, 'home');
    const pluginRoot = join(root, 'plugin');
    const pluginId = 'acme.document-listener';
    const accountId = 'present-requester';
    const launchUrl = 'https://document.test/private-route';
    const controller = createPluginReloadController({ happyHomeDir });
    const requesterAccount = createInvocationSavedSecretOperationContextV1({
        credentials: { token: 'test-requester', encryption: null },
        serverHttpBaseUrl: 'https://home.test', snapshot: null, isCurrent: async () => true,
    });
    const routeRequests: Readonly<{ requesterAccountId: string; port: number; signal: AbortSignal }>[] = [];
    const runtimeInput = {
        happyHomeDir, staleCandidateCleanup: 'disabled' as const, reloadController: controller,
        connectedAccounts: createPackedTestConnectedAccountsRuntime({ happyHomeDir, pluginId }).owner,
        async publishDocumentListener(request: typeof routeRequests[number]) {
            routeRequests.push(request);
            return { url: launchUrl, expiresAt: 12345, signal: request.signal, async close() {} };
        },
    };
    const owner = createDaemonPluginRuntimeOwner(runtimeInput);
    try {
        await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
        await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify(createPluginManifestV2Fixture({
            id: pluginId, activation: { events: [{ kind: 'startup' }] },
            contributes: { actions: [{
                id: 'open', title: 'Open document', scopes: ['global'], surfaces: ['ui'], placementBindings: [],
                dangerLevel: 'safe', execution: { target: 'daemon' },
                operation: { version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'current' } },
                resultSchema: { type: 'object', properties: { launch: { type: 'string' }, closed: { type: 'boolean' } }, additionalProperties: false },
            }] },
        })));
        await writeFile(join(pluginRoot, 'daemon.mjs'), `export function activate(api) {
            api.actions.register('open', async (_input, context) => {
                if (!context.operation?.documentListener) throw new Error('Document listener unavailable');
                const route = await context.operation.documentListener.publish({ port: 4321 });
                context.operation.accept({ launch: route.url });
                return { closed: true };
            });
        }`);
        await seedCurrentLocalPathPluginFixture({ happyHomeDir, pluginRoot, pluginId, manifestVersion: '1.0.0', devWatch: false });
        await owner.initialize();

        const open = async () => {
            const registry = controller.getState().activeRegistry!;
            expect(registry.pluginDiagnosticsByPluginId[pluginId] ?? []).toEqual([]);
            const prepared = await registry.targetActionInvocations.prepare({
                pluginId, localId: 'open', input: {}, surface: 'ui', requesterAccount,
                approvalContext: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: accountId },
            });
            expect(prepared).toMatchObject({ kind: 'ready' });
            if (prepared.kind !== 'ready') throw new Error('The App could not open the fixture document');
            const initialReplies: unknown[] = [];
            const result = await prepared.run({
                operationAcceptance: {
                    operationId: 'open-document',
                    accept() { throw new Error('Expected the App private reply'); },
                    acceptInitialResult(project) { initialReplies.push(project()); },
                },
            });
            expect(result).toEqual({ status: 'executed', value: { closed: true } });
            expect(initialReplies).toEqual([{ launch: launchUrl }]);
            return registry;
        };

        const first = await open();
        expect(await owner.changeService.requestPluginChange({ kind: 'setUpdatePolicy', pluginId, policy: 'pinned' }))
            .toMatchObject({ kind: 'committed', pluginId });
        expect(await open()).not.toBe(first);
        expect(routeRequests).toEqual([
            { requesterAccountId: accountId, port: 4321, signal: expect.any(AbortSignal) },
            { requesterAccountId: accountId, port: 4321, signal: expect.any(AbortSignal) },
        ]);
        expect(routeRequests.every(request => request.signal.aborted)).toBe(true);
    } finally {
        await owner.changeService.shutdown();
        await controller.shutdown();
        await rm(root, { recursive: true, force: true });
    }
});
