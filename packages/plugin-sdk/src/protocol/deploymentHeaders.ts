import { DeploymentEnvironmentCapabilitiesV1Schema, DeploymentEnvironmentHeaderV1Schema, DeploymentReceiptHeaderV1Schema,
    DeploymentReceiptOperationV1ProtocolSchema,
    type DeploymentEnvironmentHeaderV1, type DeploymentReceiptHeaderV1 } from '@happier-dev/protocol/deployments/deploymentHeadersV1';
import { DeploymentDomainHeaderV1Schema, type DeploymentDomainHeaderV1 } from '@happier-dev/protocol/deployments/deploymentDomainHeaderV1';
import { projectZodProtocolSchema } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { DeploymentTargetLinkHeaderV1Schema, type DeploymentTargetLinkHeaderV1 } from '@happier-dev/protocol/deployments/deploymentTargetLinkHeaderV1';
import { DeploymentStateV1Schema, type DeploymentStateV1 } from '@happier-dev/protocol/deployments/deploymentStateV1';
import type { ProtocolComposableSchema } from './protocolFacade.js';

export const ProtocolDeploymentTargetLinkHeaderV1Schema: ProtocolComposableSchema<unknown, DeploymentTargetLinkHeaderV1> =
    projectZodProtocolSchema(DeploymentTargetLinkHeaderV1Schema);
export type { DeploymentDomainHeaderV1, DeploymentEnvironmentHeaderV1, DeploymentReceiptHeaderV1, DeploymentTargetLinkHeaderV1 };

export const ProtocolDeploymentEnvironmentCapabilitiesV1Schema: ProtocolComposableSchema<unknown, DeploymentEnvironmentHeaderV1['capabilities']> =
    projectZodProtocolSchema(DeploymentEnvironmentCapabilitiesV1Schema);
export const ProtocolDeploymentStateV1Schema: ProtocolComposableSchema<unknown, DeploymentStateV1> =
    projectZodProtocolSchema(DeploymentStateV1Schema);
export type { DeploymentStateV1 };
export { deploymentSettledReceiptStateV1 } from '@happier-dev/protocol/deployments/deploymentStateV1';

export const ProtocolDeploymentDomainHeaderV1Schema: ProtocolComposableSchema<unknown, DeploymentDomainHeaderV1> =
    projectZodProtocolSchema(DeploymentDomainHeaderV1Schema);
export const ProtocolDeploymentEnvironmentHeaderV1Schema: ProtocolComposableSchema<unknown, DeploymentEnvironmentHeaderV1> =
    projectZodProtocolSchema(DeploymentEnvironmentHeaderV1Schema);
export const ProtocolDeploymentReceiptHeaderV1Schema: ProtocolComposableSchema<unknown, DeploymentReceiptHeaderV1> =
    projectZodProtocolSchema(DeploymentReceiptHeaderV1Schema);
export const ProtocolDeploymentReceiptOperationV1Schema: ProtocolComposableSchema<DeploymentReceiptHeaderV1['operation']> =
    DeploymentReceiptOperationV1ProtocolSchema;
