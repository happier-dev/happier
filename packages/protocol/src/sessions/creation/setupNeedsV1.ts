import { lazyZodSchema } from '../../lazyZodSchema.js';
import { MachineRecipeReferenceV1Schema } from '../../machines/setup/machineRecipeReferenceV1.js';
import { BotTemplateMcpDefinitionV1Schema } from '../../mcp/servers/portableMcpDefinitionV1.js';
import { z } from '../../zodRuntimePolicy.js';

const text = () => z.string().check(z.minLength(1));

export const SetupNeedV1Schema = lazyZodSchema(() => z.strictObject({
  key: text(), name: text(), requirement: z.enum(['required', 'optional']),
  purpose: z.string(), skipConsequence: z.string(),
}));
export const SetupSoftwareNeedV1Schema = lazyZodSchema(() => z.safeExtend(SetupNeedV1Schema, { recipe: MachineRecipeReferenceV1Schema }));
export const SetupAccountNeedV1Schema = lazyZodSchema(() => z.safeExtend(SetupNeedV1Schema, { serviceId: text() }));
export const SetupMcpNeedV1Schema = lazyZodSchema(() => z.safeExtend(SetupNeedV1Schema, { definition: BotTemplateMcpDefinitionV1Schema }));

type NeedKey = Readonly<{ key: string }>;
const uniqueKeys = (items: readonly NeedKey[]) => new Set(items.map(item => item.key)).size === items.length;

/** Recipient prerequisites shared by portable setup documents. */
export const SetupNeedsV1Schema = lazyZodSchema(() => z.strictObject({
  software: z.array(SetupSoftwareNeedV1Schema).check(z.refine(uniqueKeys, 'Software keys must be unique')),
  connectedAccounts: z.array(SetupAccountNeedV1Schema).check(z.refine(uniqueKeys, 'Connected account keys must be unique')),
  mcpServers: z.array(SetupMcpNeedV1Schema).check(z.refine(uniqueKeys, 'MCP server keys must be unique')),
}));
export type SetupNeedsV1 = z.infer<typeof SetupNeedsV1Schema>;
