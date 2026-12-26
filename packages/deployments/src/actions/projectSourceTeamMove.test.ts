import { expect, it } from 'vitest';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { AccountApiTokenSummaryV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createDeploymentEnvironmentDetailV1 } from '../testing/v1.js';
import { createProjectSourceTeamMovePreparationV1, selectProjectSourceTeamMoveApiTokensV1 } from './projectSourceTeamMove.js';

const homeRefusal = {
    ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied', effectAttempted: false,
    failureCause: { phase: 'requester.home_read', errorClass: 'HttpStatusError',
        errorCode: 'credential_scope_denied', httpStatus: 403 },
} as const;

it('preserves the typed Home refusal when preparing reviewed Source move children', async () => {
    const unexpectedRead = async (): Promise<never> => { throw new Error('Read after Source refusal'); };
    const preparation = createProjectSourceTeamMovePreparationV1({
        accountId: 'account', credentialAuthorityKind: 'account', assertCurrent: () => {},
    }, {
        projectSourcesRead: async () => { throw createActionExecuteFailureError(homeRefusal); },
        deploymentAction: unexpectedRead, workflowAction: unexpectedRead, machineAccessAction: unexpectedRead,
        readDefaults: unexpectedRead, readArtifactContents: unexpectedRead, readApiTokens: unexpectedRead,
        isSameHome: (left, right) => left === right,
    });
    expect(await preparation.prepareHostReviewedChildren({
        actionId: PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1,
        input: { serverId: 'home', sourceId: 'source', teamId: 'team', expectedRevision: 2, requestKey: 'source-move', clientId: 'answering-app' },
        context: {},
    })).toEqual(homeRefusal);
});

it.each([
    {
        name: 'missing',
        opened: { status: 'fulfilled', value: null },
        expected: {
            ok: false, errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable',
            failureCause: {
                phase: 'deployment.artifact.missing', errorCode: 'deployment_content_unavailable', errorClass: 'TypeError', httpStatus: null,
            },
        },
    },
    {
        name: 'refused by the Home',
        opened: { status: 'rejected', reason: createActionExecuteFailureError(homeRefusal) },
        expected: homeRefusal,
    },
] as const)('keeps the typed cause when the Environment Artifact for a Source move is $name', async ({ opened, expected }) => {
    const accountId = 'account';
    const input = { serverId: 'home', sourceId: 'source', teamId: 'team', expectedRevision: 2, requestKey: 'source-move' };
    const environment = createDeploymentEnvironmentHeaderV1({ serverId: input.serverId, projectSourceId: input.sourceId });
    const unexpectedRead = async (): Promise<never> => { throw new Error('Read after Environment refusal'); };
    const preparation = createProjectSourceTeamMovePreparationV1({
        accountId, credentialAuthorityKind: 'account', assertCurrent: () => {},
    }, {
        projectSourcesRead: async () => ProjectSourcesReadOutputV1Schema.parse({
            ok: true, canManage: true, source: {
                id: input.sourceId, revision: input.expectedRevision, name: 'Source',
                owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId,
            },
        }),
        deploymentAction: async (actionId) => {
            if (actionId === 'deployments.environments.list') return { ok: true, items: [environment], nextCursor: null };
            if (actionId === 'deployments.environments.get') return {
                ok: true, environment, targetLinks: [], retainedTargetLinkCleanupCompleteIds: [],
            };
            if (actionId === 'deployments.domains.list') return { ok: true, environmentId: environment.id, revision: environment.revision, domains: [], nextCursor: null };
            if (actionId === 'deployments.receipts.list') return { ok: true, items: [], nextCursor: null };
            return unexpectedRead();
        },
        workflowAction: unexpectedRead, machineAccessAction: unexpectedRead, readApiTokens: unexpectedRead,
        readDefaults: async () => ({
            ok: true, projectSourceId: input.sourceId, sourceRevision: input.expectedRevision, revision: 0, content: null,
        }),
        readArtifactContents: async (ids) => ids.map(() => opened),
        isSameHome: (left, right) => left === right,
    });
    expect(await preparation.prepareHostReviewedChildren({
        actionId: PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1, input, context: {},
    })).toEqual(expected);
});

