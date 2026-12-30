export {
    ProtocolDeploymentDeploySemanticInputV1Schema as DeploymentDeploySemanticInputV1Schema,
    type DeploymentDeploySemanticInputV1,
} from '@happier-dev/plugin-sdk/protocol';

import type { DeploymentTargetCreateInputV1 } from '@happier-dev/plugin-sdk/deployment-targets';

/** For create targets that offer both Git integration and upload. Explicit selection wins. */
export function resolveDeploymentCreateSourceMethod(input: Pick<DeploymentTargetCreateInputV1, 'repository' | 'sourceMethod'>) {
    return input.sourceMethod ?? (input.repository?.kind === 'github' && input.repository.deployment === 'https://github.com'
        ? 'gitIntegration' : 'upload');
}
