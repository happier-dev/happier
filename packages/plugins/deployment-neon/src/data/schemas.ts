import { deploymentTargetRoleWithNativeSelectorV1, DeploymentTargetPreparationBaseV1ProtocolSchema, DeploymentTargetRoleInputProtocolSchemasV1,
  type JsonValue, type DeploymentTargetPreparationBaseV1 } from '@happier-dev/plugin-sdk';
import { defineProtocolArray as array, defineProtocolLiteral as literal, defineProtocolNumber as number,
  defineProtocolObject as object, defineProtocolString as string, defineProtocolUnion as union,
  ScmHostingRepositoryIdentityV1ProtocolSchema, DeploymentDataParentBranchRefV1ProtocolSchema, DeploymentDataPreviewParentV1ProtocolSchema,
  DeploymentRunBranchCreateInputV1ProtocolSchema, DeploymentRunBranchDeleteInputV1ProtocolSchema,
  DeploymentTargetPreviewChoicesV1ProtocolSchema, DeploymentTargetProviderNativePreviewV1ProtocolSchema,
  type ProtocolComposableSchema, type PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';

const closed = { policy: 'closed' } as const;
export const identifier = string({ minLength: 1 });
const linkedSelection = object({ branchId: identifier }, closed);
export const nativeSelectorSchema = object({ branchId: identifier.optional() }, closed).jsonSchema;
const linkedEnvironment = object({ kind: literal('native'), selection: linkedSelection }, closed);
const flag = union([literal(true), literal(false)]);
export const audienceSchema = object({ accountGrants: array(identifier).optional(), teamGrants: array(identifier).optional(),
  groupGrants: array(identifier).optional() }, closed);
const reference = object({ ref: identifier, resourceRevision: number() }, closed);
const connectionName = union([literal('DATABASE_URL'), literal('DIRECT_URL')]);
const connections = object({ DATABASE_URL: reference.optional(), DIRECT_URL: reference.optional() }, closed);
const binding = object({ ref: identifier, revision: number() }, closed);
const environmentBindings = object({ v: literal(1),
  bindings: object({ DATABASE_URL: binding.optional(), DIRECT_URL: binding.optional() }, closed) }, closed);
const resource = { providerProjectId: identifier, branchId: identifier, endpointId: identifier, database: identifier, role: identifier };
export const connectionResult = object({ ...resource, secretId: identifier, audience: audienceSchema,
  status: union([literal('complete'), literal('partial')]), connections, incomplete: array(connectionName), code: identifier.optional(),
  applicationMode: literal('transaction-pooler'), migrationMode: literal('direct') }, closed);
export type ConnectionResult = ReturnType<typeof connectionResult.parse>;
export type ConnectionResource = Pick<ConnectionResult, 'providerProjectId' | 'branchId' | 'endpointId' | 'database' | 'role'>;
const save = { id: literal('database'), purpose: literal('data.connection'), audience: audienceSchema,
  labels: object({ DATABASE_URL: identifier, DIRECT_URL: identifier }, closed) };
const createdSave = { ...save, database: identifier, role: identifier, rolePasswordLabel: identifier };
export type CreatedSaveIntent = SaveIntent & { database: string; role: string; rolePasswordLabel: string };
export const connectionInput = object({ ...save, endpointId: identifier.optional(), database: identifier.optional(),
  role: identifier.optional(), previous: connectionResult.optional() }, closed);
export type ConnectionInput = ReturnType<typeof connectionInput.parse>;
export type SaveIntent = Pick<ConnectionInput, keyof typeof save>;
const previewCorrelation = object({ repository: ScmHostingRepositoryIdentityV1ProtocolSchema, pullRequestId: identifier }, closed);
const runCorrelation = object({ runId: identifier, invocationId: identifier.optional() }, closed);
export const correlationSchema = union([previewCorrelation, runCorrelation]);
export type Correlation = ReturnType<typeof correlationSchema.parse>;
const branch = object({ branchId: identifier, providerProjectId: identifier, name: identifier, status: identifier,
  ready: flag, parentBranchId: identifier.optional(), isDefault: flag, protected: flag }, closed);
const project = object({ providerProjectId: identifier, providerAccountId: identifier, name: identifier,
  regionId: identifier, engine: literal('postgres'), engineVersion: number({ integer: true }).optional(),
  providerConsole: object({ url: identifier, label: identifier }, closed) }, closed);
const providerIdentity = object({ providerAccountId: identifier, providerResourceId: identifier, providerEnvironment: identifier }, closed);
const operation = object({ id: identifier, status: identifier }, closed);
export const projectListInput = object({ cursor: identifier.optional(), search: identifier.optional(), projectId: identifier.optional(),
  includeBranches: flag.optional() }, closed);
export const projectListResult = object({ projects: array(project), unavailableProjectIds: array(identifier),
  branches: array(branch).optional(), nextCursor: identifier.optional() }, closed);
export const optionsInput = object({}, closed);
export const optionsResult = object({ providerAccountId: identifier, plan: identifier,
  regions: array(object({ id: identifier, title: identifier }, closed)), price: literal('unknown') }, closed);
export const linkInput = object({ projectId: identifier, branchId: identifier }, closed);
export const linkResult = object({ status: literal('configured'),
  providerProjectId: identifier, branchId: identifier, providerIdentity, providerEnvironment: linkedEnvironment, serviceName: identifier,
  engine: literal('postgres'), engineVersion: number({ integer: true }).optional(),
  providerConsole: object({ url: identifier, label: identifier }, closed), ready: flag }, closed);
export const branchListInput = object({ cursor: identifier.optional(), search: identifier.optional(), branchId: identifier.optional(),
  operationIds: array(identifier).optional(), previewChoices: DeploymentTargetPreviewChoicesV1ProtocolSchema.optional(),
  providerNativePreview: DeploymentTargetProviderNativePreviewV1ProtocolSchema.optional() }, closed);
export type BranchListInput = ReturnType<typeof branchListInput.parse>;
export const branchListResult = object({ branches: array(branch), operations: array(operation), nextCursor: identifier.optional(),
  previewParent: DeploymentDataPreviewParentV1ProtocolSchema.optional(),
  nativeBranch: object({ providerIdentity, providerEnvironment: linkedEnvironment }, closed).optional() }, closed);
export const provisionInput = object({ ...createdSave, name: identifier, regionId: identifier, requestKey: identifier,
  recover: literal(true).optional(), cursor: identifier.optional() }, closed);
const createBranch = { name: identifier, correlation: correlationSchema,
  initialization: union([literal('parent-schema'), literal('parent-data')]).optional(), recover: literal(true).optional(), cursor: identifier.optional(),
  parentBranchRef: DeploymentDataParentBranchRefV1ProtocolSchema.optional() };
const branchSave = { ...save, database: identifier.optional(), role: identifier.optional() };
export type BranchSaveIntent = SaveIntent & { database?: string; role?: string };
export const createBranchInput = union([object(createBranch, closed), object({ ...createBranch, ...branchSave }, closed)]);
export type CreateBranchInput = ReturnType<typeof createBranchInput.parse>;
const authoredCreateBranch = { ...createBranch, correlation: correlationSchema.optional() };
export const authoredCreateBranchInput = union([
  object(authoredCreateBranch, closed), object({ ...authoredCreateBranch, ...branchSave }, closed),
]);
const runBranchDelete = DeploymentRunBranchDeleteInputV1ProtocolSchema;
export const deleteBranchInput = object({ branchId: identifier.optional(), correlation: correlationSchema.optional() }, closed);
export const deleteProjectInput = object({}, closed);
export const observeProjectInput = object({}, closed);
export const mutationResult = object({ status: union([literal('provisioned'), literal('configured'), literal('deleted'), literal('outcome_unknown')]),
  providerProjectId: identifier.optional(), branchId: identifier.optional(), endpointId: identifier.optional(), correlation: correlationSchema.optional(),
  providerIdentity: providerIdentity.optional(), providerEnvironment: linkedEnvironment.optional(),
  providerResourceOrigin: union([literal('created'), literal('createdBranch')]).optional(),
  ready: flag.optional(), operationIds: array(identifier).optional(), recovered: flag.optional(),
  serviceName: identifier.optional(), engine: literal('postgres').optional(), engineVersion: number({ integer: true }).optional(),
  providerConsole: object({ url: identifier, label: identifier }, closed).optional(),
  connectionSave: connectionResult.optional(), environmentBindings: environmentBindings.optional(), rolePassword: object({ role: identifier, ref: identifier,
    resourceRevision: number() }, closed).optional(),
  nextCursor: identifier.optional(), code: identifier.optional() }, closed);

/** Canonical custody fields retain their exact JSON Schema; this leaf adds only product operands. */
export function inputSchema(product: ProtocolComposableSchema<unknown>, selected = false): PluginJsonSchema {
  const base = deploymentTargetRoleWithNativeSelectorV1((product === deleteProjectInput ? DeploymentTargetRoleInputProtocolSchemasV1['projects.delete']
    : product === observeProjectInput ? DeploymentTargetRoleInputProtocolSchemasV1['projects.observe']
    : product === branchListInput ? DeploymentTargetRoleInputProtocolSchemasV1['branches.list']
    : selected ? DeploymentTargetRoleInputProtocolSchemasV1['branches.create']
      : DeploymentTargetPreparationBaseV1ProtocolSchema).jsonSchema, nativeSelectorSchema);
  const variants = (product.jsonSchema.anyOf ?? [product.jsonSchema]).map(member => ({
    // Retain preparation operands (including providerAccountId) when a selected
    // role strengthens the required custody fields.
    type: 'object' as const, properties: { ...member.properties,
      ...DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema.properties, ...base.properties },
    required: [...new Set([...base.required ?? [], ...member.required ?? []])], additionalProperties: false as const }));
  const runVariant = product === authoredCreateBranchInput ? DeploymentRunBranchCreateInputV1ProtocolSchema
    : product === deleteBranchInput ? runBranchDelete : undefined;
  if (runVariant) {
    const { properties, required } = runVariant.jsonSchema;
    variants.push({ type: 'object', properties: properties ?? {}, required: [...required ?? []], additionalProperties: false });
  }
  if (variants.length === 1) return variants[0]!;
  return { type: 'object', properties: Object.fromEntries([...variants].reverse().flatMap(member => Object.entries(member.properties))),
    required: variants[0]!.required.filter(key => variants.every(member => member.required.includes(key))),
    additionalProperties: false, anyOf: variants };
}
export function readInput<T>(schema: ProtocolComposableSchema<T>, input: JsonValue): T & DeploymentTargetPreparationBaseV1 {
  // The Action owner validated the declared canonical custody schema at admission.
  const source = input as Readonly<Record<string, JsonValue>>;
  const pick = (keys: readonly string[]) => Object.fromEntries(keys.filter(key => source[key] !== undefined).map(key => [key, source[key]]));
  return { ...source as unknown as DeploymentTargetPreparationBaseV1,
    ...schema.parse(pick([...new Set((schema.jsonSchema.anyOf ?? [schema.jsonSchema])
      .flatMap(member => Object.keys(member.properties ?? {})))])) };
}

export const targetSchema = object({}, closed);
