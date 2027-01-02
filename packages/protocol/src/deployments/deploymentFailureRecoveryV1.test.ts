import { describe, expect, it } from 'vitest';
import { createDeploymentPrivateRepositoryRefusalV1, createDeploymentProjectRepositoryChangedRefusalV1, DEPLOYMENT_RECOVERY_SENTENCES_V1, DeploymentFailureRecoveryV1Schema, isDeploymentRepositoryComposeFileMissingV1, projectDeploymentFailureRecoveryV1, projectDeploymentSourceCheckoutRequiredV1, readDeploymentFailureRecoverySentencesV1, readDeploymentFailureRecoveryV1, readDeploymentRefusalRecoveryV1 } from './deploymentFailureRecoveryV1.js';
import { DeploymentReceiptFailureV1Schema } from './deploymentReceiptEventsV1.js';
import { readDeploymentInstallationReplacementRefusalV1 } from './deploymentFailureRecoveryV1.js';
import { DEPLOYMENT_MACHINE_REINSTALL_ACTION_IDS_V1 } from './deploymentActionIdsV1.js';
import { DeploymentDomainFailureDetailsV1Schema } from './deploymentDomainFailureV1.js';
import { DeploymentTemplateInstantiationPartialV1Schema } from './deploymentTemplateInstantiationV1.js';
import { OpenProjectInputV1Schema } from '../projects/openProjectV1.js';
import { DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } from './deploymentVersionRefusalsV1.js';

it('uses Machine recovery for fresh and retained missing Buildx failures', () => {
    const code = 'docker_buildx_not_installed';
    const remedy = 'install_docker_buildx_plugin_on_machine';
    const expected = {
        remedy: 'Docker Buildx is missing on this Machine. Install the Docker Buildx plugin there, then deploy again.',
        nextAction: { destination: 'machines' },
    };
    expect(readDeploymentRefusalRecoveryV1(code, { kind: 'systemToolUnavailable', remedy })).toMatchObject(expected);
    expect(readDeploymentFailureRecoveryV1('deployment_failed', { failure: { code, remedy } })).toMatchObject(expected);
    expect(projectDeploymentFailureRecoveryV1({ failure: { code, remedy } }, 'deployment_failed').remedy)
        .toBe(expected.remedy);
});

it('routes bare credential_unavailable refusals to connectedAccounts recovery (QA-CUT74-1202 F1)', () => {
    const recovery = readDeploymentRefusalRecoveryV1('credential_unavailable');
    expect(recovery).toMatchObject({
        nextAction: { destination: 'connectedAccounts', label: 'Reconnect service account' },
    });
    expect(recovery?.remedy).toMatch(/connected account/i);
});

it('names who can deploy a private repository, and keeps the ordinary Source sentence without that fact', () => {
    const { errorCode, details } = createDeploymentPrivateRepositoryRefusalV1();
    const expected = { remedy: expect.stringMatching(/private.*Ask that computer’s owner to deploy/), nextAction: { destination: 'source' } };
    expect(readDeploymentRefusalRecoveryV1(errorCode, details)).toMatchObject(expected);
    expect(readDeploymentRefusalRecoveryV1(errorCode, details, { pullRequestHead: true })).toMatchObject(expected);
    expect(readDeploymentRefusalRecoveryV1('deployment_failed', { failure: { code: errorCode, ...details } })).toMatchObject(expected);
    expect(readDeploymentRefusalRecoveryV1(errorCode)?.remedy).not.toMatch(/private/);
});

it('uses the platform key recovery when a refusal includes an older authored remedy', () => {
    expect(readDeploymentRefusalRecoveryV1('deployment_platform_key_refused', {
        remedy: 'You do not have permission to change this Environment. Ask its owner for deployment access.',
    })).toMatchObject({
        remedy: "The platform didn't accept this key for this step. Check the key for typing mistakes and its permissions, or choose another key.",
        nextAction: { destination: 'connectedAccounts' },
    });
});

it('explains that an unchecked deployment address must be checked under Environment Domains', () => {
    expect(readDeploymentRefusalRecoveryV1('deployment_access_denied', {
        reason: DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1,
    })).toMatchObject({
        remedy: "This address isn't checked yet. Only an address that everybody can open by https can be checked. Add it under Domains of this Environment and check it there.",
        nextAction: { destination: 'domains' },
    });
});

it('says a connected Vercel key has no access to the chosen Team, and leads to the connected accounts', () => {
    const recovery = readDeploymentRefusalRecoveryV1('vercel_permissions_update_required');
    expect(recovery).toMatchObject({ nextAction: { destination: 'connectedAccounts' } });
    expect(recovery?.remedy).toMatch(/Vercel.*Team/);
});

it('leads a service that stopped right after its start to its log, whichever way the app is built', () => {
    const recovery = readDeploymentFailureRecoveryV1('deployment_failed', { failure: { code: 'native_failed', nativeActivation: { service: 'web', exitStatus: 1 } } });
    expect(recovery.nextAction).toMatchObject({ destination: 'logs' });
    expect(recovery.remedy).toMatch(/web.*1/);
    expect(recovery.remedy).not.toContain('Compose');
});

it('leads a deploy refused over its secrets to Variables', () => {
    for (const code of ['secret_scope_resource_revision_changed', 'secret_scope_resource_unavailable', 'secret_scope_grants_required']) {
        expect(readDeploymentRefusalRecoveryV1(code), code).toMatchObject({ nextAction: { destination: 'variables' } });
    }
    expect(readDeploymentRefusalRecoveryV1('secret_scope_requirements_unavailable')).toMatchObject({ nextAction: { destination: 'review' } });
});

it('recovers the missing Compose file from the typed cause retained on a failed deploy', () => {
    const outcome = 'deployment_source_unavailable';
    const broad = readDeploymentFailureRecoveryV1(outcome);
    const failureCause = { phase: 'deployment.source.compose_file.absent', errorCode: 'ENOENT', errorClass: 'Error', httpStatus: null };
    const receipt = { code: outcome, requiredFact: broad.requiredFact, remedy: broad.remedy, failureCause };
    const recovery = readDeploymentRefusalRecoveryV1('deployment_failed', receipt);
    expect(recovery?.nextAction).toMatchObject({ destination: 'source', label: 'Choose a revision' });
    expect(recovery?.remedy).toContain('Compose file');
    expect(recovery?.remedy).not.toBe(broad.remedy);
});

