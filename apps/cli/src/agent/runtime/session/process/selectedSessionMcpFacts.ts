import { z } from 'zod/mini';
import { ResolvedMcpToolIdentityV1Schema } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { McpToolLaunchPoliciesV1Schema } from '@happier-dev/protocol/mcp/servers/tools/resolveMcpToolDecisionV1';
import { UsageMcpBindingIdentitySchema } from '@happier-dev/protocol/usage/coach/usageMcpBindingUsage';

import {
  SESSION_MCP_BEARER_ENV, SESSION_MCP_CONTEXT_FILE_ENV, SESSION_MCP_REGISTRATION_ENV,
  SessionMcpBearerTokenSchema, SessionMcpRegistrationIdSchema,
} from '@/mcp/runtime/sessionMcpLocalContext';
import { McpToolApprovalSettingsSchema } from '@/mcp/runtime/resolveMcpToolIdentity';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';

const nonEmptyString = z.string().check(z.minLength(1));

const ManagedMcpRelaySchema = z.strictObject({
  command: nonEmptyString,
  args: z.tuple([z.literal('mcp-relay')]),
  env: z.union([
    z.strictObject({
      [SESSION_MCP_CONTEXT_FILE_ENV]: z.optional(nonEmptyString),
      [SESSION_MCP_BEARER_ENV]: SessionMcpBearerTokenSchema,
    }),
    z.strictObject({ [SESSION_MCP_REGISTRATION_ENV]: SessionMcpRegistrationIdSchema }),
  ]),
});

const ManagedMcpIdentitySchema = z.strictObject({
  ...ResolvedMcpToolIdentityV1Schema.shape.item.shape,
  serverTitle: ResolvedMcpToolIdentityV1Schema.shape.serverTitle,
  usage: z.optional(asHostProtocolZod(UsageMcpBindingIdentitySchema)),
  managedDispatch: z.optional(z.literal(true)),
});

export const SelectedMcpFactsSchema = z.strictObject({
  kind: z.literal('selected_mcp'),
  /** Daemon-local lifetime handle for an attached Run preparation. Ordinary
   * Session facts intentionally have no child-owned release binding. */
  preparationId: z.optional(nonEmptyString),
  mcpServers: z.record(nonEmptyString, ManagedMcpRelaySchema),
  mcpServerIdentities: z.record(nonEmptyString, ManagedMcpIdentitySchema),
  /** Present when Code Mode was enabled at selection. Maps deferred relay names to display names. */
  onDemandServers: z.optional(z.record(nonEmptyString, nonEmptyString)),
  mcpToolApprovalSettings: McpToolApprovalSettingsSchema,
  mcpToolPolicy: z.optional(asHostProtocolZod(McpToolLaunchPoliciesV1Schema)),
  mcpServersStrictMode: z.boolean(),
});
