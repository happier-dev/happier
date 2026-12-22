import { resolveEffectiveAuthMethodDecisions, type EffectiveAuthMethodDecision, type EffectiveAuthMethodInputs } from "./effectiveAuthMethods";
import type { EffectiveAuthMethodAction } from "./types";

/** Interpret Certificate capabilities from the effective Home method table. */
export function resolveMtlsHomeAdmissionForDecisions(decisions: readonly EffectiveAuthMethodDecision[]) {
    const actions = decisions.find(decision => decision.id === "mtls")?.actions ?? [];
    const enabled = (id: EffectiveAuthMethodAction["id"], mode: "keyless" | "keyed") => actions.some(
        action => action.id === id && action.enabled && (action.mode === mode || action.mode === "either"),
    );
    const keylessLogin = enabled("login", "keyless");
    const plainConnect = enabled("connect", "keyless");
    const keyedConnect = enabled("connect", "keyed");
    const plainTeamProof = keylessLogin || plainConnect;
    return {
        keylessLogin,
        // A linked certificate identifies an encrypted Account so the existing Restore
        // flow can unlock it with its own credential. It never authenticates the Account.
        restoreExisting: keyedConnect,
        connect: { plain: plainConnect, e2ee: keyedConnect },
        provision: { plain: enabled("provision", "keyless"), e2ee: enabled("provision", "keyed") },
        teamProof: { available: plainTeamProof || keyedConnect, plain: plainTeamProof, e2ee: keyedConnect },
    };
}

export function resolveMtlsHomeAdmission(input: EffectiveAuthMethodInputs) {
    return resolveMtlsHomeAdmissionForDecisions(resolveEffectiveAuthMethodDecisions(input));
}