it('tells a repository without its Compose file from a folder and from a file that cannot be read', () => {
    const missing = (details?: unknown, phase?: string) => isDeploymentRepositoryComposeFileMissingV1('deployment_source_unavailable', details,
        phase ? { phase, errorCode: null, errorClass: 'Error', httpStatus: null } : undefined);
    const file = { kind: 'deploymentSourceFileUnavailable', path: 'compose.yaml', reason: 'absent' };
    expect(missing(file)).toBe(true);
    expect(missing(undefined, 'deployment.source.compose_file.absent')).toBe(true);
    expect(missing({ failureCause: { phase: 'deployment.source.compose_file.absent' } })).toBe(true);
    expect(missing({ ...file, source: 'folder' })).toBe(false);
    expect(missing(undefined, 'deployment.source.folder_compose_file.absent')).toBe(false);
    expect(missing({ ...file, reason: 'unreadable' })).toBe(false);
    expect(isDeploymentRepositoryComposeFileMissingV1('deployment_failed', file)).toBe(false);
});

it('names a Compose file that cannot be read from the typed parse cause, not as an incomplete request', () => {
    const failureCause = { phase: 'deployment.compose.parse', errorCode: 'BAD_FLOW_SEQ', errorClass: 'YAMLParseError', httpStatus: null };
    const recovery = readDeploymentRefusalRecoveryV1('invalid_request', { code: 'invalid_request', failureCause });
    expect(recovery?.remedy).toMatch(/Compose file/);
    expect(recovery?.remedy).toMatch(/YAML/);
    expect(recovery?.remedy).not.toMatch(/incomplete/);
    // Duplicate, templates and import share this refusal; nothing was typed there.
    expect(recovery?.remedy).not.toMatch(/typed/);
    // Any other invalid request keeps the review wording.
    expect(readDeploymentRefusalRecoveryV1('invalid_request', { code: 'invalid_request' })?.remedy).toMatch(/incomplete/);
});

it('names the sign-in the Home refused, not a build failure or another refusal with the same code', () => {
    const failureCause = { phase: 'rpc.connect', errorClass: 'RpcError', errorCode: 'invalid-token', httpStatus: 401 };
    const read = (code: string, cause: typeof failureCause) => readDeploymentRefusalRecoveryV1(code, { code, phase: 'activate', failureCause: cause });
    expect(read('invalid-token', failureCause)).toMatchObject({
        remedy: DEPLOYMENT_RECOVERY_SENTENCES_V1.home_sign_in_refused.remedy, remedyIsCause: true, nextAction: { destination: 'deploy' } });
    // A platform can answer the same word about its own credential: that isn't the person's Home sign-in.
    expect(read('invalid-token', { ...failureCause, phase: 'deployment.failure' })).toBeNull();
    expect(readDeploymentRefusalRecoveryV1('native_build_failed', { code: 'native_build_failed', phase: 'build' })?.remedy)
        .toBe(DEPLOYMENT_RECOVERY_SENTENCES_V1.native_build_failed.remedy);
});

it('names and opens the Machine whose native Domain setup was refused', () => {
    const details = { step: 'native_execution', machineId: 'origin-machine' };
    const code = 'machine_admin_access_required';
    const stored = projectDeploymentFailureRecoveryV1(details, code);
    expect(stored.remedy).toContain(details.machineId);
    expect(readDeploymentRefusalRecoveryV1(code, stored)).toMatchObject({
        remedy: stored.remedy,
        nextAction: { destination: 'machineAdminAccess', machineId: details.machineId },
    });
    expect(readDeploymentRefusalRecoveryV1(code, { step: details.step })?.nextAction).not.toHaveProperty('machineId');
});

it('routes a repository clone refusal with INVALID_REQUEST to repair the deployment Source', () => {
    const cause = { phase: 'projects.open', errorClass: 'Error', errorCode: 'INVALID_REQUEST', httpStatus: null };
    const refused = { kind: 'refused', code: 'INVALID_REQUEST', effectAttempted: false,
        remediation: { kind: 'unsupported_provider', providerDisplayName: 'QA fixture forge' }, failureCause: cause };
    expect(readDeploymentRefusalRecoveryV1(refused.code, refused)).toMatchObject({
        remedy: expect.stringMatching(/could not clone.*QA fixture forge/i),
        nextAction: { destination: 'source' },
    });
    expect(readDeploymentRefusalRecoveryV1(refused.code, { ...refused,
        remediation: { kind: 'unsupported_provider' } })).toMatchObject({
        remedy: expect.stringMatching(/could not clone.*selected hosting provider/i),
        nextAction: { destination: 'source' },
    });
    expect(readDeploymentRefusalRecoveryV1(refused.code, { ...refused, remediation: undefined })).toBeNull();
});

it.each([
    { step: 'native_execution' },
    { failureCause: { phase: 'deployment.domain.native_execution', errorCode: 'deployment_conflict' } },
    { step: 'native_execution', remedy: readDeploymentFailureRecoveryV1('deployment_conflict').remedy },
    { failure: { step: 'native_execution', remedy: readDeploymentFailureRecoveryV1('deployment_conflict').remedy } },
])('routes a native conflict to the running services rather than a nonexistent review: %j', details => {
    const result = readDeploymentFailureRecoveryV1('deployment_conflict', details);
    expect(result.nextAction.destination).toBe('machines');
    expect(result.remedy).toBe(readDeploymentFailureRecoveryV1('deployment_conflict', { step: 'native_execution' }).remedy);
    expect(readDeploymentFailureRecoveryV1('deployment_conflict').nextAction.destination).toBe('review');
});

it('shows build recovery for a recorded build failure whose executor returned invalid_request', () => {
    const admission = readDeploymentFailureRecoveryV1('invalid_request');
    const failure = DeploymentReceiptFailureV1Schema.parse({
        code: 'invalid_request', phase: 'build', remedy: admission.remedy,
    });

    const built = readDeploymentFailureRecoveryV1(failure.code, failure);
    expect(built.nextAction.destination).toBe('logs');
    expect(built.remedy).toBe(readDeploymentFailureRecoveryV1('native_build_failed').remedy);
    expect(readDeploymentFailureRecoveryV1('invalid_request', { phase: 'admission' })).toEqual(admission);
    expect(readDeploymentFailureRecoveryV1('deployment_lockfile_mismatch', { phase: 'build' }).nextAction.destination).toBe('source');
});

