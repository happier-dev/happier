import {
    DeploymentEnvironmentHeaderV1Schema,
    DeploymentReceiptHeaderV1Schema,
    type DeploymentEnvironmentHeaderV1,
    type DeploymentEnvironmentHeaderWithContentV1,
    type DeploymentReceiptHeaderV1,
} from '../deployments/deploymentHeadersV1.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

const ProtocolDeploymentEnvironmentHeaderV1Schema = projectZodProtocolSchema(DeploymentEnvironmentHeaderV1Schema);
const ProtocolDeploymentReceiptHeaderV1Schema = projectZodProtocolSchema(DeploymentReceiptHeaderV1Schema);

export type MachineBackedDeploymentEnvironmentHeaderFixtureV1 =
    DeploymentEnvironmentHeaderWithContentV1 & { controllerMachineId: string };

export function createDeploymentEnvironmentHeaderV1(
    overrides?: Partial<MachineBackedDeploymentEnvironmentHeaderFixtureV1>,
): MachineBackedDeploymentEnvironmentHeaderFixtureV1;
export function createDeploymentEnvironmentHeaderV1(overrides: Partial<DeploymentEnvironmentHeaderWithContentV1>): DeploymentEnvironmentHeaderWithContentV1;
export function createDeploymentEnvironmentHeaderV1(overrides: Partial<DeploymentEnvironmentHeaderV1>): DeploymentEnvironmentHeaderV1;
export function createDeploymentEnvironmentHeaderV1(overrides: Partial<DeploymentEnvironmentHeaderV1> = {}): DeploymentEnvironmentHeaderV1 {
    return ProtocolDeploymentEnvironmentHeaderV1Schema.parse(withoutUndefined({
        v: 1, id: 'environment-staging', serverId: 'home', projectSourceId: 'source-app', revision: 1,
        owner: { kind: 'account', accountId: 'account-owner' }, protection: 'nonProduction', purpose: 'standard',
        deployerMode: 'managers', dataEditorMode: 'off', dataAgentAccess: 'read', runtimeTargetLinkId: 'target-link',
        buildMachineId: 'machine-a',
        capabilities: { role: 'manager', read: true, deploy: true, editData: false, manage: true, manageBindings: true, manageTargets: true, delete: true },
        createdByAccountId: 'account-owner', createdAtMs: 1000, updatedAtMs: 1000,
        contentArtifactId: 'artifact-environment', contentHeaderVersion: 1, contentBodyVersion: 1, ...overrides,
        controllerMachineId: overrides.controllerMachineId === undefined ? 'machine-a' : overrides.controllerMachineId,
    }));
}

/** A mutable copy: scenarios stage receipt states on it, while the Protocol parse output stays frozen. */
export function createDeploymentReceiptHeaderV1(overrides: Partial<DeploymentReceiptHeaderV1> = {}): DeploymentReceiptHeaderV1 {
    return structuredClone(ProtocolDeploymentReceiptHeaderV1Schema.parse(withoutUndefined({
        v: 1, id: 'deployment-a', environmentId: 'environment-staging', targetLinkId: 'target-link', revision: 1,
        operation: 'deploy', state: 'succeeded', requestKey: 'request-a', requestedByAccountId: 'account-owner',
        actionOperationId: 'operation-a', requestedAtMs: 1000, startedAtMs: 1001, settledAtMs: 1002,
        contentArtifactId: 'artifact-deployment', contentHeaderVersion: 1, contentBodyVersion: 1, ...overrides,
    })));
}

/** An override set to `undefined` removes the default from the strict JSON fixture. */
function withoutUndefined<T extends object>(value: T): T {
    return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}
