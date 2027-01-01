import { defineTriageStringUnionV1 } from './strings.js';
import { triageListSourceSchemasV1 } from './listSourceSchemaInstances.js';
import { TriageSourceFailureV1Schema } from './diagnostics.js';
import type { PluginTargetedContributionSelectionV1 } from '@happier-dev/plugin-sdk/contributions';
import { ScmComparisonSourceProtocolSchema } from '@happier-dev/plugin-sdk/scm';
import {
    defineProtocolLiteral,
    defineProtocolJsonValue,
    defineProtocolNumber,
    defineProtocolObject,
    defineProtocolUnion,
    ScmHostingRepositoryIdentityV1ProtocolSchema,
    type ProtocolComposableSchema,
    type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';

import {
    TRIAGE_REVIEW_WORKSPACE_REFUSED_REASONS_V1,
    TRIAGE_REVIEW_WORKSPACE_STALE_REASONS_V1,
    TRIAGE_REVIEW_WORKSPACE_UNAVAILABLE_REASONS_V1,
} from './bounds.js';
import {
    TriageCollisionScopeV1ProtocolSchema,
    TriageEntryLocatorV1Schema,
    TriageEntryRefV1Schema,
    TriageIdentifierV1ProtocolSchema,
    TriageLocationV1ProtocolSchema,
    TriageTextV1ProtocolSchema,
    type TriageEntryLocatorV1,
    type TriageEntryRefV1,
} from './identity.js';
import {
    TriageConfiguredSourceConnectedAccountInstanceV1Schema,
    TriageConfiguredSourceCredentialInstanceV1Schema,
    TriageConfiguredSourceInstanceV1Schema,
    type TriageConfiguredSourceInstanceV1,
} from './instances.js';

/**
 * A closed transport projection of the incumbent user-selected saved-workspace
 * scope arm. It is not a new SCM repository-context identity, a workspace id,
 * or a second selector: the Triage Session flow projects only the exact user
 * choice for this one invocation (`CONTRACT.md` §5.3).
 */
export const TriageSelectedWorkspaceScopeV1Schema = defineProtocolObject({
    serverId: TriageIdentifierV1ProtocolSchema,
    machineId: TriageIdentifierV1ProtocolSchema,
    rootPath: TriageLocationV1ProtocolSchema,
}, { policy: 'closed' });
export type TriageSelectedWorkspaceScopeV1 = ReturnType<
    typeof TriageSelectedWorkspaceScopeV1Schema.parse
>;

/** An Event starter names the source and workspace before any pull request exists. */
export const TriageEventPrepareReviewWorkspaceRequestV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('eventSource'),
    instance: TriageConfiguredSourceConnectedAccountInstanceV1Schema,
    repository: ScmHostingRepositoryIdentityV1ProtocolSchema,
    repositoryScope: TriageCollisionScopeV1ProtocolSchema,
    workspace: TriageSelectedWorkspaceScopeV1Schema,
}, { policy: 'closed' });
export type TriageEventPrepareReviewWorkspaceRequestV1 = ReturnType<
    typeof TriageEventPrepareReviewWorkspaceRequestV1Schema.parse
>;

/** Retain the admitted selection without an interactive credential carrier. */
export function projectTriageEventPrepareReviewWorkspaceSelectionV1(
    request: TriageEventPrepareReviewWorkspaceRequestV1,
    selection: PluginTargetedContributionSelectionV1,
) {
    const { account, purpose } = request.instance.binding;
    return {
        selection,
        input: { ...request, instance: { ...request.instance, binding: { purpose } } },
        credentialRef: account,
    };
}

/**
 * The source-owned PR revision facts that one authoritative provider read can
 * publish. The observation timestamp belongs to the target, so the scan/get
 * snapshot carries this exact three-field projection and preparation combines
 * it with the target stamp below.
 */
const { triagePullRequestReviewRevisionFieldsV1 } = triageListSourceSchemasV1;
export const { TriagePullRequestReviewRevisionV1Schema } = triageListSourceSchemasV1;
export type TriagePullRequestReviewRevisionV1 = ReturnType<
    typeof TriagePullRequestReviewRevisionV1Schema.parse
>;