// These codes reach people through Deploy, Domain review, and Store preparation.
const reachableFailures = [
    ['build_platform_unsupported', 'buildMachineSetup'],
    ['stateful_service_multi_machine', 'databaseRecovery'],
    ['native_build_failed', 'logs'],
    ['deployment_out_of_memory', 'machines'],
    ['deployment_disk_full', 'machines'],
    ['deployment_lockfile_mismatch', 'source'],
    ['deployment_env_var_missing', 'variables'],
    ['deployment_health_check_failed', 'logs'],
    ['deployment_port_in_use', 'source'],
    ['deployment_image_pull_denied', 'registryCredentials'],
    ['deployment_registry_secret_invalid', 'registryCredentials'],
    ['deployment_image_not_found', 'source'],
    ['deployment_image_rate_limited', 'registryCredentials'],
    ['deployment_network_unavailable', 'machines'],
    ['deployment_build_script_missing', 'source'],
    ['deployment_build_input_missing', 'source'],
    ['deployment_execution_format_error', 'source'],
    ['deployment_source_unavailable', 'source'],
    ['deployment_source_checkout_required', 'source'],
    ['needsGitAccess', 'settings'],
    ['required_fact_unavailable', 'history'],
    ['template_domain_route_required', 'domains'],
    ['template_domain_required', 'domains'],
    ['template_domain_unknown', 'domains'],
    ['unsupported_domain', 'domains'],
    ['native_route_unavailable', 'domains'],
    ['port_in_use', 'domains'],
    ['deployment_conflict', 'review'],
    ['deployment_access_denied', 'permissions'],
    ['deployment_platform_key_refused', 'connectedAccounts'],
    ['machine_unavailable', 'machines'],
    ['source_machine_access_missing', 'machines'],
    ['secret_missing', 'variables'],
    ['template_source_unavailable', 'store'],
    ['template_changed', 'store'],
    ['deployment_failed', 'logs'],
    ['outcome_unknown', 'history'],
    ['unsupported_action', 'settings'],
    ['native_effect_failed', 'domains'],
    ['private_scope_unenforceable', 'domains'],
    ['unsupported', 'settings'],
    ['deployment_unavailable', 'history'],
    ['deployment_content_unavailable', 'source'],
    ['deployment_invalid', 'review'],
    ['deployment_teardown_required', 'settings'],
    ['deployment_in_progress', 'history'],
    ['deployment_executor_unavailable', 'machines'],
    ['deployment_target_role_unavailable', 'settings'],
    ['deployment_generation_required', 'source'],
    ['deployment_image_unavailable', 'logs'],
    ['deployment_activation_not_observed', 'logs'],
    ['deployment_log_unavailable', 'machines'],
    ['deployment_read_failed', 'machines'],
    ['deployment_source_data_kept', 'settings'],
    ['repository_required', 'source'],
    ['needs_repository', 'source'],
    ['deployment_build_requires_machine_owner', 'machines'],
    ['deployment_personal_create_requires_own_machine', 'machines'],
    ['deployment_create_machine_encryption_unavailable', 'machines'],
    ['deployment_create_requires_machine_owner_fresh_create', 'machines'],
    ['source_access_denied', 'source'],
    ['source_changed', 'source'],
    ['source_identity_mismatch', 'source'],
    ['target_mismatch', 'settings'],
    ['target_unavailable', 'settings'],
    ['client_required', 'machines'],
    ['home_unreachable', 'machines'],
    ['host_retired', 'machines'],
    ['action_account_scope_changed', 'review'],
    ['server_scope_mismatch', 'review'],
    ['notice_account_scope_mismatch', 'review'],
    ['action_forbidden', 'permissions'],
    ['action_not_allowed', 'permissions'],
    ['credential_scope_denied', 'connectedAccounts'],
    ['connected_account_required', 'connectedAccounts'],
    ['plugin_connected_account_native_unavailable', 'connectedAccounts'],
    ['REMOTE_RATE_LIMITED', 'connectedAccounts'],
    ['unsupported_credential_role', 'connectedAccounts'],
    ['admin_access_unavailable', 'machines'],
    ['machine_admin_access_required', 'machines'],
    ['machine_network_review_required', 'machines'],
    ['agent_isolation_unavailable', 'machines'],
    ['approval_stale', 'review'],
    ['changed_since_review', 'review'],
    ['stale_input', 'review'],
    ['action_interactive_review_required', 'review'],
    ['approvals_not_supported', 'review'],
    ['admission_unavailable', 'machines'],
    ['service_admission_unavailable', 'machines'],
    ['authority_changed', 'permissions'],
    ['deployment_child_binding_mismatch', 'review'],
    ['deployment_child_custody_missing', 'source'],
    ['filesystem_transfer_custody_required', 'source'],
    ['cancelled', 'history'],
    ['rollback_image_unavailable', 'history'],
    ['backup_required', 'settings'],
    ['backup_failed', 'settings'],
    ['vault_quota_exceeded', 'backupSetup'],
    ['vault_entitlement_required', 'backupSetup'],
    ['vault_unavailable', 'backupSetup'],
    ['backup_repository_missing', 'backupSetup'],
    ['backup_source_not_running', 'settings'],
    ['backup_integrity_failed', 'settings'],
    ['restore_prepare_required', 'settings'],
    ['restore_failed', 'history'],
    ['active_backup_automation', 'settings'],
    ['active_backup_configuration', 'settings'],
    ['invalid_backup_configuration', 'settings'],
    ['repository_locked', 'settings'],
    ['repository_password_incorrect', 'settings'],
    ['secret_binding_required', 'variables'],
    ['personal_secret_requires_promotion', 'variables'],
    ['reference_unavailable', 'variables'],
    ['template_variable_required', 'variables'],
    ['template_secret_reference_required', 'variables'],
    ['template_binding_unknown', 'variables'],
    ['template_binding_conflict', 'variables'],
    ['template_generator_undeclared', 'store'],
    ['template_needs_review', 'store'],
    ['template_resource_conflict', 'source'],
    ['template_service_conflict', 'source'],
    ['provider_scope_already_linked', 'settings'],
    ['provider_response_invalid', 'connectedAccounts'],
    ['provider_unavailable', 'connectedAccounts'],
    ['plugin_exec_system_tool_unavailable', 'machines'],
    ['plugin_exec_executable_denied', 'machines'],
    ['native_service_control_unconfirmed', 'machines'],
    ['native_failed', 'logs'],
    ['service_unavailable', 'machines'],
    ['service_operation_unavailable', 'machines'],
    ['operation_unavailable', 'history'],
    ['action_operation_unavailable', 'history'],
    ['volume_observation_unavailable', 'machines'],
    ['volume_removal_failed', 'settings'],
    ['invalid_parameters', 'settings'],
    ['invalid_action_output', 'history'],
    ['invalid_action_transport_output', 'history'],
    ['invalid_destination_config', 'settings'],
    ['destination_changed', 'settings'],
    ['environment_mismatch', 'review'],
    ['health_check_subject_unavailable', 'settings'],
    ['project_defaults_unavailable', 'source'],
    ['project_defaults_content_unavailable', 'source'],
    ['project_defaults_conflict', 'review'],
    ['project_defaults_scope_mismatch', 'source'],
    ['account_settings_unavailable', 'machines'],
    ['registry_config_cleanup_failed', 'machines'],
    ['requester_authority_unavailable', 'review'],
    ['session_requester_unavailable', 'review'],
    ['requester_workspace_requires_owner', 'source'],
    ['endpoint_unavailable', 'machines'],
    ['invalid_request', 'review'],
    ['invalid_response', 'history'],
    ['invalid_value', 'review'],
    ['not_found', 'review'],
    ['outside_root', 'source'],
    ['unavailable', 'history'],
    // A completed Link whose follow-up failure observation could not be set up.
    ['failure_observer_unavailable', 'history'],
    ['request_headers_too_large', 'history'],
    ['auth_failed', 'connectedAccounts'],
    // A Happier network forward behind a referenced private service (NET-FWD-1110's typed forward failures).
    ['private_service_forward_refused', 'variables'],
    ['private_service_destination_unreachable', 'machines'],
    ['machine_carrier_unavailable', 'machines'],
    ['private_service_container_bridge_unavailable', 'machines'],
] as const;

