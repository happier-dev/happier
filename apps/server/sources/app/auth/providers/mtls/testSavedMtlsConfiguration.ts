import type { IncomingMessage } from "node:http";
import type { HomeMtlsTestResultV1 } from "@happier-dev/protocol/home/governance";

import { API_RATE_LIMIT_GLOBAL_SERVER_CONFIG } from "@/app/api/utils/apiRateLimitDefaults";
import { hasDedicatedCertificateGateways } from "@/app/api/utils/apiProxyTrust";
import { resolveEffectiveAuthMethodDecisions } from "@/app/auth/methods/effectiveAuthMethods";
import { resolveMtlsHomeAdmissionForDecisions } from "@/app/auth/methods/mtlsHomeAdmission";
import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { readAuthMtlsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { authorizeHomeGovernanceMutationInTx } from "@/app/home/governance/homeCapabilities";
import { projectHomeSettings } from "@/app/home/settings/homeConfigOverlay";
import { buildHomeLoginEligibilityEnv, readHomeConfigSnapshotInTx } from "@/app/home/settings/homeSettings";
import { readHomeDeploymentEnv, readStartupHomeEnv } from "@/app/home/settings/startupHomeEnv";
import { resolvePublicSignupProvisioningActionMode } from "@/app/integrations/publicUrl/publicSignupProvisioningPolicy";
import { inReadSnapshot } from "@/storage/inTx";
import { readSignInPolicyGeneration } from "@/app/auth/signInPolicyGeneration";
import { acceptsMtlsIdentityBinding, extractSubjectCommonName, readMtlsRequestEvidence, resolveNewMtlsMappingAdmissionInTx } from "./mtlsIdentity";

const proxy = API_RATE_LIMIT_GLOBAL_SERVER_CONFIG.HAPPIER_SERVER_TRUST_PROXY;
const proxyRegistry = { [proxy.key]: proxy };
const unavailable = (reason: Extract<HomeMtlsTestResultV1, { status: "unavailable" }>["reason"]): HomeMtlsTestResultV1 =>
    ({ status: "unavailable", reason });

export async function testSavedMtlsConfiguration(input: Readonly<{
    actorAccountId: string;
    raw: IncomingMessage;
    headers: Record<string, unknown>;
    requestIp: string;
}>): Promise<HomeMtlsTestResultV1 | null> {
    const generation = readSignInPolicyGeneration();
    return inReadSnapshot(async tx => {
        const admitted = await authorizeHomeGovernanceMutationInTx(tx, {
            actorAccountId: input.actorAccountId,
            request: { operation: "manage_home_settings" },
        });
        if (admitted.status === "rejected") return null;
        const snapshot = await readHomeConfigSnapshotInTx(tx);
        const env = buildHomeLoginEligibilityEnv(snapshot, generation);
        const settings = readAuthMtlsFeatureEnv(env);
        const [gateway] = projectHomeSettings({
            registry: proxyRegistry, env: readHomeDeploymentEnv(), runtimeEnv: env,
            persisted: snapshot.record.values, persistedSecretKeys: [], startup: readStartupHomeEnv(),
        });
        if (gateway?.applied?.pending) return unavailable("restart_required");
        if (settings.mode !== "forwarded" || !settings.trustForwardedHeaders || !hasDedicatedCertificateGateways(env)) {
            return unavailable("setup_required");
        }
        const evidence = readMtlsRequestEvidence({ env, settings, request: input.raw, headers: input.headers });
        if (evidence.status !== "recognized") return unavailable(evidence.status);
        const { identity } = evidence;
        const linked = await tx.accountIdentity.findFirst({
            where: { provider: "mtls", providerUserId: identity.providerUserId },
            select: { providerUserId: true, profile: true, eligibilityStatus: true, account: { select: {
                status: true, publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true,
            } } },
        });
        const commonName = identity.profile.evidence === "verified_leaf_v1"
            ? identity.profile.subjectCommonName
            : extractSubjectCommonName(identity.profile.subject);
        const displayName = commonName ?? identity.profile.email ?? identity.profile.upn;
        const displayIdentity = { displayName: displayName?.replace(/[\p{Cc}\p{Cf}]/gu, "").trim() || null };

        // Diagnostic simulation changes only the method switch. It still applies
        // persisted account-mode and admission constraints and the public signup rule.
        const policy = snapshot.homeGovernancePolicy.authentication;
        if (policy.status === "unreadable") return unavailable("not_eligible");
        const enabledPolicy = policy.status === "narrowed" && policy.policy.enabledMethodIds
            ? { status: "narrowed" as const, policy: { ...policy.policy, enabledMethodIds: [...policy.policy.enabledMethodIds, "mtls"] } }
            : policy;
        const decide = (invitation: boolean) => resolveEffectiveAuthMethodDecisions({
            env: { ...env, HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1" },
            homeAuthenticationPolicy: enabledPolicy,
            ...(invitation ? { admission: { kind: "team_invitation" as const } } : {}),
        });

        if (linked) {
            const currentness = deriveAccountEncryptionCurrentnessFromRow(linked.account);
            if (!acceptsMtlsIdentityBinding(env, linked, identity, settings) || linked.account.status !== "active") return unavailable("not_eligible");
            // As at sign-in, a certificate finds an encrypted Account but only its own key opens it.
            const encrypted = currentness.status !== "ready" || currentness.currentness.encryptionMode === "e2ee";
            const admission = resolveMtlsHomeAdmissionForDecisions(decide(false));
            if (!(encrypted ? admission.restoreExisting : admission.keylessLogin)) return unavailable("not_eligible");
            return { status: "recognized", identity: displayIdentity, eligibility: encrypted ? "restore_required" : "existing" };
        }

        const mapping = await resolveNewMtlsMappingAdmissionInTx(tx, env, settings, identity.profile);
        if (mapping === "inherited" || mapping === "changed") {
            return unavailable("not_eligible");
        }

        const canProvision = (invitation: boolean) => decide(invitation).some(method => method.id === "mtls" && method.actions.some(action =>
            action.id === "provision" && action.enabled && (invitation || resolvePublicSignupProvisioningActionMode({
                env, requestIp: input.requestIp, methodId: method.id, mode: action.mode,
            }) !== null),
        ));
        if (canProvision(false)) return { status: "recognized", identity: displayIdentity, eligibility: "would_provision" };
        return { status: "recognized", identity: displayIdentity, eligibility: canProvision(true) ? "invitation_required" : "not_connected" };
    });
}
