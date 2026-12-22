import { projectZodProtocolSchema } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { DeploymentTargetV1Schema, type DeploymentTargetV1 } from '@happier-dev/protocol/deployments/deploymentTargetV1';
import { DeploymentTargetLinkV1Schema, type DeploymentTargetLinkV1 } from '@happier-dev/protocol/deployments/deploymentTargetLinkContentV1';
import type { ProtocolComposableSchema } from './protocolFacade.js';

export const ProtocolDeploymentTargetV1Schema: ProtocolComposableSchema<unknown, DeploymentTargetV1> =
    projectZodProtocolSchema(DeploymentTargetV1Schema);
export const ProtocolDeploymentTargetLinkV1Schema: ProtocolComposableSchema<unknown, DeploymentTargetLinkV1> =
    projectZodProtocolSchema(DeploymentTargetLinkV1Schema);
export type { DeploymentTargetV1, DeploymentTargetLinkV1 };
