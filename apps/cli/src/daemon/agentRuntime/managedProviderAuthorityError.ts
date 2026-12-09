import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';

// Closed, host-authored sites: never derive diagnostics from exception messages.
const refusalMessages = {
    gateway_execution_identity: "Managed gateway execution identity is unavailable",
    gateway_shared_custody: "Managed gateway shared custody is unavailable",
    retained_invocation_services: "Retained managed Provider invocation services are unavailable",
    retained_remote_authority: "Retained remote managed gateway authority changed",
    retained_hard_revocation: "Retained managed Provider authority was hard-revoked",
    retained_reauthorization: "Retained managed Provider authority could not be reauthorized",
    retained_public_outcome: "Retained managed Provider public outcome is unavailable",
    authorization_deployment: "Runner Provider authorization is not a managed-local binding",
    authorization_binding: "Runner managed Provider authorization is not current for this Session binding",
    runtime_invocation_services: "Managed Provider runtime invocation services are unavailable",
    runtime_invocation_preparation: "Managed Provider runtime invocation authority could not be prepared",
    runtime_authority_changed: "Managed Provider runtime authority changed while preparing the Runner invocation",
    peer_projection: "Remote managed Gateway authority is unavailable",
    peer_bootstrap: "Remote managed Gateway source attestation is unavailable",
    runner_consumer_access: "Runner managed Provider consumer access is unavailable",
    consumer_application: "Managed Provider consumer application is unavailable",
    runner_shared_gateway_access: "Runner shared Provider access is unavailable",
    session_shared_gateway_access: "Managed Provider Session shared access is unavailable",
    public_runtime_declaration: "Managed Provider public runtime declaration is unavailable",
    host_initial_currentness: "Runner managed Provider PluginServices authority is unavailable",
    host_invocation_currentness: "Runner managed Provider PluginServices authority is unavailable",
    host_started_currentness: "Runner managed Provider authority changed during start",
    host_before_materialization: "Runner managed Provider authority changed before Agent materialization",
    host_after_materialization: "Runner managed Provider authority changed during Agent materialization",
    host_shared_access_custody: "Shared Provider access is unavailable",
    host_shared_access_currentness: "Shared Provider authority changed during access",
} as const;

type RefusalSite = keyof typeof refusalMessages;

type RefusalPredicates = {
    gateway_execution_identity: 'execution_origin' | 'machine_identity' | 'account_identity';
    runtime_authority_changed: 'bootstrap_identity' | 'hard_revocation_revision' | 'source_integrity';
    runtime_invocation_preparation:
        | 'managed_declaration' | 'initial_abort' | 'gateway_origin_unavailable' | 'gateway_account_authority_unavailable'
        | 'gateway_abort' | 'gateway_session_currentness' | 'gateway_home_mismatch' | 'gateway_machine_mismatch'
        | 'gateway_account_mismatch' | 'gateway_binding_shape' | 'gateway_consumer_mismatch' | 'gateway_connection_mismatch'
        | 'session_binding_schema' | 'session_binding_deployment' | 'session_binding_equality' | 'session_endpoint_id'
        | 'session_endpoint_protocol' | 'purpose_binding_identity_or_duplicate' | 'required_purpose_binding'
        | 'shared_runtime_source' | 'managed_runtime' | 'active_provider_registration' | 'manifest_authority'
        | 'invocation_currentness' | 'operation_claim_id' | 'bootstrap_occurrence' | 'bootstrap_source'
        | 'bootstrap_currentness' | 'operation_authority' | 'shared_gateway_binding'
        | 'invocation_service_availability' | 'session_custody';
    peer_projection:
        | 'deployment' | 'sharing' | 'placement' | 'broker_owner' | 'bootstrap_owner'
        | 'bootstrap_refused' | 'admission_currentness' | 'consumer_currentness';
    peer_bootstrap:
        | 'session_id' | 'initial_abort' | 'session_currentness' | 'session_binding_schema' | 'session_binding_deployment'
        | 'managed_runtime' | 'runtime_currentness' | 'final_abort' | 'final_session_currentness' | 'final_runtime_currentness';
    runner_consumer_access: 'credential_transport';
    consumer_application: 'credential_transport';
    runner_shared_gateway_access: 'daemon_shared_custody';
    session_shared_gateway_access: 'projection' | 'materializer' | 'currentness' | 'materialization';
};

export type ManagedProviderRefusalPredicate<Site extends keyof RefusalPredicates> = RefusalPredicates[Site];

export function createManagedProviderAuthorityError<Site extends RefusalSite>(
    refusalSite: Site,
    predicate?: RefusalPredicates[Extract<NoInfer<Site>, keyof RefusalPredicates>],
): PluginError {
    const retainedRefusal = refusalSite === 'retained_hard_revocation' || refusalSite === 'retained_reauthorization';
    const brokerCode = 'resource_unavailable';
    const code = 'plugin_services_managed_provider_authority_unavailable';
    const phase = retainedRefusal ? `plugin_services.${refusalSite}`
        : predicate === undefined ? `plugin_services.managed_provider.${refusalSite}`
            : `plugin_services.managed_provider.${refusalSite}.${predicate}`;
    return new PluginError({
        code,
        message: refusalMessages[refusalSite],
        ...(retainedRefusal ? { retryable: false } : {}),
        failureCause: { phase, errorClass: 'Error', errorCode: retainedRefusal ? brokerCode : code, httpStatus: null },
        details: {
            refusalSite,
            ...(retainedRefusal ? { cause: { code: brokerCode, stage: 'managed_provider' } } : {}),
        },
    });
}

/** Private file diagnostic only; no source messages or caller-owned detail fields. */
export function readManagedProviderAuthorityRefusalSite(error: unknown): { refusalSite?: RefusalSite } {
    if (!isPluginError(error) || !error.details || typeof error.details !== 'object') return {};
    const site: unknown = Reflect.get(error.details, 'refusalSite');
    if (typeof site !== 'string' || !Object.hasOwn(refusalMessages, site)) return {};
    return { refusalSite: site as RefusalSite };
}