it('refuses a foreign Environment receipt before reading Artifacts for Source Move', async () => {
    const accountId = 'account';
    const input = { serverId: 'home', sourceId: 'source', teamId: 'team', expectedRevision: 2, requestKey: 'source-move' };
    const environment = createDeploymentEnvironmentHeaderV1({ serverId: input.serverId, projectSourceId: input.sourceId });
    const unexpectedRead = async (): Promise<never> => { throw new Error('Read after history refusal'); };
    const preparation = createProjectSourceTeamMovePreparationV1({
        accountId, credentialAuthorityKind: 'account', assertCurrent: () => {},
    }, {
        projectSourcesRead: async () => ProjectSourcesReadOutputV1Schema.parse({
            ok: true, canManage: true, source: {
                id: input.sourceId, revision: input.expectedRevision, name: 'Source',
                owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId,
            },
        }),
        deploymentAction: async actionId => {
            if (actionId === 'deployments.environments.list') return { ok: true, items: [environment], nextCursor: null };
            if (actionId === 'deployments.environments.get') return {
                ok: true, environment, targetLinks: [], retainedTargetLinkCleanupCompleteIds: [],
            };
            if (actionId === 'deployments.domains.list') return { ok: true, environmentId: environment.id, revision: environment.revision, domains: [], nextCursor: null };
            if (actionId === 'deployments.receipts.list') return { ok: true, items: [
                createDeploymentReceiptHeaderV1({ environmentId: environment.id }),
                createDeploymentReceiptHeaderV1({ id: 'foreign-receipt', environmentId: 'foreign-environment' }),
            ], nextCursor: null };
            return unexpectedRead();
        },
        workflowAction: unexpectedRead, machineAccessAction: unexpectedRead, readApiTokens: unexpectedRead,
        readDefaults: unexpectedRead, readArtifactContents: unexpectedRead, isSameHome: (left, right) => left === right,
    });
    expect(await preparation.prepareHostReviewedChildren({
        actionId: PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1, input, context: {},
    })).toMatchObject({ ok: false, errorCode: 'deployment_invalid' });
});

const workflowRefusal = { ...homeRefusal, errorCode: 'run_access_denied', error: 'Workflow reads are denied' } as const;

it.each([
    { name: 'Machine access', readMachines: true, workflowResponse: null, expected: homeRefusal },
    { name: 'Workflows', readMachines: false, workflowResponse: workflowRefusal, expected: workflowRefusal },
    {
        name: 'unavailable Workflows', readMachines: false, workflowResponse: null,
        expected: { ok: false, errorCode: 'source_unavailable', error: 'source_unavailable' },
    },
] as const)('reports the $name inventory refusal during Source Move review', async ({ readMachines, workflowResponse, expected }) => {
    const accountId = 'account';
    const input = { serverId: 'home', sourceId: 'source', teamId: 'team', expectedRevision: 2, requestKey: 'source-move' };
    const environment = createDeploymentEnvironmentHeaderV1({ serverId: input.serverId, projectSourceId: input.sourceId,
        ...(!readMachines ? { deletedAtMs: 2000 } : {}) });
    const { content } = createDeploymentEnvironmentDetailV1({ environment });
    const artifact = {
        artifactId: environment.contentArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' }, body: JSON.stringify(content),
    };
    const unexpectedRead = async (): Promise<never> => { throw new Error('Read after inventory refusal'); };
    const preparation = createProjectSourceTeamMovePreparationV1({
        accountId, credentialAuthorityKind: 'account', assertCurrent: () => {},
    }, {
        projectSourcesRead: async () => ProjectSourcesReadOutputV1Schema.parse({
            ok: true, canManage: true, source: {
                id: input.sourceId, revision: input.expectedRevision, name: 'Source',
                owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId,
            },
        }),
        deploymentAction: async (actionId) => {
            if (actionId === 'deployments.environments.list') return { ok: true, items: [environment], nextCursor: null };
            if (actionId === 'deployments.environments.get') return {
                ok: true, environment, targetLinks: [], retainedTargetLinkCleanupCompleteIds: [],
            };
            if (actionId === 'deployments.domains.list') return { ok: true, environmentId: environment.id, revision: environment.revision, domains: [], nextCursor: null };
            if (actionId === 'deployments.receipts.list') return { ok: true, items: [], nextCursor: null };
            return unexpectedRead();
        },
        machineAccessAction: readMachines ? async () => homeRefusal : unexpectedRead,
        workflowAction: readMachines ? unexpectedRead : async () => workflowResponse,
        readApiTokens: async () => [],
        readDefaults: async () => ({
            ok: true, projectSourceId: input.sourceId, sourceRevision: input.expectedRevision, revision: 0, content: null,
        }),
        readArtifactContents: async ids => ids.map(() => ({ status: 'fulfilled', value: artifact })),
        isSameHome: (left, right) => left === right,
    });
    expect(await preparation.prepareHostReviewedChildren({
        actionId: PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1, input, context: {},
    })).toEqual(expected);
});

