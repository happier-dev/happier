import axios from 'axios';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { PROJECT_STARTER_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectStartersActionIdsV1';
import { ProjectStarterCreateInputV1Schema, ProjectStarterReceiptRetryV1Schema } from '@happier-dev/protocol/projects/starters/createV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { ProjectSourcesCreateInputV1Schema, ProjectSourcesCreateOutputV1Schema, ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { prepareProjectOpenReceiptPersistence } from '@/daemon/actionOperations/projectOpenReceiptPersistence';
import { executeConfiguredFilesystemEffect } from '@/rpc/handlers/fileSystem/filesystemEffectOperation';
import { createScmBackendRegistry } from '@/scm/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createCliProjectSourceActionDeps } from '@/session/actions/projectSourceActionDeps';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createGithubForgeHttpFixture } from '@/testkit/scm/githubForgeHttp';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { openProject } from '@/workspaces/activation/openProject';
import { createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { executeScmActionOperation } from './executeScmActionOperation';

it('retains the confirmed Starter continuation after losing the submitting process', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'starter-partial-receipt-'));
    const actionId = PROJECT_STARTER_CREATE_ACTION_ID_V1;
    const accountId = 'starter-owner';
    const serverId = 'srv_starter_receipt';
    const machineId = 'starter-builder';
    const requestId = 'starter-original-request';
    const installationId = 'starter-builder-installation';
    const serverHttpBaseUrl = 'https://home.example';
    await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: serverHttpBaseUrl });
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
    let sourceAvailable = false;
    let savedSource: Extract<ReturnType<typeof ProjectSourcesCreateOutputV1Schema.parse>, { ok: true }>['source'] | undefined;
    const projectRows: unknown[] = [];
    vi.spyOn(axios, 'post').mockImplementation(createProjectAccountRowsHttpBoundary(projectRows));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (!String(url).includes('/v1/machines/')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        return { status: 200, data: { machine: { id: machineId, active: true, installationId,
            metadataVersion: 1, daemonStateVersion: 0, daemonState: null, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            metadata: encodePlainMachineStoredContent({ host: machineId, platform: process.platform, homeDir: directory,
                happyCliVersion: 'test', happyHomeDir: directory }) } } };
    });
    const sourceRequest = vi.spyOn(axios, 'request').mockImplementation(async request => {
        if (request.method === 'GET') {
            expect(request.url).toBe(`${serverHttpBaseUrl}/v1/projects/sources/bakery-source?serverId=${serverId}`);
            return { status: 200, data: ProjectSourcesReadOutputV1Schema.parse({ ok: true, canManage: true, source: savedSource }) };
        }
        expect(request.url).toBe(`${serverHttpBaseUrl}/v1/projects/sources`);
        expect(request.method).toBe('POST');
        if (!sourceAvailable) return { status: 503, data: { ok: false, error: 'source_backend_unavailable' } };
        const { name, repository, defaultRef, audience } = ProjectSourcesCreateInputV1Schema.parse(request.data);
        const response = ProjectSourcesCreateOutputV1Schema.parse({ ok: true, canManage: true,
            source: { id: 'bakery-source', revision: 1, name, repository, defaultRef, audience,
                createdByAccountId: accountId, owner: { kind: 'account', accountId } } });
        if (!response.ok) throw new Error('Expected the Home fixture to create a Source');
        savedSource = response.source;
        return { status: 200, data: response };
    });
    try {
        const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const submit = (runtime: Awaited<ReturnType<typeof open>>, invocation: unknown = input,
            actionRequestId = requestId, caller = accountId) => {
            const executor = createActionExecutor({
                ...createUnavailableActionTransportDeps(),
                ...createCliProjectSourceActionDeps({
                    serverHttpBaseUrl,
                    admitAccount: (home, context) => home === serverId && context.runtimeAccountId === accountId
                        ? null : { ok: false, errorCode: 'source_access_denied', error: 'source_access_denied' },
                    resolveRequestHeaders: async () => ({}),
                }),
                runActionOperation: runtime.runActionOperation,
                prepareHostReviewedChildren: async request => {
                    const retry = ProjectStarterReceiptRetryV1Schema.safeParse(request.input).data;
                    if (!retry) return null;
                    return await runtime.prepareStarterReceiptRetry(retry, {}, request.context.runtimeAccountId)
                        ?? { ok: false, errorCode: 'action_operation_unavailable', error: 'action_operation_unavailable' };
                },
                projectsOpen: input => openProject(input, { serverId, serverHttpBaseUrl, machineId, accountId, registry,
                    readCredentials: async () => ({ token, encryption: null }) }, {
                    signal: new AbortController().signal, callerAuthority: 'present_user',
                    machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId,
                        installationId, role: 'manage', encryptionMode: 'plain' },
                    verifyMachineAdmissionCurrent: async () => true,
                }),
                filesystemActionExecute: ({ actionId, input }) => executeConfiguredFilesystemEffect({
                    workingDirectory: directory, accessPolicy: { kind: 'restrictedRoots', roots: [directory] },
                }, { actionId, input }),
                scmActionExecute: ({ actionId, input }) => executeScmActionOperation({ actionId, input, registry, workingDirectory: directory }),
            });
            return executor.execute(actionId, invocation, bindPresentUserActionConfirmationV1(actionId, invocation, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId, runtimeAccountId: caller, actionRequestId,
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

        sourceAvailable = true;
        const retry = { serverId, machineId, resumeOperationId: items[0]!.operationId };
        expect(await submit(reopened, retry, 'foreign-retry', 'other-account')).toMatchObject({
            ok: false, errorCode: 'action_operation_unavailable',
        });
        expect(sourceRequest).toHaveBeenCalledTimes(1);
        const continued = await submit(reopened, retry, 'visible-retry');
        expect(continued, JSON.stringify(continued)).toMatchObject({ ok: true, result: { kind: 'created', sourceId: 'bakery-source',
            sessionHandoff: { machineId, directory: checkout, initialMessage: input.description } } });
        expect(await submit(await open(), retry, 'visible-retry')).toEqual(continued);
        expect(repositoryCreates()).toHaveLength(1);
        expect(sourceRequest.mock.calls.filter(([request]) => request.method === 'POST')).toHaveLength(2);
        expect(projectRows.length).toBeGreaterThan(0);
        expect(await readdir(checkout)).toEqual(['.git']);
    } finally {
        vi.restoreAllMocks();
        await rm(directory, { recursive: true, force: true });
    }
});
