import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import {
  createConnectedAccountEstablishedRuntimeOwner,
  createConnectedAccountPurposeMaterializer,
  createConnectedAccountPurposeTargetAccountListing,
  type ConnectedAccountEstablishedRuntimeRegistry,
  type ConnectedAccountRuntimeQuotaBase,
} from '@happier-dev/cli-common/connectedAccounts';
import { QualifiedConnectedAccountPurposeBindingsV1Schema, qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { readConnectedAccountAccessOnlyExpiryMsV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { ConnectedServiceCredentialRevisionV1, QualifiedConnectedAccountRef } from '@happier-dev/protocol';

import { createConnectedAccountPurposeBindingOwner } from '../purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createEstablishedAccountReadScope } from '../establishedAccountRead';
import { observeCurrentConnectedServiceMaterializationPhase } from '../materialize/materializationPhase';
import type { RestrictedDaemonSessionConnectedServiceGrant, RestrictedDaemonSessionTeamGrant } from '../../spawn/readRestrictedDaemonSessionEnvironment';
import { admitOpenedTeamDirectMaterial } from '../purposeBindings/teamDirectMaterialAdmission';

export type SessionGrantConnectedAccountAccess = Readonly<{
  profileId: string;
  credentialRevision: ConnectedServiceCredentialRevisionV1;
  expiresAtMs: number;
}>;

function outOfScope(): PluginError {
  return new PluginError({
    code: 'plugin_connected_account_binding_out_of_scope',
    message: 'Only the connected account granted to this Session can be used',
  });
}

type SessionGrantRuntimeReloadController<TRegistry> = Readonly<{
  acquireRuntimeRegistry(): Promise<Readonly<{ registry: TRegistry; release(): Promise<void> }>>;
  isRuntimeRegistryCurrent(registry: TRegistry): boolean;
}>;

export function createSessionGrantConnectedAccountRuntime<
  TQuota extends ConnectedAccountRuntimeQuotaBase,
  TRegistry extends ConnectedAccountEstablishedRuntimeRegistry<TQuota>,
>(findGrant: (account: QualifiedConnectedAccountRef) => RestrictedDaemonSessionConnectedServiceGrant | undefined,
  reloadController: SessionGrantRuntimeReloadController<TRegistry>, requesterAccountId?: string) {
  return createConnectedAccountEstablishedRuntimeOwner<TQuota, TRegistry>({
    reloadController,
    ...(requesterAccountId ? { requesterAccountId } : {}),
    readScope: createEstablishedAccountReadScope({}),
    // Grant content is opened plaintext; it is never an Account envelope.
    getAccountEncryptionMode: async () => 'plain',
    readCredential: async ({ ref }) => {
      const grant = findGrant(ref);
      return grant ? {
        ref: grant.account, revisionSemantics: 'revisioned', credentialRevision: grant.content.credentialRevision,
        authenticationModeId: grant.content.authenticationModeId,
        // The settings came with exactly this credential.
        configurationRevision: grant.content.configuration ? grant.content.credentialRevision : null,
        content: { t: 'plain', v: grant.content.payload }, metadata: { scopes: [] },
      } : null;
    },
    readConfiguration: async ({ target }) => {
      const grant = target.kind === 'account' ? findGrant(target.ref) : undefined;
      const { configuration, credentialRevision, authenticationModeId } = grant?.content ?? {};
      return grant && configuration && credentialRevision && authenticationModeId ? {
        target: { kind: 'account', ref: grant.account }, revisionSemantics: 'revisioned', credentialRevision, authenticationModeId,
        configurationRevision: credentialRevision, configurationContent: { t: 'plain', v: { ...configuration, secretRefs: {} } },
      } : null;
    },
    configuration: {
      read: async () => null,
      secrets: {
        admit: async () => undefined,
        read: async () => null,
        has: async () => false,
      },
    },
    openContent: ({ envelope }) => {
      if (envelope.t !== 'plain') throw outOfScope();
      return envelope.v;
    },
    sealCredentialContent: () => { throw outOfScope(); },
    observePhase: observeCurrentConnectedServiceMaterializationPhase,
  });
}

/**
 * The connected accounts of one Restricted Session birth, read only from the
 * Session's own grants. The incumbent purpose-binding and established-runtime
 * owners run unchanged on top of them: the provider runtime materializes the
 * granted credential, and nothing here lists, reads or writes any Account.
 * The Machine never refreshes a granted credential. A member's direct Team pick materializes from
 * the material their own device opened for this Session; it is never re-read here.
 */
export function createSessionGrantConnectedAccounts<TRegistry extends ConnectedAccountEstablishedRuntimeRegistry>(input: Readonly<{
  grants: ReadonlyMap<string, RestrictedDaemonSessionConnectedServiceGrant>;
  registry: TRegistry;
  /** The person the accounts were lent for. */
  requesterAccountId?: string;
  teamCredentials?: readonly Readonly<{
    pick: Pick<RestrictedDaemonSessionTeamGrant['pick'], 'resourceId' | 'slot'>;
    disclosedMember: RestrictedDaemonSessionTeamGrant['disclosedMember'];
    content: RestrictedDaemonSessionTeamGrant['content'];
  }>[];
  teamCredentialConsumer?: 'execution_run';
  reloadController: Readonly<{
    acquireRuntimeRegistry(): Promise<Readonly<{ registry: TRegistry; release(): Promise<void> }>>;
    isRuntimeRegistryCurrent(registry: TRegistry): boolean;
  }>;
}>) {
  const grants = [...input.grants.values()];
  const findGrant = (account: QualifiedConnectedAccountRef) =>
    grants.find(grant => sameQualifiedConnectedAccountRef(grant.account, account));
  const established = createSessionGrantConnectedAccountRuntime(findGrant, input.reloadController, input.requesterAccountId);
  const listing = createConnectedAccountPurposeTargetAccountListing({
    async readTargetAccountInventory({ target, signal }) {
      signal.throwIfAborted();
      const grant = target.kind === 'account' ? findGrant(target.account) : undefined;
      // This inventory can only describe the exact sign-in already lent to this work.
      return { entries: grant ? [{
        account: grant.account, displayName: grant.account.accountId, state: 'connected',
      }] : [] };
    },
    resolveConnectedAccountEndpoints: established.readConfiguredEndpoints,
  });
  const owner = createConnectedAccountPurposeBindingOwner({
    // The lender's own computer renews and pauses a granted account.
    readAccountRuntime: () => null,
    store: Object.freeze({
      async read() { return QualifiedConnectedAccountPurposeBindingsV1Schema.parse({ v: 1, bindings: [] }); },
      async update() { throw outOfScope(); },
      subscribe() { return Object.freeze({ dispose() {} }); },
    }),
    async selectTarget() { throw outOfScope(); },
    async resolveTarget(target) {
      const grant = target.kind === 'account' ? findGrant(target.account) : undefined;
      return grant ? Object.freeze({ displayName: grant.account.accountId, account: grant.account }) : null;
    },
    materializeAccount: createConnectedAccountPurposeMaterializer(established),
    async openTeamDirect({ consumer, origin, account, signal }) {
      signal.throwIfAborted();
      const grant = consumer.kind === (input.teamCredentialConsumer ?? 'session') ? input.teamCredentials?.find(({ pick, disclosedMember }) =>
        pick.resourceId === origin.resourceId && pick.slot.kind === 'connected_service_purpose'
        && qualifiedPurposeKey(pick.slot.purpose) === qualifiedPurposeKey(origin.purpose)
        && sameQualifiedConnectedAccountRef(disclosedMember, origin.disclosedMember)) : undefined;
      if (!grant) throw outOfScope();
      return admitOpenedTeamDirectMaterial({ establishedRuntimeOwner: established, account,
        opened: { ok: true, payload: grant.content.payload } });
    },
    projectTargetAccounts: listing.projectTargetAccounts,
    async assertTargetAccountMaterializable() { throw outOfScope(); },
    async resolveCredentialRevision(account) {
      return findGrant(account)?.content.credentialRevision ?? null;
    },
  });
  const credentialRevisionsByServiceId = new Map<string, ConnectedServiceCredentialRevisionV1>();
  const access = new Map<string, SessionGrantConnectedAccountAccess>();
  for (const [serviceId, { account, content }] of input.grants) {
    credentialRevisionsByServiceId.set(serviceId, content.credentialRevision);
    const contribution = input.registry.connectedAccountContributions?.describe(account.service);
    const declaration = contribution?.descriptor.authentication.modes.find(
      mode => mode.id === content.authenticationModeId,
    )?.accessOnlyExport;
    if (!declaration) continue;
    const expiresAtMs = readConnectedAccountAccessOnlyExpiryMsV1(declaration, content.payload);
    // A token that doesn't run out never ends the Session's access.
    if (expiresAtMs === null || expiresAtMs === Infinity) continue;
    access.set(serviceId, Object.freeze({
      profileId: account.accountId, credentialRevision: content.credentialRevision, expiresAtMs,
    }));
  }
  const accessByServiceId: ReadonlyMap<string, SessionGrantConnectedAccountAccess> = access;
  return Object.freeze({ owner, credentialRevisionsByServiceId, accessByServiceId });
}

export type SessionGrantConnectedAccounts = ReturnType<typeof createSessionGrantConnectedAccounts>;

/** For another person's Session whose start lent no account, or whose lent accounts ended with a restart of this daemon. */
export const noConnectedAccountsOwner = createSessionGrantConnectedAccounts({ grants: new Map(), registry: {},
  reloadController: { acquireRuntimeRegistry: async () => { throw outOfScope(); }, isRuntimeRegistryCurrent: () => false } }).owner;