it('overlaps environments.get, receipts.list page-1, and readDefaults in one round-trip stage', async () => {
    const accountId = 'account';
    const input = { serverId: 'home', sourceId: 'source', teamId: 'team', expectedRevision: 2, requestKey: 'source-move' };
    const environment = createDeploymentEnvironmentHeaderV1({ serverId: input.serverId, projectSourceId: input.sourceId, deletedAtMs: 2000 });
    const { content } = createDeploymentEnvironmentDetailV1({ environment });
    const artifact = {
        artifactId: environment.contentArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' }, body: JSON.stringify(content),
    };
    const pending = new Map<string, () => void>();
    let released = false;
    let signalFirst!: () => void;
    const firstStarted = new Promise<void>(resolve => { signalFirst = resolve; });
    const gate = async (label: string) => {
        if (!released) await new Promise<void>(resolve => {
            pending.set(label, resolve);
            signalFirst();
        });
    };
    const preparation = createProjectSourceTeamMovePreparationV1({
        accountId, credentialAuthorityKind: 'account', assertCurrent: () => {},
    }, {
        projectSourcesRead: async () => ProjectSourcesReadOutputV1Schema.parse({
            ok: true, canManage: true, source: {
                id: input.sourceId, revision: input.expectedRevision, name: 'Source',
                owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId,
            },
        }),
        deploymentAction: async (actionId) => {
            if (actionId === 'deployments.environments.list') return { ok: true, items: [environment], nextCursor: null };
            if (actionId === 'deployments.environments.get') {
                await gate('environments.get');
                return { ok: true, environment, targetLinks: [], retainedTargetLinkCleanupCompleteIds: [] };
            }
            if (actionId === 'deployments.domains.list') return { ok: true, environmentId: environment.id, revision: environment.revision, domains: [], nextCursor: null };
            if (actionId === 'deployments.receipts.list') {
                await gate('receipts.list');
                return { ok: true, items: [], nextCursor: null };
            }
            throw new Error(`Unexpected deployment action: ${actionId}`);
        },
        readDefaults: async () => {
            await gate('readDefaults');
            return { ok: true, projectSourceId: input.sourceId, sourceRevision: input.expectedRevision, revision: 0, content: null };
        },
        readArtifactContents: async ids => ids.map(() => ({ status: 'fulfilled', value: artifact })),
        machineAccessAction: async () => { throw new Error('Unexpected machineAccessAction'); },
        workflowAction: async () => ({ sets: [] }),
        readApiTokens: async () => [],
        isSameHome: (left, right) => left === right,
    });
    const resultPromise = preparation.prepareHostReviewedChildren({
        actionId: PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1, input, context: {},
    });
    await firstStarted;
    await Promise.resolve();
    const firstStage = [...pending.keys()].sort();
    released = true;
    for (const release of pending.values()) release();
    const result = await resultPromise;
    expect(result).toMatchObject({ children: expect.any(Array) });
    expect(firstStage).toEqual(['environments.get', 'readDefaults', 'receipts.list']);
});

