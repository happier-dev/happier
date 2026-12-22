import { resolveMtlsHomeAdmissionForDecisions } from "@/app/auth/methods/mtlsHomeAdmission";
import { normalizeAuthMethodId } from '@happier-dev/protocol/auth/providers';
import { normalizeTeamAuthenticationPolicyV1, TeamAuthenticationPolicyV1Schema, type TeamAcceptedAuthenticationV1 } from '@happier-dev/protocol/auth/entry';
import { captureHomeAuthenticationAvailabilityInTx, type HomeAuthenticationAvailabilityCapture } from "@/app/auth/methods/effectiveHomeAuthMethods";
import { resolveAuthMethodRegistry } from "@/app/auth/methods/registry";
import { readTeamAuthenticationConnectionDescriptorsInTx } from "@/app/auth/providers/identityProviderCatalog";
import { readIdentityProviderInstancePresentationsByIdsInTx, type IdentityProviderInstanceReadResult } from "@/app/auth/providers/managed/identityProviderInstanceLifecycle";
import type { HomeGovernancePolicyRecord } from "@/app/home/governance/governancePolicy";
import { resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";
import { teamIdentityConnectionReferenceKey } from "@/app/teams/identity/teamIdentityConnectionLifecycle";
import type { Tx } from "@/storage/inTx";

export type ResolvedTeamAuthenticationPolicy =
    | Readonly<{ status: "inherit" }>
    | Readonly<{ status: "unavailable" }>
    | Readonly<{
        status: "restricted";
        choices: readonly Readonly<{
            reference: TeamAcceptedAuthenticationV1;
            availability: "usable" | "unavailable";
        }>[];
    }>;

function sameReference(left: TeamAcceptedAuthenticationV1, right: TeamAcceptedAuthenticationV1): boolean {
    // Provider method IDs resolve through the one canonical method-id identity
    // (`normalizeAuthMethodId`), so two references to the same method written
    // with different case or surrounding whitespace are the same choice.
    // Team connection IDs are exact opaque identities and compare exactly.
    return left.kind === right.kind && (left.kind === "home_method"
        ? normalizeAuthMethodId(left.methodId) === (right.kind === "home_method" ? normalizeAuthMethodId(right.methodId) : undefined)
        : left.connectionId === (right.kind === "team_connection" ? right.connectionId : undefined));
}

/**
 * Resolves configured selectors without discarding unavailable rows. Candidate
 * availability must come from the canonical Home-method and same-Team connection
 * owners in the caller's transaction; this function does not grant availability.
 */
export function resolveTeamAuthenticationPolicy(input: Readonly<{
    policy: unknown;
    homeMethods: readonly Readonly<{ id: string; available: boolean }>[];
    teamConnections: readonly Readonly<{ id: string; available: boolean }>[];
}>): ResolvedTeamAuthenticationPolicy {
    if (input.policy === null) return { status: "inherit" };
    const parsed = TeamAuthenticationPolicyV1Schema.safeParse(input.policy);
    if (!parsed.success) return { status: "unavailable" };
    const normalized = normalizeTeamAuthenticationPolicyV1(parsed.data);
    if (normalized === null) return { status: "inherit" };

    // Provider method IDs carry one canonical identity everywhere else in this
    // module (`sameReference`) and in operation qualification. Join on that same
    // normalized form so a stored mixed-case or whitespace-padded selector is
    // not reported unavailable; connection IDs stay exact opaque identities.
    const availableHomeMethods = new Set(
        input.homeMethods.filter((method) => method.available).map((method) => normalizeAuthMethodId(method.id)),
    );
    const availableConnections = new Set(
        input.teamConnections.filter((connection) => connection.available).map((connection) => connection.id),
    );
    return {
        status: "restricted",
        choices: normalized.accepted.map((reference) => ({
            reference,
            availability: (reference.kind === "home_method"
                ? availableHomeMethods.has(normalizeAuthMethodId(reference.methodId))
                : availableConnections.has(reference.connectionId))
                ? "usable" as const
                : "unavailable" as const,
        })),
    };
}

/** What the current Home/Team catalog reads say about one accepted reference. */
export type TeamAcceptedChoiceFacts =
    | Readonly<{
        kind: "home_method";
        native: boolean;
        /** The effective Home decision currently enables at least one action. */
        offered: boolean;
        instanceUnreadable: boolean;
        /** The Home provider catalog currently lists the method (native methods need no descriptor). */
        descriptorOffered: boolean;
    }>
    | Readonly<{
        kind: "team_connection";
        connectionUnreadable: boolean;
        connected: boolean;
        /** The Team provider catalog currently lists the connection's provider. */
        descriptorOffered: boolean;
    }>;

export type TeamAcceptedChoiceAvailability = "usable" | "unavailable" | "unreadable";

/**
 * The one answer to "is this accepted reference currently usable?", shared by the
 * policy resolver (entry, administration, activation) and the credential
 * qualifier so the Team page can never offer a choice the qualifier rejects, or
 * hide one it would accept.
 *
 * `unreadable` is reserved for a fact its read owner reported it could not read.
 * A reference the catalog simply does not offer — a disabled Home method, a
 * provider kind the Home narrowed away, a disconnected connection — is
 * `unavailable`: not a way in right now, but it neither hides the Team's other
 * accepted alternatives nor turns a satisfiable policy into an unavailable one.
 */
export function resolveTeamAcceptedChoiceAvailability(
    facts: TeamAcceptedChoiceFacts,
): TeamAcceptedChoiceAvailability {
    if (facts.kind === "home_method") {
        if (facts.instanceUnreadable) return "unreadable";
        if (!facts.offered) return "unavailable";
        return facts.native || facts.descriptorOffered ? "usable" : "unavailable";
    }
    if (facts.connectionUnreadable) return "unreadable";
    return facts.connected && facts.descriptorOffered ? "usable" : "unavailable";
}

/**
 * The one set-level reduction over `resolveTeamAcceptedChoiceAvailability`,
 * shared by the policy resolver and the credential qualifier so one accepted
 * alternative can never be judged differently on the two paths.
 *
 * A policy is a disjunction: any currently usable alternative satisfies it. An
 * `unreadable` alternative is therefore only decisive when nothing else is
 * usable — then the policy's current state is genuinely unknown and both owners
 * fail closed. It must never hide the Team's other accepted alternatives, which
 * is exactly what `resolveTeamAcceptedChoiceAvailability` already documents.
 */
export function reduceTeamAcceptedChoiceAvailabilities<T>(
    availability: readonly (readonly [T, TeamAcceptedChoiceAvailability])[],
): Readonly<{ status: "readable"; usable: readonly T[] }> | Readonly<{ status: "unreadable" }> {
    const usable = availability.flatMap(([choice, value]) => value === "usable" ? [choice] : []);
    if (usable.length === 0 && availability.some(([, value]) => value === "unreadable")) {
        return { status: "unreadable" };
    }
    return { status: "readable", usable };
}

export function hasUsableTeamAuthenticationChoiceOtherThan(
    resolution: Extract<ResolvedTeamAuthenticationPolicy, { status: "restricted" }>,
    excluded: TeamAcceptedAuthenticationV1,
): boolean {
    return resolution.choices.some((choice) => choice.availability === "usable"
        && !sameReference(choice.reference, excluded));
}

/** A proposed restricted policy must leave its editor one currently usable way back in. */
export type TeamAuthenticationPolicyActivationReadiness =
    | "ready"
    | "provider_test_required"
    | "unavailable";

export type TeamAuthenticationPolicyAccountFacts = Readonly<{
    usableHomeMethodIds: readonly string[];
    usableTeamConnectionIds: readonly string[];
}>;

export type ResolvedTeamAuthenticationPolicyInTx = Readonly<{
    resolution: ResolvedTeamAuthenticationPolicy;
    activationReadiness: TeamAuthenticationPolicyActivationReadiness;
}>;

export type CapturedTeamAuthenticationPolicyFacts =
    | Readonly<{ kind: "fixed"; result: ResolvedTeamAuthenticationPolicyInTx }>
    | Readonly<{
        kind: "restricted";
        policy: unknown;
        homeMethodAvailability: readonly (readonly [string, TeamAcceptedChoiceAvailability])[];
        teamConnectionAvailability: readonly (readonly [string, TeamAcceptedChoiceAvailability])[];
        qualifiedReferences: readonly TeamAcceptedAuthenticationV1[];
    }>;

/**
 * Captures the database-backed Home/Team provider & connection availability for a batch of
 * Team authentication policies in O(1) set reads inside one transaction, so multi-Team
 * projections (such as Account profile linked-identity management) never fan out O(teams).
 */
export async function captureTeamAuthenticationPolicyFactsBatchInTx(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        teams: readonly Readonly<{ teamId: string; policy: unknown }>[];
        /** Share one Home availability capture across current/after-removal comparisons. */
        homeAvailability?: HomeAuthenticationAvailabilityCapture;
        /** Already captured Home governance policy to avoid re-reading the singleton row. */
        homeGovernancePolicy?: HomeGovernancePolicyRecord;
        /** Already loaded IdentityProviderInstance presentations in this transaction. */
        preloadedInstances?: ReadonlyMap<string, IdentityProviderInstanceReadResult>;
        /** A server-validated invitation may activate Home provisioning choices. */
        admission?: Readonly<{ kind: "team_invitation" }>;
        emailDeliveryReady?: boolean;
    }>,
): Promise<readonly CapturedTeamAuthenticationPolicyFacts[]> {
    if (input.teams.length === 0) return [];
    const structuralByIndex = input.teams.map((team) =>
        resolveTeamAuthenticationPolicy({
            policy: team.policy,
            homeMethods: [],
            teamConnections: [],
        }),
    );
    const restrictedIndices: number[] = [];
    const acceptedHomeMethodIdsSet = new Set<string>();
    const connectionReferences: Array<Readonly<{ teamId: string; id: string }>> = [];
    for (let index = 0; index < input.teams.length; index += 1) {
        const structural = structuralByIndex[index]!;
        if (structural.status !== "restricted") continue;
        restrictedIndices.push(index);
        const teamId = input.teams[index]!.teamId;
        for (const choice of structural.choices) {
            if (choice.reference.kind === "home_method") {
                acceptedHomeMethodIdsSet.add(normalizeAuthMethodId(choice.reference.methodId));
            } else {
                connectionReferences.push({ teamId, id: choice.reference.connectionId });
            }
        }
    }
    const results: CapturedTeamAuthenticationPolicyFacts[] = structuralByIndex.map((structural) => ({
        kind: "fixed",
        result: {
            resolution: structural,
            activationReadiness: resolveTeamAuthenticationPolicyActivationReadiness(structural, []),
        },
    }));
    if (restrictedIndices.length === 0) return results;

    const acceptedHomeMethodIds = [...acceptedHomeMethodIdsSet];
    const missingInstanceIds = input.preloadedInstances
        ? acceptedHomeMethodIds.filter((id) => !input.preloadedInstances!.has(id))
        : acceptedHomeMethodIds;
    const [homeAvailability, fetchedInstances, connectionDescriptors] = await Promise.all([
        input.homeAvailability ?? captureHomeAuthenticationAvailabilityInTx(tx, {
            env: input.env,
            ...(input.homeGovernancePolicy === undefined ? {} : { homeGovernancePolicy: input.homeGovernancePolicy }),
            ...(input.admission ? { admission: input.admission } : {}),
            ...(input.emailDeliveryReady === undefined
                ? {}
                : { emailDeliveryReady: input.emailDeliveryReady }),
        }),
        missingInstanceIds.length > 0
            ? readIdentityProviderInstancePresentationsByIdsInTx(tx, { ids: missingInstanceIds })
            : Promise.resolve(new Map<string, IdentityProviderInstanceReadResult>()),
        connectionReferences.length > 0
            ? readTeamAuthenticationConnectionDescriptorsInTx(tx, {
                env: input.env,
                references: connectionReferences,
            })
            : Promise.resolve(new Map()),
    ]);
    const instances: ReadonlyMap<string, IdentityProviderInstanceReadResult> = input.preloadedInstances
        ? (fetchedInstances.size === 0
            ? input.preloadedInstances
            : new Map([...input.preloadedInstances, ...fetchedInstances]))
        : fetchedInstances;
    const { effectiveHome, providerDescriptors: homeDescriptors } = homeAvailability;
    if (effectiveHome.status !== "ready") {
        const resolution: ResolvedTeamAuthenticationPolicy = { status: "unavailable" };
        const unavailable: CapturedTeamAuthenticationPolicyFacts = {
            kind: "fixed",
            result: {
                resolution,
                activationReadiness: resolveTeamAuthenticationPolicyActivationReadiness(resolution, []),
            },
        };
        for (const index of restrictedIndices) results[index] = unavailable;
        return results;
    }

    const hasPublicServerUrl = Boolean(resolveConfiguredPublicServerUrl(input.env));
    const nativeMethodIds = new Set(resolveAuthMethodRegistry(input.env).map((method) => normalizeAuthMethodId(method.id)));
    const homeDescriptorById = new Map(homeDescriptors.map((descriptor) => [
        normalizeAuthMethodId(descriptor.reference.id),
        descriptor,
    ]));
    const effectiveHomeById = new Map(effectiveHome.decisions.map((decision) => [normalizeAuthMethodId(decision.id), decision]));
    const certificateTeamProof = resolveMtlsHomeAdmissionForDecisions(effectiveHome.decisions).teamProof.available;

    for (const index of restrictedIndices) {
        const team = input.teams[index]!;
        const structural = structuralByIndex[index]!;
        if (structural.status !== "restricted") continue;

        const teamAcceptedHomeMethodIds = structural.choices.flatMap((choice) =>
            choice.reference.kind === "home_method" ? [normalizeAuthMethodId(choice.reference.methodId)] : []);
        const teamAcceptedConnectionIds = structural.choices.flatMap((choice) =>
            choice.reference.kind === "team_connection" ? [choice.reference.connectionId] : []);

        const homeMethodAvailability = teamAcceptedHomeMethodIds.map((id) => [id, resolveTeamAcceptedChoiceAvailability({
            kind: "home_method",
            native: nativeMethodIds.has(id),
            offered: id === "mtls" ? certificateTeamProof
                : effectiveHomeById.get(id)?.actions.some((action) => action.enabled) === true,
            instanceUnreadable: instances.get(id)?.status === "unreadable",
            descriptorOffered: homeDescriptorById.has(id),
        })] as const);
        const teamConnectionAvailability = teamAcceptedConnectionIds.map((id) => {
            const read = connectionDescriptors.get(
                teamIdentityConnectionReferenceKey({ id, teamId: team.teamId }),
            );
            const connection = read?.status === "ready" ? read.connection : undefined;
            const descriptor = read?.status === "ready"
                ? (hasPublicServerUrl
                    ? read.descriptor
                    : (() => {
                        const fallback = homeDescriptorById.get(normalizeAuthMethodId(read.connection.providerInstanceId));
                        return fallback && fallback.reference.source !== "managed" ? fallback : null;
                    })())
                : null;
            return [id, resolveTeamAcceptedChoiceAvailability({
                kind: "team_connection",
                connectionUnreadable: read?.status === "unreadable",
                connected: connection?.state === "connected",
                descriptorOffered: connection !== undefined && descriptor !== null,
            })] as const;
        });
        if (reduceTeamAcceptedChoiceAvailabilities(
            [...homeMethodAvailability, ...teamConnectionAvailability],
        ).status === "unreadable") {
            const resolution: ResolvedTeamAuthenticationPolicy = { status: "unavailable" };
            results[index] = {
                kind: "fixed",
                result: {
                    resolution,
                    activationReadiness: resolveTeamAuthenticationPolicyActivationReadiness(resolution, []),
                },
            };
            continue;
        }

        const qualifiedReferences: TeamAcceptedAuthenticationV1[] = [];
        for (const id of teamAcceptedHomeMethodIds) {
            if (nativeMethodIds.has(id)) {
                qualifiedReferences.push({ kind: "home_method", methodId: id });
                continue;
            }
            const descriptor = homeDescriptorById.get(id);
            const instance = instances.get(id);
            if (
                descriptor?.reference.source === "managed"
                && instance?.status === "ready"
                && instance.instance.owner.kind === "home"
                && instance.instance.enabled
                && instance.instance.lastSuccessfulTest?.securityRevision === instance.instance.securityRevision
                && instance.instance.lastSuccessfulTest.runtimeFingerprint === descriptor.reference.runtimeFingerprint
            ) {
                qualifiedReferences.push({ kind: "home_method", methodId: id });
            }
        }
        for (const id of teamAcceptedConnectionIds) {
            const read = connectionDescriptors.get(
                teamIdentityConnectionReferenceKey({ id, teamId: team.teamId }),
            );
            const connection = read?.status === "ready" ? read.connection : undefined;
            const descriptor = read?.status === "ready"
                ? (hasPublicServerUrl
                    ? read.descriptor
                    : (() => {
                        const fallback = homeDescriptorById.get(normalizeAuthMethodId(read.connection.providerInstanceId));
                        return fallback && fallback.reference.source !== "managed" ? fallback : null;
                    })())
                : null;
            const successfulTest = connection?.lastSuccessfulTest;
            if (
                connection !== undefined
                && descriptor !== null
                && successfulTest?.runtimeFingerprint === descriptor.reference.runtimeFingerprint
            ) {
                qualifiedReferences.push({ kind: "team_connection", connectionId: id });
            }
        }
        results[index] = {
            kind: "restricted",
            policy: team.policy,
            homeMethodAvailability,
            teamConnectionAvailability,
            qualifiedReferences,
        };
    }

    return results;
}