it('opens registry settings for a typed pull denial on the Environment and receipt', () => {
    const code = 'deployment_image_pull_denied';
    const image = { kind: 'deploymentImageResolutionFailure', service: 'web', reference: 'ghcr.io/acme/web:2', reason: code };
    expect(readDeploymentRefusalRecoveryV1('native_failed', image)?.nextAction.destination).toBe('registryCredentials');
    const failure = DeploymentReceiptFailureV1Schema.parse({ code, phase: 'admission' });
    expect(readDeploymentFailureRecoveryV1('deployment_failed', { failure })
        .nextAction.destination).toBe('registryCredentials');
});

it('explains an unusable registry secret on a refusal and a retained receipt', () => {
    const code = 'deployment_registry_secret_invalid';
    const refusal = readDeploymentRefusalRecoveryV1(code);
    expect(refusal?.nextAction.destination).toBe('registryCredentials');
    const failure = DeploymentReceiptFailureV1Schema.parse({ code, phase: 'admission' });
    expect(readDeploymentFailureRecoveryV1('deployment_failed', { failure })).toEqual(refusal);
});

describe('deployment failure recovery', () => {
    it.each(reachableFailures)('gives %s its own remedy and an existing recovery destination', (code, destination) => {
        const recovery = readDeploymentFailureRecoveryV1(code);
        expect(recovery.remedy).not.toBe(readDeploymentFailureRecoveryV1('future_failure').remedy);
        expect(recovery).toHaveProperty('nextAction', { kind: 'navigate', destination, label: expect.any(String) });
    });

    it('reads the originating receipt code through a generic deployment failure without exposing opaque details', () => {
        const receipt = DeploymentReceiptFailureV1Schema.parse({ code: 'deployment_source_unavailable', phase: 'source' });
        expect(readDeploymentFailureRecoveryV1('deployment_failed', { failure: receipt, providerPayload: 'private-sentinel' }))
            .toEqual(readDeploymentFailureRecoveryV1(receipt.code));
    });

    it('replaces previously saved generic recovery with the code-specific remedy', () => {
        const legacy = { requiredFact: 'deploymentActionResult', remedy: 'Inspect the reported deployment phase and current target state. Restore the missing prerequisite or choose a supported target action, then retry the original request after confirming whether the previous change took effect.' };
        expect(readDeploymentFailureRecoveryV1('deployment_source_unavailable', legacy))
            .toEqual(readDeploymentFailureRecoveryV1('deployment_source_unavailable'));
        expect(readDeploymentFailureRecoveryV1('deployment_failed', { failure: { code: 'deployment_source_unavailable', ...legacy } }))
            .toEqual(readDeploymentFailureRecoveryV1('deployment_source_unavailable'));
    });

    it('opens the Domain route for a missing route rather than retrying the mutation', () => {
        const details = { requiredFact: 'domain_ingress_required' };
        expect(readDeploymentFailureRecoveryV1('required_fact_unavailable', details)).toMatchObject({
            requiredFact: details.requiredFact, nextAction: { kind: 'navigate', destination: 'domains' },
        });
        expect(readDeploymentFailureRecoveryV1('required_fact_unavailable', details).remedy)
            .not.toBe(readDeploymentFailureRecoveryV1('required_fact_unavailable').remedy);
    });

    it('keeps one remedy for missing serving members even when an older daemon authored its own sentence', () => {
        const current = readDeploymentFailureRecoveryV1('required_fact_unavailable', { requiredFact: 'activeDomainMembers' });
        expect(readDeploymentFailureRecoveryV1('required_fact_unavailable', { requiredFact: 'activeDomainMembers',
            remedy: 'Deploy the app so it is running on this Machine, then add the domain' })).toEqual(current);
    });

    it.each([
        ['cloudflare_selection_required', 'domains'], ['domain_ingress_required', 'domains'],
        ['activeDomainMembers', 'deploy'], ['servingReleaseVariables', 'deploy'], ['memberCaddyObservation', 'machines'],
        ['joiningServingReleaseVariables', 'settings'],
        ['publicCaddyObservation', 'machines'], ['edgeCaddyMachine', 'domains'],
        ['privateCaddyListener', 'domains'], ['publicCaddyListener', 'domains'],
        ['sharedTunnelOrigin', 'domains'], ['cloudflarePreparation', 'domains'],
        ['networkExposure', 'domains'], ['reachabilityPosture', 'domains'], ['domainIngress', 'domains'],
        ['managedServiceDocker', 'machines'], ['nativeContainerIdentity', 'history'],
        ['nativeServiceReplicas', 'logs'], ['routeUpstreams', 'domains'],
        ['caddyContainer', 'machines'], ['caddyMountedSeed', 'machines'], ['caddyAdminSocket', 'machines'],
        ['caddyAdminConfig', 'domains'], ['caddyPublishedBindings', 'domains'],
        ['caddyListeners', 'machines'], ['caddyRoutedNetworks', 'machines'],
    ])('uses the missing %s fact to open its existing repair surface', (requiredFact, destination) => {
        const result = readDeploymentFailureRecoveryV1('required_fact_unavailable', { requiredFact });
        expect(result.requiredFact).toBe(requiredFact);
        expect(result.remedy).not.toBe(readDeploymentFailureRecoveryV1('required_fact_unavailable').remedy);
        expect(result.nextAction).toMatchObject({ kind: 'navigate', destination });
    });

    it('reads a direct receipt code beneath a generic settlement failure', () => {
        const receipt = DeploymentReceiptFailureV1Schema.parse({ code: 'deployment_source_unavailable', phase: 'source' });
        expect(readDeploymentFailureRecoveryV1('deployment_failed', receipt)).toEqual(readDeploymentFailureRecoveryV1(receipt.code));
    });

    it('turns saved source-admission instructions into a remedy with source navigation', () => {
        const result = readDeploymentFailureRecoveryV1('deployment_failed', { failure: {
            code: 'admission_unavailable', sourceAdmission: { reason: 'requester_workspace_requires_owner',
                requiredFact: 'unrestricted_workspace_requester', remedy: 'run_from_authorized_host' },
        } });
        expect(result).toMatchObject({ requiredFact: 'unrestricted_workspace_requester',
            nextAction: { kind: 'navigate', destination: 'source' } });
        expect(result.remedy).not.toBe('run_from_authorized_host');
    });

    it('uses the native port conflict beneath a generic Domain failure', () => {
        const details = DeploymentDomainFailureDetailsV1Schema.parse({ environmentId: 'environment', domainId: 'domain',
            step: 'native_execution', failure: { kind: 'native_observation_unavailable', reason: 'port_in_use',
                requiredFact: 'caddyPublishedBindings', port: 80 } });
        expect(readDeploymentFailureRecoveryV1('required_fact_unavailable', details)).toMatchObject({
            requiredFact: 'caddyPublishedBindings', nextAction: { kind: 'navigate', destination: 'domains' },
            remedy: readDeploymentFailureRecoveryV1('port_in_use').remedy,
        });
    });

    it('presents a retained Store Domain failure through the same owner as Add Domain', () => {
        const native = DeploymentDomainFailureDetailsV1Schema.parse({ environmentId: 'environment', domainId: 'domain',
            step: 'native_execution', requiredFact: 'caddyAdminConfig',
            remedy: 'Caddy cannot bind a public port. Use Tunnel ingress or stop the other proxy, then retry.',
            failure: { kind: 'native_effect_failed', reason: 'native_effect_failed', requiredFact: 'caddyAdminConfig',
                stepId: 'caddy-container-start', nativeCommand: { command: 'docker', phase: 'start', exitCode: 1 },
                containerExitCode: 128, containerError: 'port_in_use' } });
        const partial = DeploymentTemplateInstantiationPartialV1Schema.parse({ kind: 'partial', phase: 'domains',
            errorCode: 'native_effect_failed', savedSecrets: [], environmentId: 'environment', failure: native,
            ...projectDeploymentFailureRecoveryV1({}, 'native_effect_failed') });
        const expected = readDeploymentFailureRecoveryV1('native_effect_failed', native);
        expect(readDeploymentFailureRecoveryV1(partial.errorCode, partial)).toEqual(expected);
        expect(projectDeploymentFailureRecoveryV1(partial, partial.errorCode)).toMatchObject({
            requiredFact: expected.requiredFact, remedy: expected.remedy, failure: native,
        });
    });

    it('preserves specific authored recovery and keeps navigation out of stored schemas', () => {
        const authored = { requiredFact: 'routeUpstreams', remedy: 'Choose the web service on port 3000.' };
        expect(readDeploymentFailureRecoveryV1('required_fact_unavailable', authored)).toMatchObject(authored);
        const stored = DeploymentFailureRecoveryV1Schema.parse(projectDeploymentFailureRecoveryV1({}));
        expect(stored).not.toHaveProperty('nextAction');
        expect(DeploymentReceiptFailureV1Schema.parse(projectDeploymentFailureRecoveryV1({
            code: 'deployment_source_unavailable', phase: 'source',
        }))).not.toHaveProperty('nextAction');
    });

    it('keeps a specific placement remedy beneath a generic native wrapper', () => {
        const placement = 'Run this action on Machine controller, or make that controller reachable, then retry';
        const projected = projectDeploymentFailureRecoveryV1({
            step: 'native_execution',
            requiredFact: 'nativeExecutionResult',
            remedy: readDeploymentFailureRecoveryV1('future_failure').remedy,
            failure: {
                reason: 'controller_placement_mismatch', requiredFact: 'controllerMachineId=controller', remedy: placement,
                failureCause: { phase: 'deployment.controller.placement', errorCode: 'credential_scope_denied' },
            },
        }, 'credential_scope_denied');
        expect(projected.remedy).toBe(placement);
    });

    it('explains which Home owns a server-scope mismatch', () => {
        const recovery = readDeploymentFailureRecoveryV1('server_scope_mismatch');
        expect(recovery.remedy).toBe('This Machine is connected to a different Home than the one this request names. Open the Environment in that Home and review the change there.');
        expect(recovery.nextAction).toEqual({ kind: 'navigate', destination: 'review', label: 'Open matching Home' });
    });

    it.each([undefined, null, [], 'opaque', { providerPayload: 'private-sentinel' }])('keeps a safe unknown-code fallback for %j', details => {
        const projected = readDeploymentFailureRecoveryV1('future_failure', details);
        expect(projected).toEqual(readDeploymentFailureRecoveryV1('future_failure'));
        expect(projected.nextAction).toMatchObject({ kind: 'navigate', destination: 'history' });
    });
});

