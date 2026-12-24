import { OutboundIdentityEndpointError } from "@/app/net/outboundIdentityNetworkPolicy";

export type OidcConfigurationFailureCode =
    | "oidc_discovery_failed"
    | "oidc_endpoint_forbidden"
    | "oidc_issuer_mismatch"
    | "oidc_flow_unsupported";

/** `openid-client` wraps what its fetch throws, so the outbound refusal is read from the cause. */
function outboundRefusal(error: unknown): OutboundIdentityEndpointError | null {
    let current = error;
    while (current instanceof Error) {
        if (current instanceof OutboundIdentityEndpointError) return current;
        current = current.cause;
    }
    return null;
}

/** Why an OpenID Connect provider's configuration could not be used, in terms an administrator can act on. */
export function oidcConfigurationFailureCode(error: unknown): OidcConfigurationFailureCode {
    const outbound = outboundRefusal(error);
    if (outbound) {
        switch (outbound.code) {
            case "outbound_dns_unresolved":
            case "outbound_timeout":
            case "outbound_canceled":
            case "outbound_transport_failed":
                return "oidc_discovery_failed";
            default:
                return "oidc_endpoint_forbidden";
        }
    }
    if (error instanceof Error && error.message === "oidc_issuer_mismatch") return "oidc_issuer_mismatch";
    if (
        error instanceof Error
        && (error.message === "oidc_authorization_code_unsupported" || error.message === "oidc_pkce_s256_unsupported")
    ) return "oidc_flow_unsupported";
    return "oidc_discovery_failed";
}
