import { z } from 'zod/mini';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentTargetHostedCheckInputV1Schema, DeploymentTargetHostedOptionsInputV1Schema,
    type DeploymentTargetHostedCheckInputV1 } from './deploymentActionsV1.js';
import type { ScmHostingRepositoryIdentityV1 } from '../scm/hostingRepositoryIdentity.js';

export function projectHostedDeploymentInspectionOperands(input: Readonly<{
    selection: DeploymentTargetHostedCheckInputV1;
    repository: ScmHostingRepositoryIdentityV1;
    requesterAccountId: string;
    target: Readonly<{ inspectActionId: string; purpose: string }>;
    environment: Readonly<{ id: string; revision: number }> | null | undefined;
}>) {
    const { selection, repository, requesterAccountId, target, environment } = input;
    const fields = { ...selection.fields };
    delete fields.environmentId;
    delete fields.expectedRevision;
    return {
        ...fields, v: 1, serverId: selection.serverId, repository, sourceMethod: 'gitIntegration',
        ...(environment ? { environmentId: environment.id, expectedRevision: environment.revision } : {}),
        credentialPrincipal: { kind: 'account', accountId: requesterAccountId, purpose: {
            consumer: { pluginId: selection.target.pluginId, localId: target.inspectActionId }, purpose: target.purpose,
        }, target: { kind: 'hosted', hostedCredential: selection.hostedCredential } },
    };
}

export const DeploymentHostedBrokerTargetReadV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({
        kind: z.literal('check'), selection: DeploymentTargetHostedCheckInputV1Schema,
        operands: z.record(z.string(), StrictJsonValueSchema),
    }),
    z.strictObject({ kind: z.literal('options'), selection: DeploymentTargetHostedOptionsInputV1Schema }),
]));