describe('deployment refusal recovery (a refused press: banner and platform sheet)', () => {
    it('keeps the Workers Builds token creation remedy on a refused platform Create', () => {
        const details = { remedy: 'Create a Workers Builds token in Cloudflare, then try again.' };
        expect(readDeploymentRefusalRecoveryV1('cloudflare_build_token_missing', details)?.remedy).toBe(details.remedy);
    });

    it('names the Source remedy and its route for a missing repository or source, even when the stored remedy is the generic fallback', () => {
        const stored = projectDeploymentFailureRecoveryV1({});
        for (const code of ['deployment_source_unavailable', 'repository_required'] as const) {
            const recovery = readDeploymentRefusalRecoveryV1(code, stored);
            expect(recovery?.nextAction).toMatchObject({ kind: 'navigate', destination: 'source' });
            expect(recovery?.remedy).not.toBe(stored.remedy);
            expect(recovery).toEqual(readDeploymentFailureRecoveryV1(code, stored));
        }
    });

    it('names Open checkout, not Source setup, when the Source has no checkout on the Machine', () => {
        const recovery = readDeploymentRefusalRecoveryV1('deployment_source_checkout_required', projectDeploymentFailureRecoveryV1({}));
        expect(recovery?.nextAction).toMatchObject({ kind: 'navigate', destination: 'source' });
        expect(recovery?.nextAction.label).not.toBe(readDeploymentRefusalRecoveryV1('deployment_source_unavailable')?.nextAction.label);
        expect(recovery?.remedy).not.toBe(readDeploymentRefusalRecoveryV1('deployment_source_unavailable')?.remedy);
    });

    it('gives agents the projects.open reference for a missing checkout while the app keeps its navigate route', () => {
        const selector = { protocol: 'https' as const, provider: { id: 'github', kind: 'github' as const, displayName: 'GitHub',
            baseUrl: 'https://github.com' }, repository: { nameWithOwner: 'example/app', cloneUrl: 'https://github.com/example/app.git' } };
        const input = { serverId: 'home', machineId: 'controller',
            source: { kind: 'source', id: 'source-1', revision: 2, selector },
            materialization: { kind: 'clone', destinationParentPath: '/home/developer/src', destinationDirectoryName: 'app' } } as const;
        const details = projectDeploymentSourceCheckoutRequiredV1(input);
        expect(details).toMatchObject({ remedy: readDeploymentRefusalRecoveryV1('deployment_source_checkout_required')?.remedy,
            nextAction: { kind: 'action', actionId: 'projects.open', input: OpenProjectInputV1Schema.parse(input) } });
        expect(readDeploymentRefusalRecoveryV1('deployment_source_checkout_required', details)?.nextAction)
            .toEqual({ kind: 'navigate', destination: 'source', label: 'Open checkout' });
    });

    it('uses repository recovery for an unavailable source without a Compose file failure', () => {
        const previousRemedy = 'Open Source details and set the Repository address and default branch or revision. Then open or accept its checkout on the selected Machine. Choose a revision containing your Compose file, then review the deployment again.';
        const generic = readDeploymentRefusalRecoveryV1('deployment_source_unavailable', { remedy: previousRemedy });
        expect(generic?.remedy).toMatch(/repository/i);
        expect(generic?.remedy).not.toMatch(/compose/i);
    });

    it('names the missing Compose file of the selected revision instead of the generic Source setup', () => {
        // The daemon's file boundary refuses with these typed details (nativeComposeSource.ts).
        const details = { kind: 'deploymentSourceFileUnavailable', path: 'deploy/compose.yaml', reason: 'absent' };
        const generic = readDeploymentRefusalRecoveryV1('deployment_source_unavailable');
        const recovery = readDeploymentRefusalRecoveryV1('deployment_source_unavailable', details);
        expect(recovery?.remedy).toContain('deploy/compose.yaml');
        expect(recovery?.remedy).not.toBe(generic?.remedy);
        expect(recovery?.nextAction.destination).toBe('source');
        expect(recovery?.nextAction.label).not.toBe(generic?.nextAction.label);
        const unreadable = readDeploymentRefusalRecoveryV1('deployment_source_unavailable', { ...details, reason: 'EACCES' });
        expect(unreadable?.remedy).toContain('deploy/compose.yaml');
        expect(unreadable?.remedy).not.toBe(recovery?.remedy);
    });

    it('tells a folder deploy to add the Compose file to the folder, from the refusal and from the receipt that keeps only its phase', () => {
        const refusal = (reason: string) => ({ kind: 'deploymentSourceFileUnavailable', path: 'compose.yaml', reason, source: 'folder' });
        const receipt = (reason: string) => ({ failureCause: { phase: `deployment.source.folder_compose_file.${reason}`, errorCode: reason, errorClass: 'Error', httpStatus: null } });
        const missing = readDeploymentRefusalRecoveryV1('deployment_source_unavailable', refusal('absent'));
        expect(missing?.remedy).toMatch(/folder.*Compose file.*repository/i);
        expect(missing?.remedy).not.toMatch(/revision|branch/i);
        expect(missing?.nextAction.destination).toBe('review');
        expect(readDeploymentRefusalRecoveryV1('deployment_source_unavailable', receipt('absent'))).toMatchObject({ remedy: missing?.remedy });
        const unreadable = readDeploymentRefusalRecoveryV1('deployment_source_unavailable', refusal('unreadable_definition'));
        expect(unreadable?.remedy).not.toMatch(/revision|branch/i);
        expect(unreadable?.remedy).not.toBe(missing?.remedy);
        expect(readDeploymentRefusalRecoveryV1('deployment_source_unavailable', receipt('unreadable_definition'))?.remedy).toBe(unreadable?.remedy);
    });

    it('says what an exact pull-request-head deploy needs when the press asked for one, not the generic Source setup', () => {
        // The UI made the request, so the press names its mode; the refusal's own details stay what the Action sent.
        const generic = readDeploymentRefusalRecoveryV1('deployment_source_unavailable');
        const head = readDeploymentRefusalRecoveryV1('deployment_source_unavailable', undefined, { pullRequestHead: true });
        expect(head?.remedy).not.toBe(generic?.remedy);
        expect(head?.remedy).toMatch(/pull request/i);
        const previewReceipt = readDeploymentRefusalRecoveryV1('deployment_source_unavailable', {
            failureCause: { phase: 'deployment.source.acquire.pull_request_head', errorCode: 'not_found' },
        });
        expect(previewReceipt).toEqual(head);
        // A typed file cause still names its file, whatever the press asked for.
        const file = readDeploymentRefusalRecoveryV1('deployment_source_unavailable',
            { kind: 'deploymentSourceFileUnavailable', path: 'deploy/compose.yaml', reason: 'absent' }, { pullRequestHead: true });
        expect(file?.remedy).toContain('deploy/compose.yaml');
        // Other codes keep their own recovery.
        expect(readDeploymentRefusalRecoveryV1('native_failed', undefined, { pullRequestHead: true })?.remedy)
            .toBe(readDeploymentRefusalRecoveryV1('native_failed')?.remedy);
    });

    it('never promises a failed step the receipt may not record', () => {
        const recovery = readDeploymentFailureRecoveryV1('native_failed');
        expect(recovery.nextAction.destination).toBe('logs');
        expect(`${recovery.remedy} ${recovery.nextAction.label}`).not.toMatch(/failed step/i);
        // Receipts saved this owner's earlier wording; it reads as the current remedy, not the stale promise.
        const saved = { code: 'native_failed', remedy: 'A machine operation failed. Open the deployment logs to find the failed step before trying again.' };
        expect(readDeploymentFailureRecoveryV1('native_failed', saved).remedy).toBe(recovery.remedy);
    });

    it('has nothing to say for a code it does not know, so the caller keeps its own sentence', () => {
        expect(readDeploymentRefusalRecoveryV1('some_unknown_refusal')).toBeNull();
    });
});

