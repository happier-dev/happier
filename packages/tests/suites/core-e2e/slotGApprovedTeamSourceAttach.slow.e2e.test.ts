import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ActionApprovalRequestCreatedResultSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestPublicSettlementSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { accountApiTokenLabelBindingV1, formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { TeamMembershipV1Schema } from '@happier-dev/protocol/teams/membership';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { ProjectManifestV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import tweetnacl from 'tweetnacl';

import { createAccountServerActionDeps } from '../../../../apps/cli/src/api/accountServerActionDeps';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { connect } from '../../../sdk/src/index';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createRunDirs } from '../../src/testkit/runDir';

type TestAccount = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
const testDir = createRunDirs({ runLabel: 'core' }).testDir(`approved-team-source-attach-${randomUUID()}`);
let home: ProjectDaemonFixture;

beforeAll(async () => {
    home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', observeActionRequests: true,
        advertiseRequestObservationEndpoint: true, personActionSurface: 'coreAction' });
}, 0);
afterAll(async () => { await home?.stop(); }, 0);

function value(result: ActionExecuteResult) {
    if (!result.ok) throw new Error(`Action refused (${result.errorCode})`);
    return result.result;
}

function readSource(payload: unknown) {
    const result = ProjectSourcesReadOutputV1Schema.parse(payload);
    if (!result.ok) throw new Error(`Source refused (${result.error})`);
    return result;
}

async function mintWrappedRequesterToken(account: TestAccount, accountId: string) {
    const tokenId = randomUUID();
    const endpoint = home.actionServerApiUrl;
    const contentRoot = deriveAccountContentRootV2(account.auth.accountSigningSeed);
    const wrappingSecret = randomBytes(32);
    try {
        const contentPrivateKey = account.auth.accountMachineKey;
        const recipient = await deriveAccountXWingDraft11PublicKey(contentRoot);
        const context = { accountId, serverIdentityId: home.serverId,
            contentPublicKey: encodeBase64(tweetnacl.box.keyPair.fromSecretKey(contentPrivateKey).publicKey),
            accountXWingPublicKey: encodeBase64(recipient, 'base64url') };
        const [label, access] = await Promise.all([
            prepareCliPrivateLabel({ endpoint, token: account.auth.token, accountId, accountMode: 'e2ee', homeId: home.serverId,
                recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, readXWingPublicKey: async () => recipient,
                binding: accountApiTokenLabelBindingV1(tokenId), value: 'Approved Source test' }),
            wrapApiTokenEncryptionAccessV2({ context: { ...context, tokenId }, wrappingSecret, contentPrivateKey, contentRoot, randomBytes }),
        ]);
        const issued = await createAccountServerActionDeps({ token: account.auth.token, serverId: home.serverId,
            serverHttpBaseUrl: endpoint }).reissueDirectAccountApiToken({ tokenId, label, encryption: { access } });
        if ('ok' in issued) throw new Error(`Fixture credential refused (${issued.errorCode})`);
        return { tokenId, token: formatAccountApiTokenCredentialV1({ ...context, bearer: issued.token,
            wrappingSecret: encodeBase64(wrappingSecret, 'base64url') }) };
    } finally {
        contentRoot.fill(0);
        wrappingSecret.fill(0);
    }
}

