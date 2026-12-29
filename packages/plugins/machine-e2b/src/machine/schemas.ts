import { defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion, type ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import { HOSTED_COMPUTE_SIZES, defineMachineProvisionerSchemas, defineMachineProvisionerReconciliationSchemas, prepareMachineProvisionerStoredSchemas } from '@happier-dev/plugin-sdk/machine-provisioners';

const closed = { policy: 'closed' } as const;
const text = defineProtocolString({ minLength: 1, pattern: '\\S' });
// E2B API 0.1.0: seconds, minimum 1; the selected team's service limit is authoritative.
const timeoutDisposition = defineProtocolUnion([defineProtocolLiteral('pause'), defineProtocolLiteral('kill')]);
export type E2bTemplateSize = keyof typeof HOSTED_COMPUTE_SIZES;
/** E2B's own starting template, which every team has. */
export const E2B_BASE_TEMPLATE = 'base';
// A sandbox inherits its template's size. The size belongs to the template that
// Happier builds: a kept image, or the copy of E2B's base that a start uses.
const [smallest, next, ...larger] = (Object.keys(HOSTED_COMPUTE_SIZES) as E2bTemplateSize[]).map(size => defineProtocolLiteral(size));
const templateSize = defineProtocolUnion([smallest!, next!, ...larger]);
// Ordinary interactive machines preserve the existing pause default. A broker
// may explicitly select kill for a finite private allocation so a paused
// sandbox cannot outlive its private reservation; only then is timeoutSeconds
// used. When an ordinary machine stops is its preset's retention, so a duration
// that an older preset stored is still read and means nothing.
export const E2bLaunchSchema = defineProtocolObject({ templateId: text, timeoutSeconds: defineProtocolNumber({ integer: true, minimum: 1 }).optional(),
  onTimeout: timeoutDisposition.optional(), size: templateSize.optional() }, closed);
export const E2bOptionsSchema = defineProtocolObject({ templateId: text.optional(), timeoutSeconds: defineProtocolNumber({ integer: true, minimum: 1 }).optional(),
  size: templateSize.optional() }, closed);
export const E2bResourceSchema = defineProtocolObject({ sandboxId: text, managedId: text, timeoutSeconds: defineProtocolNumber({ integer: true, minimum: 1 }).optional() }, closed);
export const E2bOperationSchema = defineProtocolObject({ kind: defineProtocolLiteral('acquire'), managedId: text, launch: E2bLaunchSchema }, closed);
// Happier and an Agent do not fit in E2B's own 512 MB base, so a launch without a size gets the smallest of ours.
export const sized = (launch: E2bLaunch): E2bLaunch & { size: E2bTemplateSize } => ({ ...launch, size: launch.size ?? 'small' });
export type E2bLaunch = ProtocolSchemaOutput<typeof E2bLaunchSchema>;
export type E2bResource = ProtocolSchemaOutput<typeof E2bResourceSchema>;
export type E2bOperation = ProtocolSchemaOutput<typeof E2bOperationSchema>;
const schemas = { launch: E2bLaunchSchema, resource: E2bResourceSchema, nativeOperation: E2bOperationSchema };
// E2B answers a repeated create under the same key with the same sandbox, so an interrupted acquire can go on.
export const ROLE_SCHEMAS = defineMachineProvisionerSchemas({ ...schemas, continueAcquire: true, homeComputeOwnership: true });
export const RECONCILIATION = defineMachineProvisionerReconciliationSchemas(schemas);
export const prepareStoredSchemas = () => prepareMachineProvisionerStoredSchemas(schemas);
export const CONTRIBUTION = { pluginId: 'happier.machine.e2b', localId: 'e2b' } as const;
export const reference = <T>(value: T) => ({ contributionRef: CONTRIBUTION, schemaVersion: 1, value });
export const BILLING = { location: 'cloud', stoppedBilling: 'not-billed' } as const;
export const RETENTION = { supportedIntents: ['suspend', 'resume', 'delete'] } as const;
