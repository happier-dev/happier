import axios from 'axios';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { PROJECT_STARTER_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectStartersActionIdsV1';
import { ProjectStarterCreateInputV1Schema } from '@happier-dev/protocol/projects/starters/createV1';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { prepareProjectOpenReceiptPersistence } from '@/daemon/actionOperations/projectOpenReceiptPersistence';
import { executeConfiguredFilesystemEffect } from '@/rpc/handlers/fileSystem/filesystemEffectOperation';
import { createScmBackendRegistry } from '@/scm/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createCliProjectSourceActionDeps } from '@/session/actions/projectSourceActionDeps';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createGithubForgeHttpFixture } from '@/testkit/scm/githubForgeHttp';
import { executeScmActionOperation } from './executeScmActionOperation';

it('retains the confirmed Starter continuation after losing the submitting process', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'starter-partial-receipt-'));
    const actionId = PROJECT_STARTER_CREATE_ACTION_ID_V1;
    const accountId = 'starter-owner';
    const serverId = 'srv_starter_receipt';
    const machineId = 'starter-builder';
    const requestId = 'starter-original-request';
    const input = ProjectStarterCreateInputV1Schema.parse({
        serverId, machineId, requestKey: 'save-starter-source', source: { kind: 'scratch' },
        description: 'Build a bakery site', destinationParentPath: directory, destinationDirectoryName: 'bakery',
        repository: { providerKind: 'github', owner: 'starter-owner', name: 'bakery', visibility: 'private' },
    });
    const cloneUrl = 'https://github.com/starter-owner/bakery.git';
    const forge = createGithubForgeHttpFixture({ nameWithOwner: 'starter-owner/bakery', cloneUrl, repositoryExists: false });
    const registration = createGitScmBackendRuntimeRegistration();
    if (!registration.runtime) throw new Error('Git runtime missing');
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
        definition: { id: registration.id, kind: 'git' },
        qualifiedId: `happier.scm.backend.git/${registration.id}`, executableDefinition: registration.runtime,
        registration, hostingProviderRuntimeServices: { resolveScmHostingProviderRegistry: async () => forge.hosting },
    })]);
    const open = async () => createHostActionOperationRuntime({
        serverId, machineId, resolveAccountId: async () => accountId,
        projectOpenReceiptPersistence: await prepareProjectOpenReceiptPersistence({
            directory: join(directory, 'action-receipts'), keyPath: join(directory, 'receipt-key'), accountId, machineId,
        }),
    });
    // The Forge and Home HTTP are the outside services. Checkout, reviewed Action dispatch,
    // Source HTTP carrier, and the operation runtime/storage exercise their actual owners.
    const sourceRequest = vi.spyOn(axios, 'request').mockImplementation(async request => {
        expect(request.url).toBe('https://home.example/v1/projects/sources');
        expect(request.method).toBe('POST');
        return { status: 503, data: { ok: false, error: 'source_backend_unavailable' } };
    });
    try {
        const submit = (runtime: Awaited<ReturnType<typeof open>>) => {
            const executor = createActionExecutor({
                ...createUnavailableActionTransportDeps(),
                ...createCliProjectSourceActionDeps({
                    serverHttpBaseUrl: 'https://home.example',
                    admitAccount: (home, context) => home === serverId && context.runtimeAccountId === accountId
                        ? null : { ok: false, errorCode: 'source_access_denied', error: 'source_access_denied' },
                    resolveRequestHeaders: async () => ({}),
                }),
                serverId, machineId, runActionOperation: runtime.runActionOperation,
                filesystemActionExecute: ({ actionId, input }) => executeConfiguredFilesystemEffect({
                    workingDirectory: directory, accessPolicy: { kind: 'restrictedRoots', roots: [directory] },
                }, { actionId, input }),
                scmActionExecute: ({ actionId, input }) => executeScmActionOperation({ actionId, input, registry, workingDirectory: directory }),
            });
            return executor.execute(actionId, input, bindPresentUserActionConfirmationV1(actionId, input, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId, runtimeAccountId: accountId, actionRequestId: requestId,
                actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
            }));
        };
        const beforeClose = await submit(await open());
        const checkout = join(directory, 'bakery');
        expect(beforeClose).toMatchObject({ ok: true, result: { kind: 'partial', phase: 'source',
            code: 'source_backend_unavailable', resume: { directory: checkout, repositoryUrl: 'https://github.com/starter-owner/bakery' } } });
        expect(await readdir(checkout)).toEqual(['.git']);
        expect(forge.repositoryCreated()).toBe(true);
        const repositoryCreates = () => forge.httpRequests.filter(request => request.method === 'POST' && request.path === '/user/repos');
        expect(repositoryCreates()).toHaveLength(1);

        const reopened = await open();
        const { items } = await reopened.handlers.listV2({ requestIdentity: { actionId, requestId } });
        expect(items).toHaveLength(1);
        expect(await reopened.handlers.getV2({ operationId: items[0]!.operationId })).toMatchObject({
            kind: 'found', operation: { scope: { accountId, machineId }, result: beforeClose.ok ? beforeClose.result : undefined },
        });
        expect(reopened.store.get({ accountId: 'other-account', machineId }, items[0]!.operationId)).toBeNull();

        // A retransmitted original request uses the settled receipt even if its first reply was lost.
        expect(await submit(reopened)).toEqual(beforeClose);
        expect(repositoryCreates()).toHaveLength(1);
        expect(sourceRequest).toHaveBeenCalledTimes(1);
    } finally {
        vi.restoreAllMocks();
        await rm(directory, { recursive: true, force: true });
    }
});
