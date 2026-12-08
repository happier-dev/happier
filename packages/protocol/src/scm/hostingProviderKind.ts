import { defineProtocolLiteral, defineProtocolUnion } from '../plugins/actions/protocolComposableSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import type { z } from '../zodRuntimePolicy.js';

/** One hosting-kind grammar for native readers and public feature protocols. */
export const ScmHostingProviderKindProtocolSchema = defineProtocolUnion([
  defineProtocolLiteral('github'),
  defineProtocolLiteral('gitlab'),
  defineProtocolLiteral('bitbucket'),
  defineProtocolLiteral('azure-devops'),
  defineProtocolLiteral('custom'),
  defineProtocolLiteral('unknown'),
]);
export const ScmHostingProviderKindSchema = asProtocolZod(ScmHostingProviderKindProtocolSchema);
export type ScmHostingProviderKind = z.infer<typeof ScmHostingProviderKindSchema>;