/**
 * Captures the database-backed Home/Team provider & connection availability for one Team
 * authentication policy once inside a transaction, delegating to the batch set-read owner.
 */
export async function captureTeamAuthenticationPolicyFactsInTx(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        teamId: string;
        policy: unknown;
        /** Share one Home availability capture across current/after-removal comparisons. */
        homeAvailability?: HomeAuthenticationAvailabilityCapture;
        /** Already captured Home governance policy to avoid re-reading the singleton row. */
        homeGovernancePolicy?: HomeGovernancePolicyRecord;
        /** Already loaded IdentityProviderInstance presentations in this transaction. */
        preloadedInstances?: ReadonlyMap<string, IdentityProviderInstanceReadResult>;
        /** A server-validated invitation may activate Home provisioning choices. */
        admission?: Readonly<{ kind: "team_invitation" }>;
        emailDeliveryReady?: boolean;
    }>,
): Promise<CapturedTeamAuthenticationPolicyFacts> {
    const [captured] = await captureTeamAuthenticationPolicyFactsBatchInTx(tx, {
        env: input.env,
        teams: [{ teamId: input.teamId, policy: input.policy }],
        ...(input.homeAvailability === undefined ? {} : { homeAvailability: input.homeAvailability }),
        ...(input.homeGovernancePolicy === undefined ? {} : { homeGovernancePolicy: input.homeGovernancePolicy }),
        ...(input.admission === undefined ? {} : { admission: input.admission }),
        ...(input.emailDeliveryReady === undefined ? {} : { emailDeliveryReady: input.emailDeliveryReady }),
    });
    return captured!;
}

