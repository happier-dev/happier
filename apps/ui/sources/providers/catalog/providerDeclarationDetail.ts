import type { AccountProviderDeclarationV1 } from '@happier-dev/protocol/providers/catalog/accountModelProjectionV1';
import type { ProviderContributionV1 } from '@happier-dev/protocol/providers/contributions';
import { resolveProviderBindingDeclarationCompatibilityV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import { readProviderAdditionalCredentialSlotsV1 } from '@happier-dev/protocol/providers/connections/sourceFactsV1';
import { readProviderGatewayContributionPurposesV1 } from '@happier-dev/protocol/providers/gatewayContributionsV1';

import type { AccountAgentProviderDeclaration } from './accountProviderDeclarations';

/** Descriptive declaration facts only; never a connection, executable grant or model entitlement. */
export type ProviderDeclarationDetail = Readonly<{
    auth?: Readonly<Pick<NonNullable<ProviderContributionV1['credential']>, 'kind' | 'required' | 'keyUrl' | 'authorityDescription'> & {
        additionalCredentials?: ReturnType<typeof readProviderAdditionalCredentialSlotsV1>;
    }>;
    connectedAccounts?: AccountProviderDeclarationV1['definition']['connectedAccounts'];
    /** Positive fits only. An omitted Agent can be unknown until a model is listed, not necessarily incompatible. */
    worksWith: readonly Readonly<{
        agentTargetKey: string;
        name?: string;
        modelId?: string;
        compatibility: Exclude<ReturnType<typeof resolveProviderBindingDeclarationCompatibilityV1>['result'], { status: 'incompatible' }>;
    }>[];
    models: ProviderContributionV1['catalog'];
    source: Readonly<{
        contributionKey: string;
        provenance: AccountProviderDeclarationV1['provenance'];
        websiteUrl?: string;
    }>;
    nextStep?: Readonly<{ kind: 'apiKey' }>;
    /** What connecting asks for, in the details' order; `nothing` alone when it asks for nothing. */
    needs: readonly ProviderDeclarationNeed[];
}>;

export type ProviderDeclarationNeed = 'apiKey' | 'apiKeyOptional' | 'connectedAccount' | 'localServer' | 'nothing';

function projectProviderDeclarationNeeds(declaration: AccountProviderDeclarationV1): readonly ProviderDeclarationNeed[] {
    const { definition } = declaration;
    const needs: ProviderDeclarationNeed[] = [];
    if (definition.credential) needs.push(definition.credential.required ? 'apiKey' : 'apiKeyOptional');
    if (readProviderGatewayContributionPurposesV1(declaration.contributionKey, [declaration])?.length) needs.push('connectedAccount');
    if (definition.kind === 'local') needs.push('localServer');
    return needs.length > 0 ? needs : ['nothing'];
}

/** One projection of admitted Provider/Agent declarations; all fit decisions stay in Protocol's resolver. */
export function projectProviderDeclarationDetail(
    declaration: AccountProviderDeclarationV1,
    agents: readonly AccountAgentProviderDeclaration[],
): ProviderDeclarationDetail {
    const { definition } = declaration;
    const models = 'staticModels' in definition.catalog ? definition.catalog.staticModels : [undefined];
    const additionalCredentials = readProviderAdditionalCredentialSlotsV1(definition.credential);
    return {
        ...(definition.credential ? { auth: { kind: definition.credential.kind, required: definition.credential.required,
            ...(definition.credential.keyUrl ? { keyUrl: definition.credential.keyUrl } : {}),
            ...(definition.credential.authorityDescription ? { authorityDescription: definition.credential.authorityDescription } : {}),
            ...(additionalCredentials.length > 0 ? { additionalCredentials } : {}),
        } } : {}),
        ...(definition.connectedAccounts ? { connectedAccounts: definition.connectedAccounts } : {}),
        worksWith: agents.flatMap(agent => {
            for (const model of models) {
                const { result } = resolveProviderBindingDeclarationCompatibilityV1({
                    agentTargetKey: agent.agentTargetKey, agent: agent.requirements,
                    endpoints: definition.endpointTemplates, credential: definition.credential,
                    compatibilityOverrides: definition.compatibilityOverrides, ...(model ? { model } : {}),
                });
                if (result.status !== 'incompatible') return [{ agentTargetKey: agent.agentTargetKey,
                    ...(agent.name ? { name: agent.name } : {}), ...(model ? { modelId: model.id } : {}), compatibility: result }];
            }
            return [];
        }),
        models: definition.catalog,
        // Definition.v is a schema revision. The admitted declaration carries no plugin package version.
        source: { contributionKey: declaration.contributionKey, provenance: declaration.provenance,
            ...(definition.websiteUrl ? { websiteUrl: definition.websiteUrl } : {}) },
        ...(definition.credential?.required ? { nextStep: { kind: 'apiKey' } } : {}),
        needs: projectProviderDeclarationNeeds(declaration),
    };
}

export type AgentProviderRow = Readonly<{
    declaration: AccountProviderDeclarationV1;
    detail: ProviderDeclarationDetail;
}>;

/** Callers supply their addressed Agents; the shared detail projection remains the only fit decision. */
export function projectAgentProviderRows(
    declarations: readonly AccountProviderDeclarationV1[],
    agents: readonly AccountAgentProviderDeclaration[],
): readonly AgentProviderRow[] {
    if (agents.length === 0) return [];
    return declarations.flatMap(declaration => {
        const detail = projectProviderDeclarationDetail(declaration, agents);
        return detail.worksWith.length > 0 ? [{ declaration, detail }] : [];
    });
}