it('admits a post-flip re-run when the target Team already owns the Source and requester administers that Team, and plans CI token create+revoke without repeating source-owner', async () => {
    const accountId = 'account';
    const input = { serverId: 'home', sourceId: 'source', teamId: 'team', expectedRevision: 3, requestKey: 'source-move-rerun' };
    const environment = createDeploymentEnvironmentHeaderV1({ serverId: input.serverId, projectSourceId: input.sourceId, deletedAtMs: 2000 });
    const { content } = createDeploymentEnvironmentDetailV1({ environment });
    const artifact = {
        artifactId: environment.contentArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' }, body: JSON.stringify(content),
    };
    const makeToken = (tokenId: string, hasUnattendedTeamAccess: boolean) => AccountApiTokenSummaryV1Schema.parse({
        tokenId,
        label: projectPrivateLabelForRecipientV1({
            recipientAccountId: accountId,
            stored: sealPrivateLabelV1({ mode: 'plain', binding: { entity: 'account_api_token', field: 'label', id: tokenId }, value: 'CI deploy' }),
        }),
        displayPrefix: `hap_v1_${tokenId.slice(0, 8)}`,
        createdAt: '2026-08-22T12:00:00.000Z', lastUsedAt: null, expiresAt: null,
        hasEncryptionAccess: false, hasUnattendedTeamAccess, grant: API_TOKEN_FULL_GRANT_V1,
        parentTokenId: null, activeChildCount: 0, embedConfig: null,
    });
    const personalToken = makeToken('dd03e74b-4aae-4a0a-81ee-1c23ddc4525d', false);
    const alreadyTeamToken = makeToken('ee03e74b-4aae-4a0a-81ee-1c23ddc4525d', true);
    expect(selectProjectSourceTeamMoveApiTokensV1([personalToken, alreadyTeamToken], [environment.id]))
        .toEqual([personalToken]);

    const preparation = createProjectSourceTeamMovePreparationV1({
        accountId, credentialAuthorityKind: 'account', assertCurrent: () => {},
    }, {
        projectSourcesRead: async () => ProjectSourcesReadOutputV1Schema.parse({
            ok: true, canManage: true, canManageOwner: true, canManageSessionDefaults: true, source: {
                id: input.sourceId, revision: input.expectedRevision, name: 'Source',
                owner: { kind: 'team', teamId: input.teamId },
                audience: [{ principal: { kind: 'account', accountId }, level: 'view' }],
                createdByAccountId: accountId,
            },
        }),
        deploymentAction: async actionId => {
            if (actionId === 'deployments.environments.list') return { ok: true, items: [environment], nextCursor: null };
            if (actionId === 'deployments.environments.get') return {
                ok: true, environment, targetLinks: [], retainedTargetLinkCleanupCompleteIds: [],
            };
            if (actionId === 'deployments.domains.list') return { ok: true, environmentId: environment.id, revision: environment.revision, domains: [], nextCursor: null };
            if (actionId === 'deployments.receipts.list') return { ok: true, items: [], nextCursor: null };
            throw new Error(`Unexpected deployment action: ${actionId}`);
        },
        readDefaults: async () => ({
            ok: true, projectSourceId: input.sourceId, sourceRevision: input.expectedRevision, revision: 0, content: null,
        }),
        readArtifactContents: async ids => ids.map(() => ({ status: 'fulfilled', value: artifact })),
        machineAccessAction: async () => { throw new Error('Unexpected machineAccessAction'); },
        workflowAction: async () => ({ sets: [] }),
        readApiTokens: async () => [personalToken],
        isSameHome: (left, right) => left === right,
    });
    const plan = await preparation.prepareHostReviewedChildren({
        actionId: PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1, input, context: {},
    });
    expect(plan).toMatchObject({ children: expect.any(Array) });
    if (!plan || !('children' in plan)) throw new Error('Expected child plan');
    expect(plan.children.some(child => child.role === 'source-owner')).toBe(false);
    expect(plan.children.some(child => child.action === 'account.apiTokens.update')).toBe(false);
    expect(plan.children).toEqual(expect.arrayContaining([
        { action: 'account.apiTokens.create', role: `token-create:${personalToken.tokenId}` },
        { action: 'account.apiTokens.revoke', role: `token-revoke:${personalToken.tokenId}`, input: { tokenId: personalToken.tokenId } },
        { action: 'projects.sources.update', role: 'withdraw-source-audience' },
    ]));
});

it.each([
    { label: 'target Team without Team admin authority', teamId: 'team', canManageOwner: false, canManageSessionDefaults: false },
    { label: 'target Team with session-defaults authority only (not Team owner admin)', teamId: 'team', canManageOwner: false, canManageSessionDefaults: true },
    { label: 'a different Team', teamId: 'other-team', canManageOwner: true, canManageSessionDefaults: true },
] as const)('refuses a Source owned by $label', async ({ teamId, canManageOwner, canManageSessionDefaults }) => {
    const accountId = 'account';
    const unexpectedRead = async (): Promise<never> => { throw new Error('Read after owner refusal'); };
    const preparation = createProjectSourceTeamMovePreparationV1({
        accountId, credentialAuthorityKind: 'account', assertCurrent: () => {},
    }, {
        projectSourcesRead: async () => ProjectSourcesReadOutputV1Schema.parse({
            ok: true, canManage: true, canManageOwner, canManageSessionDefaults, source: {
                id: 'source', revision: 3, name: 'Source',
                owner: { kind: 'team', teamId }, audience: [], createdByAccountId: accountId,
            },
        }),
        deploymentAction: unexpectedRead, workflowAction: unexpectedRead, machineAccessAction: unexpectedRead,
        readDefaults: unexpectedRead, readArtifactContents: unexpectedRead, readApiTokens: unexpectedRead,
        isSameHome: (left, right) => left === right,
    });
    expect(await preparation.prepareHostReviewedChildren({
        actionId: PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1,
        input: { serverId: 'home', sourceId: 'source', teamId: 'team', expectedRevision: 3, requestKey: 'source-move-refused' },
        context: {},
    })).toEqual({ ok: false, errorCode: 'source_access_denied', error: 'source_access_denied' });
});