/** Pure projection over captured Team policy facts for a specific set of Account facts. */
export function evaluateCapturedTeamAuthenticationPolicy(
    captured: CapturedTeamAuthenticationPolicyFacts,
    accountFacts?: TeamAuthenticationPolicyAccountFacts,
): ResolvedTeamAuthenticationPolicyInTx {
    if (captured.kind === "fixed") return captured.result;
    const accountHomeMethods = accountFacts
        ? new Set(accountFacts.usableHomeMethodIds.map(normalizeAuthMethodId))
        : null;
    const accountConnections = accountFacts
        ? new Set(accountFacts.usableTeamConnectionIds)
        : null;
    const homeMethods = captured.homeMethodAvailability.map(([id, availability]) => ({
        id,
        available: availability === "usable" && (accountHomeMethods === null || accountHomeMethods.has(id)),
    }));
    const teamConnections = captured.teamConnectionAvailability.map(([id, availability]) => ({
        id,
        available: availability === "usable" && (accountConnections === null || accountConnections.has(id)),
    }));
    const resolution = resolveTeamAuthenticationPolicy({
        policy: captured.policy,
        homeMethods,
        teamConnections,
    });
    return {
        resolution,
        activationReadiness: resolveTeamAuthenticationPolicyActivationReadiness(resolution, captured.qualifiedReferences),
    };
}