it('commits an approved member’s Setup attachment to a Team Source using their own Account material', async () => {
    const owner = await home.createAccount('source-team-owner');
    await home.claimHomeOwner(owner);
    const member = await home.createAccount('source-team-admin-member');
    const ownerAccountId = readAccountIdFromToken(owner.auth.token);
    const memberAccountId = readAccountIdFromToken(member.auth.token);
    if (!ownerAccountId || !memberAccountId) throw new Error('Missing fixture Account id');
    expect(memberAccountId).not.toBe(ownerAccountId);
    const team = TeamSummaryV1Schema.parse(value(await owner.executeAsPerson('teams.create', { v: 1,
        name: 'Source attachment Team', initialOwnerAccountId: ownerAccountId, requestKey: randomUUID() })));
    const membership = TeamMembershipV1Schema.parse(value(await owner.executeAsPerson('teams.members.add', { v: 1,
        teamId: team.id, accountId: memberAccountId, role: 'admin', historyAccess: 'all_existing' })));
    expect(membership).toMatchObject({ accountId: memberAccountId, role: 'admin', status: 'active' });
    const created = readSource(value(await owner.executeAsPerson('projects.sources.create', {
        serverId: home.serverId, requestKey: randomUUID(), name: 'Team Source attachment', owner: { kind: 'team', teamId: team.id },
    }))).source;
    const address = { serverId: home.serverId, sourceId: created.id };
    const current = readSource(value(await member.executeAsPerson('projects.sources.read', address)));
    expect(current).toMatchObject({ canManage: true, source: { revision: created.revision } });
    expect(current.source.attachments ?? []).toHaveLength(0);

    const machine = await home.enrollDaemon(member);
    const manifest = ProjectManifestV1Schema.parse({ version: 1,
        environmentVariables: [{ name: 'PC_APPROVED_SOURCE_VALUE', kind: 'config', required: true }] });
    const setup = ArtifactActionOutputSchemasV1['artifact.create'].parse(value(await member.executeAsPerson('artifact.create', {
        artifactId: randomUUID(), header: { title: 'Member Setup document', kind: 'project_setup.v1' },
        body: JSON.stringify({ kind: 'project_setup.v1', manifest }),
    })));
    const localRead = ArtifactActionOutputSchemasV1['artifact.get'].parse(value(await member.executeAsPerson('artifact.get', { artifactId: setup.artifactId })));
    expect(localRead.artifact).toMatchObject({ artifactId: setup.artifactId, revision: setup.revision });
    const { token, tokenId } = await mintWrappedRequesterToken(member, memberAccountId);
    const client = connect({ endpoint: home.actionServerApiUrl, token });
    try {
        const ref = { kind: 'doc' as const, artifactId: setup.artifactId, serverId: home.serverId };
        const attachment = { purpose: 'setup' as const, ref, contentRevision: setup.revision };
        const submitted = await client.actions.execute('projects.sources.update', {
            ...address, expectedRevision: created.revision, patch: { attachment: { kind: 'attach', attachment } },
        }, { target: { kind: 'machine', machineId: machine.target.machineId } });
        const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(submitted);
        expect(readSource(value(await member.executeAsPerson('projects.sources.read', address))).source.revision).toBe(created.revision);
        await expect(owner.executeAsPerson('approval.request.decide', { artifactId, decision: 'approve' })).resolves.toMatchObject({ ok: false });

        home.takeRequestObservations();
        const decision = await member.executeAsPerson('approval.request.decide', { artifactId, decision: 'approve' });
        expect(decision.ok, decision.ok ? undefined : decision.errorCode).toBe(true);
        const receipt = ApprovalRequestGetResultV1Schema.parse(value(await member.execute('approval.request.get', { artifactId })));
        expect(receipt.request).toMatchObject({ actionId: 'projects.sources.update', decision: { kind: 'approve' } });
        const settlement = ApprovalRequestPublicSettlementSchema.parse(receipt.request);
        const wire = home.takeRequestObservations().map(({ method, path, statusCode }) => ({ method, path, statusCode }))
            .filter(({ path }) => path.startsWith('/v1/artifacts/') || path.startsWith('/v1/projects/sources/'));
        expect(settlement.execution.ok, JSON.stringify({ code: settlement.execution.errorCode, wire })).toBe(true);
        const persisted = readSource(value(await owner.executeAsPerson('projects.sources.read', address))).source;
        expect(persisted).toMatchObject({ revision: created.revision + 1,
            attachments: [{ ...attachment, publishedBy: { accountId: memberAccountId } }] });
    } finally {
        await client.close();
    }
    value(await member.executeAsPerson('account.apiTokens.revoke', { tokenId }));
}, 0);
