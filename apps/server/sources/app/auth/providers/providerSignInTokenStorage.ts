import { isHappierCloudCredentialDeployment } from "@/app/serverUrls/effectiveServerUrls";

export function resolveProviderSignInTokenStorage(): "home" | "broker_operation_unavailable" {
    return isHappierCloudCredentialDeployment() ? "broker_operation_unavailable" : "home";
}
