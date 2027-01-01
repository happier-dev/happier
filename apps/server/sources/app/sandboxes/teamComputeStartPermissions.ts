import type { z } from 'zod/mini';
import type { BrokerPersonPermissionEnrollmentV1Schema } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { isComputeProviderPaused, TeamComputeStartPermissionsResultV1Schema } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { BROKER_TEAM_COMPUTE_PERMISSIONS_PATH,
    type BrokerTeamComputePermissionRequestV1Schema } from '@/app/deployments/privateBroker/privateBrokerTeamStartPermissionWire';
import { readDeploymentCredentialCustody, submitPrivateBrokerRequestWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { readSeatedComputeTeamsInTx, seatedComputeTeamMembershipWhere } from '@/app/plans/accountPlanEntitlement';
import { qualifyTeamOperationAuthenticationsInTx, resolveTeamActorContextsInTx, type TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import { resolveTeamCredentialCapabilities } from '@/app/teams/capabilities';
import { readTeamCredentialBrokerRecipientKey, teamCredentialBrokerRecipientKeySelect } from '@/app/teams/credentials/privateBrokerRecipient';
import { afterTx, type Tx } from '@/storage/inTx';

import { matchesSignedBrokerRentalTerms, readTeamComputeProviderSlotsInTx } from './homeComputeProviderStorage';
import { resolveHomeComputerPlans } from './homeComputeSettings';

type TeamComputeAtHome = Readonly<{ teamId: string; now: Date; env: NodeJS.ProcessEnv }>;
type TeamStartPermission = z.output<typeof BrokerPersonPermissionEnrollmentV1Schema>;

export async function readTeamComputeStartRecipientsInTx(tx: Tx, input: TeamComputeAtHome) {
    const { plansDecide } = resolveHomeComputerPlans(input.env, input.now);
    const members = await tx.teamMembership.findMany({
        where: { teamId: input.teamId, ...seatedComputeTeamMembershipWhere(input.now, plansDecide) },
        select: { accountId: true, account: { select: teamCredentialBrokerRecipientKeySelect } },
        orderBy: { accountId: 'asc' },
    });
    return new Map(members.flatMap(({ accountId, account }) => {
        const recipient = readTeamCredentialBrokerRecipientKey(account);
        return recipient ? [[accountId, recipient.signingPublicKey] as const] : [];
    }));
}

export async function canEnrollTeamComputeStartPermissionsInTx(tx: Tx, input: TeamComputeAtHome,
    permissions: readonly TeamStartPermission[]) {
    if (!permissions.length) return true;
    const recipients = await readTeamComputeStartRecipientsInTx(tx, input);
    return permissions.every(({ permission: { subject } }) => recipients.get(subject.accountId) === subject.signingPublicKey);
}

export async function readTeamComputePermissionSourcesInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; authentication: TeamOperationAuthenticationContext;
}>) {
    if (readDeploymentCredentialCustody() !== 'broker') return [];
    const env = input.authentication.env ?? process.env;
    const now = new Date();
    const seats = await readSeatedComputeTeamsInTx(tx, input.actorAccountId, now, resolveHomeComputerPlans(env, now).plansDecide);
    const slots = await readTeamComputeProviderSlotsInTx(tx, seats.map(({ team }) => team.id));
    const sources = [...slots].flatMap(([teamId, providers]) => providers.flatMap(({ entry }) =>
        entry && !isComputeProviderPaused(entry) && entry.broker?.signedEntry.entry.accountId === input.actorAccountId
            && matchesSignedBrokerRentalTerms(entry, entry.broker.entryDigest) ? [{ teamId, entry }] : []));
    if (!sources.length) return [];
    const actors = await resolveTeamActorContextsInTx(tx, { actorAccountId: input.actorAccountId, teamIds: sources.map(({ teamId }) => teamId) });
    const contexts = [...actors.values()].filter(context => resolveTeamCredentialCapabilities({
        ...context, teamArchivedAt: context.team.archivedAt,
    }).manageCredentials);
    if (!contexts.length) return [];
    const qualifications = await qualifyTeamOperationAuthenticationsInTx(tx, { contexts, ...input.authentication });
    return sources.filter(({ teamId }) => qualifications.get(teamId)?.ok);
}

type Withdrawal = Omit<Extract<z.output<typeof BrokerTeamComputePermissionRequestV1Schema>, { kind: 'withdraw' }>, 'kind'>;

export function withdrawTeamComputeStartPermissionsAfterCommit(tx: Tx, input: Withdrawal) {
    afterTx(tx, async () => {
        const result = await submitPrivateBrokerRequestWithStatus(BROKER_TEAM_COMPUTE_PERMISSIONS_PATH,
            { kind: 'withdraw', ...input }, TeamComputeStartPermissionsResultV1Schema, new AbortController().signal);
        if (!result.body.ok) throw new Error(result.body.errorCode ?? result.body.error);
    });
}
