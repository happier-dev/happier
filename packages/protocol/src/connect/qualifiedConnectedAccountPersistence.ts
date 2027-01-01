import {
  defineProtocolObject,
  defineProtocolLiteral,
  defineProtocolUnion,
  defineProtocolString,
  type ProtocolComposableSchema,
} from '../plugins/actions/protocolComposableSchema.js';
import {
  PluginContributionIdentityV1Schema,
} from '../plugins/contributionIdentity.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { PluginSourceCustodyV1ProtocolSchema, pluginSourceCustodyV1Equal } from '../plugins/runtime/sourceCustody.js';
import type { ConnectedAccountActionFormSelectionV1 } from './connectedAccountPurposeBindings.js';
import { areTeamResourceConnectedServiceSelectionsEqual } from './teamResourceConnectedServiceSelectionIdentity.js';

export const HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1 = Object.freeze({
  pluginId: 'happier', localId: 'mcp-sign-in',
} as const);

/** Host services are reserved Connected Account identities, never Plugin ids. */
export const ConnectedAccountServiceIdentityV1Schema = defineProtocolUnion([
  PluginContributionIdentityV1Schema,
  defineProtocolObject({
    pluginId: defineProtocolLiteral(HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1.pluginId),
    localId: defineProtocolLiteral(HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1.localId),
  }, { policy: 'closed' }),
]);

/** Built-in host callbacks belong to the running host, not an installed plugin. */
const ConnectedAccountSourceCustodyV1ProtocolSchema = defineProtocolUnion([
  PluginSourceCustodyV1ProtocolSchema,
  defineProtocolObject({ kind: defineProtocolLiteral('host') }, { policy: 'closed' }),
]);
export const ConnectedAccountSourceCustodyV1Schema: ReturnType<typeof asProtocolZod<
  Parameters<typeof ConnectedAccountSourceCustodyV1ProtocolSchema.parse>[0],
  ReturnType<typeof ConnectedAccountSourceCustodyV1ProtocolSchema.parse>
>> = asProtocolZod(ConnectedAccountSourceCustodyV1ProtocolSchema);
export type ConnectedAccountSourceCustodyV1 = ReturnType<typeof ConnectedAccountSourceCustodyV1Schema.parse>;

export function connectedAccountSourceCustodyV1Equal(
  left: ConnectedAccountSourceCustodyV1,
  right: ConnectedAccountSourceCustodyV1,
): boolean {
  if (left.kind === 'host' || right.kind === 'host') return left.kind === right.kind;
  return pluginSourceCustodyV1Equal(left, right);
}

export const QualifiedConnectedAccountIdSchema = defineProtocolString({
  minLength: 1,
  maxLength: 256,
  pattern: '^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])',
});

/**
 * The annotation states the identity shape structurally rather than naming
 * `PluginContributionIdentityV1`. A public feature-protocol package composes
 * this schema through the SDK and emits its own declarations; a named
 * Protocol alias here would surface as `import("@happier-dev/protocol")` in
 * that package's `.d.ts`, which external authors never install. The shape is
 * still compiler-bound to `ConnectedAccountServiceIdentityV1Schema` below.
 */
export const QualifiedConnectedAccountRefSchema: ProtocolComposableSchema<{
  service: { pluginId: string; localId: string };
  accountId: string;
}> = defineProtocolObject({
  service: ConnectedAccountServiceIdentityV1Schema,
  accountId: QualifiedConnectedAccountIdSchema,
}, { policy: 'closed' });

/** Canonical portable JSON Schema projection of the qualified account ref. */
export const QualifiedConnectedAccountRefJsonSchema = /* @__PURE__ */ (() => QualifiedConnectedAccountRefSchema.jsonSchema)();

export type QualifiedConnectedAccountRef = ReturnType<typeof QualifiedConnectedAccountRefSchema.parse>;

/** What the personal binding owner actually selected, without opening credentials. */
export const ReviewedConnectedAccountV1Schema = defineProtocolObject({
  account: QualifiedConnectedAccountRefSchema,
  ownerAccountId: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });
export type ReviewedConnectedAccountV1 = ReturnType<typeof ReviewedConnectedAccountV1Schema.parse>;

/** Source-owned usage without a provider identity must never merge across qualified Accounts. */
export function buildQualifiedConnectedAccountLocalSubjectId(ref: QualifiedConnectedAccountRef): string {
  return JSON.stringify([ref.service.pluginId, ref.service.localId, ref.accountId]);
}

/** Whether a usage subject is a connected Account's own local subject rather than a provider account id. */
export function isQualifiedConnectedAccountLocalSubjectId(subjectId: string): boolean {
  try {
    const parsed: unknown = JSON.parse(subjectId);
    return Array.isArray(parsed) && parsed.length === 3 && parsed.every(part => typeof part === 'string' && part.length > 0);
  } catch {
    return false;
  }
}

/**
 * Whether the Account holds any account for `service`, whatever its health. This alone decides whether a credential
 * choice for the service offers a first connection: a broken account needs a reconnect (its own attention state),
 * never a second connection. It is not plugin setup's readiness: a plugin's required-account step is done only when
 * the purpose can run, so it also counts Team credential groups and leaves a signed-out account pending.
 */
export function holdsConnectedAccountForService(
  accounts: readonly Readonly<{ ref: QualifiedConnectedAccountRef }>[],
  service: Readonly<{ pluginId: string; localId: string }>,
): boolean {
  return findConnectedAccountRefForService(accounts, service) !== undefined;
}

/** Resolve the held account's reference when the caller needs the reconnect target. */
export function findConnectedAccountRefForService(
  accounts: readonly Readonly<{ ref: QualifiedConnectedAccountRef }>[],
  service: Readonly<{ pluginId: string; localId: string }>,
): QualifiedConnectedAccountRef | undefined {
  return accounts.find(({ ref }) => ref.service.pluginId === service.pluginId && ref.service.localId === service.localId)?.ref;
}

/** Exact identity for personal references and Team credential carriers. */
export function sameQualifiedConnectedAccountRef(
  left: ConnectedAccountActionFormSelectionV1,
  right: ConnectedAccountActionFormSelectionV1,
): boolean {
  if ('selection' in left) {
    return 'selection' in right
      && left.teamId === right.teamId
      && areTeamResourceConnectedServiceSelectionsEqual(left.selection, right.selection);
  }
  if ('selection' in right) return false;
  return left.service.pluginId === right.service.pluginId
    && left.service.localId === right.service.localId
    && left.accountId === right.accountId;
}