/**
 * The target-stamped provider revision this preparation was asked to match.
 * The source verifies the exact revision before local materialization. Normal
 * starts require the live revision. Admitted occurrences retain their revision
 * (`CONTRACT.md` §5.3, §5.4).
 */
export const TriageReviewWorkspaceObservedRevisionV1Schema = defineProtocolObject({
    ...triagePullRequestReviewRevisionFieldsV1,
    pinnedOccurrence: defineProtocolLiteral(true).optional(),
    observedAtMs: defineProtocolNumber({ integer: true }),
}, { policy: 'closed' });
export type TriageReviewWorkspaceObservedRevisionV1 = ReturnType<
    typeof TriageReviewWorkspaceObservedRevisionV1Schema.parse
>;

/**
 * Emitted only after the source resolves the prepared local HEAD. Triage may
 * project these facts to the already selected Session target but never derives
 * currentness itself, and `preservedStale` never authorizes review start
 * (`CONTRACT.md` §5.3, §5.4).
 */
export const TriageReviewWorkspaceCurrentnessV1Schema = defineProtocolUnion([
    defineProtocolObject({
        kind: defineProtocolLiteral('currentAtObservedHead'),
    }, { policy: 'closed' }),
    defineProtocolObject({
        kind: defineProtocolLiteral('movedToObservedHead'),
        fromSha: TriageIdentifierV1ProtocolSchema,
        observedHeadSha: TriageIdentifierV1ProtocolSchema,
        /** Where the superseded local work remains reachable. */
        recoveryRef: TriageIdentifierV1ProtocolSchema,
    }, { policy: 'closed' }),
    defineProtocolObject({
        kind: defineProtocolLiteral('preservedStale'),
        resolvedHeadSha: TriageIdentifierV1ProtocolSchema,
        observedHeadSha: TriageIdentifierV1ProtocolSchema,
        reason: defineTriageStringUnionV1(TRIAGE_REVIEW_WORKSPACE_STALE_REASONS_V1),
    }, { policy: 'closed' }),
]);
export type TriageReviewWorkspaceCurrentnessV1 = ReturnType<
    typeof TriageReviewWorkspaceCurrentnessV1Schema.parse
>;

/** Provider-owned occurrence identity and routing; saved source and workspace choices remain separate. */
export const TriagePullRequestReviewTargetV1Schema = defineProtocolObject({
    entryRef: TriageEntryRefV1Schema,
    lastKnownLocator: TriageEntryLocatorV1Schema,
    comparisonSource: ScmComparisonSourceProtocolSchema,
    /** Present when the provider sealed both comparison endpoints at the Event. */
    occurrenceNativeRevision: TriageIdentifierV1ProtocolSchema.optional(),
}, { policy: 'closed' });
export type TriagePullRequestReviewTargetV1 = ReturnType<typeof TriagePullRequestReviewTargetV1Schema.parse>;

/**
 * The optional source-owned preparation request. An omitted `workspace` means no
 * user-selected workspace and returns `workspaceRequired` without a filesystem
 * probe; the `AbortSignal` is execution options, never serialized input
 * (`CONTRACT.md` §5.3).
 */
const triagePrepareReviewWorkspaceInputFieldsV1 = {
    entryRef: TriageEntryRefV1Schema,
    /**
     * The source's newest opaque route for this exact row. Account-scoped
     * instances cannot reconstruct a provider repository from public identity,
     * so this is carried under the same locator-only rule as `get`.
     */
    lastKnownLocator: TriageEntryLocatorV1Schema,
    observed: TriageReviewWorkspaceObservedRevisionV1Schema,
    workspace: TriageSelectedWorkspaceScopeV1Schema.optional(),
} as const;
export const TriagePrepareReviewWorkspaceInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    instance: TriageConfiguredSourceInstanceV1Schema,
    ...triagePrepareReviewWorkspaceInputFieldsV1,
}, { policy: 'closed' });
export const TriagePrepareReviewWorkspaceConnectedAccountInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    instance: TriageConfiguredSourceConnectedAccountInstanceV1Schema,
    ...triagePrepareReviewWorkspaceInputFieldsV1,
}, { policy: 'closed' });
export const TriagePrepareReviewWorkspaceCredentialInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    instance: TriageConfiguredSourceCredentialInstanceV1Schema,
    ...triagePrepareReviewWorkspaceInputFieldsV1,
}, { policy: 'closed' });
export type TriagePrepareReviewWorkspaceInputV1 = ReturnType<
    typeof TriagePrepareReviewWorkspaceInputV1Schema.parse