export async function resolveTeamAuthenticationPolicyInTx(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        teamId: string;
        policy: unknown;
        accountFacts?: TeamAuthenticationPolicyAccountFacts;
        /** Share one Home availability capture across current/after-removal comparisons. */
        homeAvailability?: HomeAuthenticationAvailabilityCapture;
        /** Already captured Home governance policy to avoid re-reading the singleton row. */
        homeGovernancePolicy?: HomeGovernancePolicyRecord;
        /** Already loaded IdentityProviderInstance presentations in this transaction. */
        preloadedInstances?: ReadonlyMap<string, IdentityProviderInstanceReadResult>;
        /** A server-validated invitation may activate Home provisioning choices. */
        admission?: Readonly<{ kind: "team_invitation" }>;
        emailDeliveryReady?: boolean;
    }>,
): Promise<ResolvedTeamAuthenticationPolicyInTx> {
    const captured = await captureTeamAuthenticationPolicyFactsInTx(tx, input);
    return evaluateCapturedTeamAuthenticationPolicy(captured, input.accountFacts);
}

export function resolveTeamAuthenticationPolicyActivationReadiness(
    resolution: ResolvedTeamAuthenticationPolicy,
    qualifiedReferences: readonly TeamAcceptedAuthenticationV1[],
): TeamAuthenticationPolicyActivationReadiness {
    if (resolution.status === "inherit") return "ready";
    if (resolution.status === "unavailable") return "unavailable";
    const usable = resolution.choices.filter((choice) => choice.availability === "usable");
    if (usable.length === 0) return "unavailable";
    return usable.some((choice) => qualifiedReferences.some((reference) => sameReference(choice.reference, reference)))
        ? "ready"
        : "provider_test_required";
}
