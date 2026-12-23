import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentDomainUrlFactsV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import type { DeploymentPreviewDomainFactV1 } from '@happier-dev/protocol/deployments/deploymentPreviewTemplateV1';

/** Use the already admitted Domain facts, including the selected preview's planned address. */
export function readAdmittedDeploymentUrlForHost(
    source: Readonly<{ fact: 'primaryUrl' }> | Readonly<{ fact: 'domainUrl'; domainId: string }>,
    captured?: DeploymentDomainUrlFactsV1,
    planned?: DeploymentPreviewDomainFactV1,
): string | undefined {
    const domainId = source.fact === 'domainUrl' ? source.domainId : captured?.primaryDomainId ?? planned?.domainId;
    return captured?.domains.find(domain => domain.domainId === domainId)?.url
        ?? (planned?.domainId === domainId ? planned?.url : undefined);
}

/** Facts come from the already admitted source/receipt, never another storage read. */
export function resolveEnvironmentDeploymentFactForHost(
    fact: Extract<Extract<EnvironmentSecretBindingV1, { purpose: 'variable' }>['source'], { kind: 'deploymentFact' }>['fact'],
    facts: Readonly<Record<typeof fact, string | undefined>>,
): string {
    const value = facts[fact];
    if (value === undefined) throw createActionExecuteFailureError({ ok: false, errorCode: 'reference_unavailable', error: 'reference_unavailable' });
    return value;
}