describe('an unconfirmed receipt with a typed cause', () => {
    it('offers review after a confirmed rollback while keeping an unconfirmed timeout in history', () => {
        expect(readDeploymentFailureRecoveryV1('database_transaction_timeout', {
            error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back',
            requiredFact: 'transaction_commit',
        })).toMatchObject({ nextAction: { destination: 'review' } });
        expect(readDeploymentFailureRecoveryV1('database_transaction_timeout')).toMatchObject({
            nextAction: { destination: 'history' },
        });
    });
    it('remedies the recorded cause, not the generic lost confirmation, and stays generic without one', () => {
        const failure = { code: 'outcome_unknown', phase: 'activate', failureCause: {
            phase: 'deployment.transition', errorCode: 'database_transaction_conflict_exhausted', httpStatus: 503 } };
        const caused = readDeploymentRefusalRecoveryV1('outcome_unknown', failure);
        expect(caused).not.toBeNull();
        expect(caused!.remedy).not.toBe(readDeploymentFailureRecoveryV1('outcome_unknown').remedy);
        expect(readDeploymentRefusalRecoveryV1('database_transaction_conflict_exhausted')).toEqual(caused);
        expect(readDeploymentRefusalRecoveryV1('outcome_unknown', { code: 'outcome_unknown', phase: 'activate' }))
            .toEqual(readDeploymentFailureRecoveryV1('outcome_unknown'));
    });
});

