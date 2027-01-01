import {
    defineProtocolArray,
    defineProtocolLiteral,
    defineProtocolObject,
    defineProtocolUnion,
    ScmHostingRepositoryIdentityV1ProtocolSchema,
} from '@happier-dev/plugin-sdk/protocol';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { PluginTargetedContributionSelectionV1Schema } from '@happier-dev/plugin-sdk/contributions';
import { PluginContributionIdentityV1Schema } from '@happier-dev/plugin-sdk/manifest';

import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from './bounds.js';
import { TriageCollisionScopeV1ProtocolSchema } from './identity.js';
import { TriageSelectedWorkspaceScopeV1Schema } from './workspace.js';
import { TriageConfiguredSourceInstanceV1Schema } from './instances.js';
import { TriageInitialScanPageV1Schema, TriageScanConnectedAccountInputV1Schema } from './operations.js';
import { TriageConfigureSourceOfferV1Schema } from './sourceAdministration.js';

/** The person's configured name, with the recognizable key for older rows. */
export function readTriageConfiguredSourceDisplayLabelV1(
    configured: ReturnType<typeof TriageConfiguredSourceInstanceV1Schema.parse>,
): string {
    return configured.locator?.displayLabel ?? configured.localInstanceKey;
}

/** The Action's target-local id. */
export const TRIAGE_SOURCES_READ_CONFIGURED_ACTION_LOCAL_ID_V1 = 'sources/read-configured-v1';
/**
 * The exact qualified ref a source Settings surface passes to
 * `hostApi.executeAction(...)`, exactly as the administration Action's ref is
 * passed. There is no private cross-plugin import, Action search, or second
 * transport (`CONTRACT.md` §3.0).
 */
export const TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1 = Object.freeze({
    pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
    localId: TRIAGE_SOURCES_READ_CONFIGURED_ACTION_LOCAL_ID_V1,
});

/**
 * The read half of caller-bound source administration.
 *
 * `sources/administer-v1` has four lifecycle arms, and three of them —
 * `reconfigure`, `remove`, and `reactivate` — name a `sourceInstanceId` the
 * caller must already hold. Nothing published one. A source Settings page could
 * therefore only ever ADD a source: it could not list what it had already
 * configured, so it could not offer to change or remove it, and three quarters
 * of the approved lifecycle was unreachable from the product.
 *
 * Plugin callers see only their own currently admitted source's instances.
 * Host agent/MCP/CLI callers may discover all admitted configured sources or
 * select an exact admitted source address. Selection never establishes caller
 * provenance or lets a plugin cross its own scope.
 *
 * This is a read. `sources/administer-v1` remains the sole writer; nothing here
 * creates, retires, reactivates, or reorders a row.
 */
export const TriageReadConfiguredSourceInstancesInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    source: PluginContributionIdentityV1Schema.optional(),
    /** Restrict this read to sources declaring Issue Watch support. */
    purpose: defineProtocolLiteral('issueWatch').optional(),
    /** Choose the Account workspace first, then admit the source at the selected Machine. */
    forReviewWorkspace: defineProtocolUnion([
        defineProtocolObject({
            kind: defineProtocolLiteral('workspaceChoices'),
            repository: ScmHostingRepositoryIdentityV1ProtocolSchema,
        }, { policy: 'closed' }),
        defineProtocolObject({
            kind: defineProtocolLiteral('source'),
            repository: ScmHostingRepositoryIdentityV1ProtocolSchema,
            repositoryScope: TriageCollisionScopeV1ProtocolSchema,
            credentialRef: QualifiedConnectedAccountRefSchema,
        }, { policy: 'closed' }),
    ]).optional(),
    /** Existing private tuple witness for currentness reads; never a new stored identity. */
    exact: TriageConfiguredSourceInstanceV1Schema.optional(),
    /** With a named source, also prepare this initial scan for its active connected Account instances. */
    initialScanPage: TriageInitialScanPageV1Schema.optional(),
}, { policy: 'closed' });
export type TriageReadConfiguredSourceInstancesInputV1 = ReturnType<
    typeof TriageReadConfiguredSourceInstancesInputV1Schema.parse
>;

/**
 * One configured instance of the calling source, with the one lifecycle fact
 * that decides which administration arm the Settings page may offer.
 *
 * `active` admits `reconfigure` and `remove`; `retired` admits `reactivate`.
 * The retirement REASON is deliberately absent: no approved flow branches on it,
 * and a Settings page that rendered "removed by you" versus "replaced by a
 * reconfiguration" would be presenting the target's own bookkeeping as source
 * state.
 *
 * `configured` is the exact value the target holds — the same
 * `TriageConfiguredSourceInstanceV1` it passes to `scan`, `get`, and `detail`.
 * The caller owns its own `configuration` token's encoding, so returning the
 * whole record is what lets a reconfiguration start from the current
 * configuration instead of from an empty form.
 */
export const TriageConfiguredSourceInstanceRecordV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    lifecycle: defineProtocolUnion([
        defineProtocolLiteral('active'),
        defineProtocolLiteral('retired'),
    ]),
    configured: TriageConfiguredSourceInstanceV1Schema,
    /** Opt-in scan input to pass unchanged. Credentials are opened by the source at execution. */
    sourceRead: TriageScanConnectedAccountInputV1Schema.optional(),
    /** Present when the current source admitted this Event's repository for Prepare. */
    prepareReviewWorkspaceSelection: PluginTargetedContributionSelectionV1Schema.optional(),
}, { policy: 'closed' });
export type TriageConfiguredSourceInstanceRecordV1 = ReturnType<
    typeof TriageConfiguredSourceInstanceRecordV1Schema.parse
>;

/**
 * `complete` means every instance this caller owns is named. `truncated` means
 * the bounded result could not carry them all — reusing the same honest
 * vocabulary `listInstances` and the aggregate list already answer with, rather
 * than letting the surplus vanish behind a page that looks finished.
 *
 * `invalidCaller` is the same refusal the administration Action returns for a
 * caller with no currently admitted V1 source contribution, and it is a settled
 * answer rather than a thrown error: a Settings page that has just been retired
 * must render a refusal, not a crash.
 */
export const TriageReadConfiguredSourceInstancesResultV1Schema = defineProtocolUnion([
    defineProtocolObject({
        kind: defineProtocolLiteral('read'),
        instances: defineProtocolArray(TriageConfiguredSourceInstanceRecordV1Schema),
        /** The admitted setup page for a selected source with no active instance. */
        configureSource: TriageConfigureSourceOfferV1Schema.optional(),
        /** Reachable workspaces of the selected Event's repository. */
        reviewWorkspaces: defineProtocolArray(TriageSelectedWorkspaceScopeV1Schema).optional(),
        status: defineProtocolUnion([
            defineProtocolLiteral('complete'),
            defineProtocolLiteral('truncated'),
        ]),
    }, { policy: 'closed' }),
    defineProtocolObject({
        kind: defineProtocolLiteral('invalidCaller'),
    }, { policy: 'closed' }),
]);
export type TriageReadConfiguredSourceInstancesResultV1 = ReturnType<
    typeof TriageReadConfiguredSourceInstancesResultV1Schema.parse
>;