>;

/**
 * The one projection into the source-owned workspace operation input.
 *
 * The UI selection draft, the daemon's selected-input correspondence check,
 * and the eventual source execution all cross this exact boundary. Keeping the
 * projection here prevents those three callers from independently deciding
 * whether `v`, workflow-only fields, or an empty workspace selection belong on
 * the source wire. A missing user selection is omission: it is not an explicit
 * JSON value the source can mistake for a selected workspace.
 */
export function projectTriagePrepareReviewWorkspaceInputV1(input: Readonly<{
    instance: TriageConfiguredSourceInstanceV1;
    entryRef: TriageEntryRefV1;
    lastKnownLocator: TriageEntryLocatorV1;
    observed: TriageReviewWorkspaceObservedRevisionV1;
    workspace?: TriageSelectedWorkspaceScopeV1 | null;
}>): TriagePrepareReviewWorkspaceInputV1 {
    return TriagePrepareReviewWorkspaceInputV1Schema.parse({
        v: 1,
        instance: input.instance,
        entryRef: input.entryRef,
        lastKnownLocator: input.lastKnownLocator,
        observed: input.observed,
        ...(input.workspace == null ? {} : { workspace: input.workspace }),
    });
}

/**
 * Only `prepared` reaches Session composition. `created` is the sole rollback
 * authority; `repositoryPath` is the prepared local result and `branch` is
 * display/workspace data that Triage never normalizes (`CONTRACT.md` §5.3).
 */
const preparedReviewWorkspace = defineProtocolObject({
    kind: defineProtocolLiteral('prepared'),
    repositoryPath: TriageLocationV1ProtocolSchema,
    branch: TriageTextV1ProtocolSchema,
    created: defineProtocolUnion([
        defineProtocolLiteral(true),
        defineProtocolLiteral(false),
    ]),
    currentness: TriageReviewWorkspaceCurrentnessV1Schema,
    /**
     * An opaque transport of the canonical SCM pull-request
     * reference. Its parser stays at the SCM/Reviews producer: Triage and
     * sources must not grow a second `ScmPullRequestReference` grammar.
     */
    pullRequest: defineProtocolJsonValue(),
    comparisonSource: ScmComparisonSourceProtocolSchema.optional(),
    /** The author this source's own pull request read names as a bot; its event may not say. */
    reviewAuthor: defineProtocolObject({
        id: TriageIdentifierV1ProtocolSchema,
        kind: defineProtocolLiteral('bot'),
    }, { policy: 'closed' }).optional(),
}, { policy: 'closed' });
export interface TriagePreparedReviewWorkspaceV1 extends ProtocolSchemaOutput<typeof preparedReviewWorkspace> {}
const preparedReviewWorkspaceSchema: ProtocolComposableSchema<TriagePreparedReviewWorkspaceV1> = preparedReviewWorkspace;

export const TriagePrepareReviewWorkspaceResultV1Schema = defineProtocolUnion([
    preparedReviewWorkspaceSchema,
    defineProtocolObject({
        kind: defineProtocolLiteral('workspaceRequired'),
    }, { policy: 'closed' }),
    defineProtocolObject({
        kind: defineProtocolLiteral('workspaceMismatch'),
        failure: TriageSourceFailureV1Schema.optional(),
    }, { policy: 'closed' }),
    defineProtocolObject({
        kind: defineProtocolLiteral('unsupported'),
    }, { policy: 'closed' }),
    defineProtocolObject({
        kind: defineProtocolLiteral('unavailable'),
        failure: TriageSourceFailureV1Schema.optional(),
        reason: defineTriageStringUnionV1(TRIAGE_REVIEW_WORKSPACE_UNAVAILABLE_REASONS_V1),
    }, { policy: 'closed' }),
    defineProtocolObject({
        kind: defineProtocolLiteral('refused'),
        failure: TriageSourceFailureV1Schema.optional(),
        reason: defineTriageStringUnionV1(TRIAGE_REVIEW_WORKSPACE_REFUSED_REASONS_V1),
    }, { policy: 'closed' }),
]);
export type TriagePrepareReviewWorkspaceResultV1 = ReturnType<
    typeof TriagePrepareReviewWorkspaceResultV1Schema.parse