it('routes a reinstalled runtime Machine to its reinstall review with the ordered Actions', () => {
    const details = { reason: 'machine_installation_replaced', requiredFact: 'installationId=retired',
        remedy: 'Reinstall it.', machineId: 'machine-1', actionIds: [...DEPLOYMENT_MACHINE_REINSTALL_ACTION_IDS_V1] };
    expect(readDeploymentInstallationReplacementRefusalV1('credential_scope_denied', details)).toEqual(details);
    expect(readDeploymentRefusalRecoveryV1('credential_scope_denied', details)?.nextAction)
        .toEqual({ kind: 'navigate', destination: 'reinstall', label: 'Reinstall on this Machine', machineId: 'machine-1' });
    // A bare credential refusal or an incomplete reinstall fact never selects the reinstall path.
    const { actionIds: _actionIds, ...withoutActions } = details;
    expect(readDeploymentInstallationReplacementRefusalV1('credential_scope_denied', withoutActions)).toBeNull();
    expect(readDeploymentInstallationReplacementRefusalV1('machine_unavailable', details)).toBeNull();
});

it('explains Team machine sharing for source_machine_access_missing diagnostics instead of generic machine unavailability', () => {
    const genericMachine = readDeploymentFailureRecoveryV1('machine_unavailable');
    const fromUnavailable = readDeploymentRefusalRecoveryV1('machine_unavailable', {
        diagnostic: { reason: 'source_machine_access_missing', requiredFact: 'source_machine_use', remedy: 'share_machine_with_source_owner' },
    });
    const fromScopeDenied = readDeploymentRefusalRecoveryV1('credential_scope_denied', {
        reason: 'source_machine_access_missing', remedy: 'share_machine_with_source_owner',
    });
    expect(fromUnavailable).toMatchObject({
        remedy: expect.stringMatching(/share the machine with the team/i),
        nextAction: { kind: 'navigate', destination: 'machines', label: 'Check machines' },
    });
    expect(fromUnavailable?.remedy).not.toBe(genericMachine.remedy);
    expect(fromUnavailable?.remedy).not.toContain('Reconnect it or choose another machine');
    expect(fromScopeDenied).toMatchObject({
        remedy: fromUnavailable?.remedy,
        nextAction: { kind: 'navigate', destination: 'machines', label: 'Check machines' },
    });
});

it('explains maintenance window deferral for outside_window diagnostics instead of generic machine unavailability', () => {
    const genericMachine = readDeploymentFailureRecoveryV1('machine_unavailable');
    const fromUnavailable = readDeploymentRefusalRecoveryV1('machine_unavailable', {
        diagnostic: {
            reason: 'outside_window',
            requiredFact: 'machine_maintenance_window',
            remedy: 'wait_for_maintenance_window',
            timeZone: 'UTC',
            localDate: '2026-12-07',
            localTime: '03:00',
        },
    });
    expect(fromUnavailable).toMatchObject({
        remedy: expect.stringMatching(/maintenance window/i),
        nextAction: { kind: 'navigate', destination: 'machines', label: 'Check machines' },
    });
    expect(fromUnavailable?.remedy).not.toBe(genericMachine.remedy);
});

