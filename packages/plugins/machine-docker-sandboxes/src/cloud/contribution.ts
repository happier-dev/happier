import type { MachineProvisionerAuthorDefinitionV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { machinePresentationLabel } from '../ui/translations.js';
import { BILLING, RETENTION, LaunchSchema, ResourceSchema, OperationSchema, PreparationInputSchema,
  PreparedArtifactSchema, PreparationOperationSchema } from './schemas.js';

export const DOCKER_CLOUD_PROVISIONER = {
  title: { key: 'plugins.machineDockerSandboxes.text.dockerCloud', fallback: 'Docker cloud' }, icon: 'cloud', resourceKind: 'docker-cloud-sandbox', schemaVersion: 1, enrollmentRole: 'sandbox',
  kindTitle: machinePresentationLabel('kind'), description: { key: 'plugins.machineDockerSandboxes.text.hostedDockerSandboxes', fallback: 'Hosted Docker sandboxes' },
  launchSchema: LaunchSchema.jsonSchema, resourceSchema: ResourceSchema.jsonSchema, resourceIdPath: 'sandboxName', resourceIdentityPath: 'sandboxName',
  sessionPlacement: { kind: 'remote', supportsAgentNativeSandbox: false },
  platforms: ['darwin', 'linux', 'win32'], prerequisites: [], billing: BILLING, retention: RETENTION,
  nativeDurationInput: { path: 'timeoutSeconds', unit: 'seconds' },
  actions: { check: 'cloud-check', options: 'cloud-options', acquire: 'cloud-acquire', bootstrap: 'cloud-bootstrap',
    inspect: 'cloud-inspect', power: 'cloud-power', destroy: 'cloud-destroy' },
  bootstrapTransport: { kind: 'native', exec: 'cloud-exec', putFile: 'cloud-put-file' },
  reconciliation: { nativeOperationSchema: OperationSchema.jsonSchema, action: 'cloud-reconcile' },
  preparation: { inputSchema: PreparationInputSchema.jsonSchema, artifactSchema: PreparedArtifactSchema.jsonSchema,
    nativeOperationSchema: PreparationOperationSchema.jsonSchema, artifactLaunchPath: 'launch',
    actions: { build: 'cloud-prepare-build', inspect: 'cloud-prepare-inspect', destroy: 'cloud-prepare-destroy' } },
} satisfies MachineProvisionerAuthorDefinitionV1;