>;

/**
 * Final source-owned verification of a prepared workspace or accepted checkout.
 * It repeats the exact selected source, provider revision and saved-workspace
 * scope. A prior preparation carries its opaque provider reference; an accepted
 * checkout carries only its path and obtains that reference from the source's
 * authoritative reread. Both require canonical native checkout verification.
 */
const priorPreparation = defineProtocolObject({
    repositoryPath: TriageLocationV1ProtocolSchema,
    pullRequest: defineProtocolJsonValue(),
}, { policy: 'closed' });
export interface TriagePriorReviewWorkspacePreparationV1 extends ProtocolSchemaOutput<typeof priorPreparation> {}
const priorPreparationSchema: ProtocolComposableSchema<TriagePriorReviewWorkspacePreparationV1> = priorPreparation;

const triageVerifyReviewWorkspaceInputFieldsV1 = {
    entryRef: TriageEntryRefV1Schema,
    lastKnownLocator: TriageEntryLocatorV1Schema,
    observed: TriageReviewWorkspaceObservedRevisionV1Schema,
    workspace: TriageSelectedWorkspaceScopeV1Schema,
    prepared: defineProtocolUnion([
        priorPreparationSchema,
        defineProtocolObject({
            kind: defineProtocolLiteral('acceptedCheckout'),
            repositoryPath: TriageLocationV1ProtocolSchema,
        }, { policy: 'closed' }),
    ]),
} as const;
export const TriageVerifyReviewWorkspaceInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    instance: TriageConfiguredSourceInstanceV1Schema,
    ...triageVerifyReviewWorkspaceInputFieldsV1,
}, { policy: 'closed' });
export const TriageVerifyReviewWorkspaceConnectedAccountInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    instance: TriageConfiguredSourceConnectedAccountInstanceV1Schema,
    ...triageVerifyReviewWorkspaceInputFieldsV1,
}, { policy: 'closed' });
export const TriageVerifyReviewWorkspaceCredentialInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    instance: TriageConfiguredSourceCredentialInstanceV1Schema,
    ...triageVerifyReviewWorkspaceInputFieldsV1,
}, { policy: 'closed' });
export type TriageVerifyReviewWorkspaceInputV1 = ReturnType<
    typeof TriageVerifyReviewWorkspaceInputV1Schema.parse
>;

/**
 * The provider and canonical SCM owner jointly verify the final start facts.
 * No failing arm returns a replacement path or silently refreshes the user's
 * selection.
 */
const verifiedReviewWorkspace = defineProtocolObject({
    kind: defineProtocolLiteral('verified'),
    pullRequest: defineProtocolJsonValue(),
}, { policy: 'closed' });
export interface TriageVerifiedReviewWorkspaceV1 extends ProtocolSchemaOutput<typeof verifiedReviewWorkspace> {}
const verifiedReviewWorkspaceSchema: ProtocolComposableSchema<TriageVerifiedReviewWorkspaceV1> = verifiedReviewWorkspace;

export const TriageVerifyReviewWorkspaceResultV1Schema = defineProtocolUnion([
    verifiedReviewWorkspaceSchema,
    defineProtocolObject({
        kind: defineProtocolLiteral('workspaceMismatch'),
        failure: TriageSourceFailureV1Schema.optional(),
    }, { policy: 'closed' }),
    defineProtocolObject({
        kind: defineProtocolLiteral('unavailable'),
        failure: TriageSourceFailureV1Schema.optional(),
        reason: defineTriageStringUnionV1(TRIAGE_REVIEW_WORKSPACE_UNAVAILABLE_REASONS_V1),
    }, { policy: 'closed' }),
    defineProtocolObject({
        kind: defineProtocolLiteral('refused'),
        failure: TriageSourceFailureV1Schema.optional(),
        reason: defineTriageStringUnionV1(TRIAGE_REVIEW_WORKSPACE_REFUSED_REASONS_V1),
    }, { policy: 'closed' }),
]);
export type TriageVerifyReviewWorkspaceResultV1 = ReturnType<
    typeof TriageVerifyReviewWorkspaceResultV1Schema.parse
>;