it('names the service a backup could not read, in words another language can place', () => {
    const details = { step: 'source', code: 'backup_source_not_running', missingServices: ['database-2'] };
    expect(readDeploymentRefusalRecoveryV1('backup_source_not_running', details)).toMatchObject({
        remedy: expect.stringContaining('database-2'), nextAction: { destination: 'settings' } });
    expect(readDeploymentFailureRecoverySentencesV1('backup_source_not_running', details).remedy)
        .toEqual({ id: 'backup_service_not_running', values: { service: 'database-2' } });
});

it('names the service that kept a restore from starting', () => {
    const details = { code: 'service_not_stopped', runningService: 'worker' };
    expect(readDeploymentRefusalRecoveryV1('service_not_stopped', details)).toMatchObject({
        remedy: expect.stringContaining('worker'), nextAction: { destination: 'logs' } });
    expect(readDeploymentFailureRecoverySentencesV1('service_not_stopped', details).remedy)
        .toEqual({ id: 'service_not_stopped_named', values: { service: 'worker' } });
});

it.each([['environmentVariablesSavedForContent', 'variables', /save them once/], ['targetLinkedForEnvironment', 'settings', /Link it again/],
    ['deploymentPreparedForEnvironment', 'review', /Deploy its Environment once/]] as const)(
    'says the one thing to do when %s is missing', (requiredFact, destination, remedy) => {
        expect(readDeploymentRefusalRecoveryV1('client_required', { requiredFact }))
            .toMatchObject({ remedy: expect.stringMatching(remedy), nextAction: { kind: 'navigate', destination } });
    });

it('names the repository the Project uses now, in words another language can place', () => {
    const { errorCode, details: refused } = createDeploymentProjectRepositoryChangedRefusalV1('owner/moved');
    // An Action result keeps only these closed facts.
    const details = DeploymentFailureRecoveryV1Schema.parse(refused);
    expect(readDeploymentRefusalRecoveryV1(errorCode, details)).toMatchObject({
        remedy: 'This Project now uses owner/moved. If that is right, save the variables once.', nextAction: { destination: 'variables' } });
    expect(readDeploymentFailureRecoverySentencesV1(errorCode, details).remedy)
        .toEqual({ id: 'environment_repository_changed', values: { repository: 'owner/moved' } });
});

it('never sends a failed backup to the deployment log, which belongs to the last deployment', () => {
    const failureCause = { errorCode: 'native_failed', phase: 'deployment.native.exec' };
    expect(readDeploymentRefusalRecoveryV1('backup_failed', { step: 'backupStdin', code: 'backup_failed', failureCause }))
        .toEqual(expect.objectContaining({ remedy: readDeploymentFailureRecoveryV1('backup_failed').remedy,
            nextAction: expect.objectContaining({ destination: 'settings' }) }));
    // The same native cause of a deployment still leads to its log.
    expect(readDeploymentRefusalRecoveryV1('deployment_failed', { failureCause })?.nextAction.destination).toBe('logs');
});

it('explains Team resource access removal for resource_forbidden instead of falling back to the generic Deploy remedy', () => {
    const generic = projectDeploymentFailureRecoveryV1({});
    const projected = projectDeploymentFailureRecoveryV1({}, 'resource_forbidden');
    const recovery = readDeploymentRefusalRecoveryV1('resource_forbidden', projected);
    expect(projected.remedy).not.toBe(generic.remedy);
    expect(recovery).toMatchObject({
        remedy: expect.stringMatching(/no longer.*person who shared it/i),
        nextAction: { kind: 'navigate', destination: 'permissions', label: 'View permissions' },
    });
    // Receipts saved with the earlier wording read the same.
    expect(readDeploymentRefusalRecoveryV1('resource_forbidden', { ...projected, remedy:
        'Access to a required Team resource was removed or denied for this deployment. Confirm access or have someone with access run the deployment again.',
    })?.remedy).toBe(projected.remedy);
});

it('lets the step a person took choose the sentence when the refusal only says something general', () => {
    const read = (code: string, request?: Parameters<typeof readDeploymentRefusalRecoveryV1>[2], details: Record<string, unknown> = {}) => {
        const recovery = readDeploymentRefusalRecoveryV1(code, details, request);
        return [readDeploymentFailureRecoverySentencesV1(code, details, request).remedy?.id, recovery?.nextAction.destination];
    };
    expect(read('credential_scope_denied', { deploy: true })).toEqual(['deployment_access_denied', 'permissions']);
    expect(read('target_unavailable', { buildLogRead: true })).toEqual(['build_log_computer_away', 'machines']);
    expect(read('source_access_denied', { buildLogRead: true })).toEqual(['deployment_access_denied', 'permissions']);
    expect(read('deployment_source_unavailable', { retainedFolder: true })).toEqual(['retained_folder_gone', 'history']);
    // A receipt that stored the general sentence reads the same.
    const stored = projectDeploymentFailureRecoveryV1({}, 'deployment_source_unavailable');
    expect(read('deployment_source_unavailable', { retainedFolder: true }, stored)).toEqual(['retained_folder_gone', 'history']);
    // Everywhere else these codes keep their own meaning.
    expect(read('credential_scope_denied')).toEqual(['credential_scope_denied', 'connectedAccounts']);
    expect(read('target_unavailable')).toEqual(['target_unavailable', 'settings']);
    expect(read('source_access_denied')).toEqual(['source_access_denied', 'source']);
    expect(read('deployment_source_unavailable')[0]).toBe('deployment_source_unavailable');
});

it('still names the connected account when a deploy carries what the platform refused', () => {
    const failureCause = { errorCode: 'credential_scope_denied', phase: 'deployment.platform.deploy' };
    expect(readDeploymentRefusalRecoveryV1('credential_scope_denied', { failureCause }, { deploy: true })?.nextAction.destination)
        .toBe('connectedAccounts');
    expect(readDeploymentRefusalRecoveryV1('provider_request_failed', { reason: 'credential_scope_denied' }, { deploy: true })?.nextAction.destination)
        .toBe('connectedAccounts');
});

it('says that a computer manager is needed when the computer refused for that reason', () => {
    const failureCause = { errorCode: 'machine_manage_required', phase: 'rpc.admission.machine' };
    expect(readDeploymentFailureRecoverySentencesV1('credential_scope_denied', { failureCause }).remedy).toEqual({ id: 'machine_manage_needed' });
    expect(readDeploymentRefusalRecoveryV1('credential_scope_denied', {}, undefined,
        { ...failureCause, errorClass: 'Error' } as never)?.nextAction.destination).toBe('machines');
});
