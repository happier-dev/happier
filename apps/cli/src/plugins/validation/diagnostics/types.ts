import { z } from 'zod/mini';
import { BUNDLED_PLUGIN_PUBLICATION_DIAGNOSTIC_CODES } from '@happier-dev/cli-common/bundledPluginPublicationPolicy';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginDiagnosticStageV1Schema, PluginDiagnosticTextV1Schema } from '@happier-dev/protocol/daemon/pluginContributionIntrospection';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';

const HostPluginContributionIdentityV1Schema = asHostProtocolZod(
  PluginContributionIdentityV1Schema,
);

export function isWriterClaimLayoutRefusal(code: string): code is 'collection_quota_incompatible' | 'database_transaction_timeout' {
  return code === 'collection_quota_incompatible' || code === 'database_transaction_timeout';
}

export const PluginDiagnosticCodeSchema = z.enum([
  'plugin_source_missing',
  'plugin_source_kind_unsupported',
  'plugin_manifest_missing',
  ...BUNDLED_PLUGIN_PUBLICATION_DIAGNOSTIC_CODES,
  'plugin_manifest_duplicate_id',
  'plugin_manifest_semantic_invalid',
  'plugin_contribution_skipped',
  'plugin_optional_reference_unavailable',
  'plugin_manifest_engine_incompatible',
  'plugin_trust_approval_required',
  'plugin_untrusted',
  'plugin_daemon_module_load_failed',
  'plugin_account_execution_artifact_unavailable',
  'plugin_activation_failed',
  'plugin_runtime_capability_missing',
  'plugin_permission_missing',
  'plugin_backend_engine_undeclared_backend_id',
  'plugin_backend_engine_duplicate_backend_id',
  'plugin_agent_runtime_undeclared_agent_id',
  // One Agent's provider leaf refused its configured External Sessions source.
  // This is author-actionable without making the entire plugin unavailable.
  'plugin_external_session_source_refused',
  'collection_quota_incompatible',
  'database_transaction_timeout',
  'plugin_agent_runtime_duplicate_agent_id',
  'plugin_daemon_auth_bridge_invalid_service_id',
  'plugin_daemon_auth_bridge_duplicate_service_id',
  'plugin_tool_undeclared_id',
  'plugin_command_undeclared_id',
  'plugin_hook_undeclared_id',
  'plugin_hook_unsupported_id',
  'plugin_lifecycle_handler_undeclared_id',
  'plugin_notification_category_undeclared_id',
  'plugin_notification_category_duplicate_id',
  'plugin_notification_channel_undeclared_id',
  'plugin_notification_channel_duplicate_id',
  'plugin_execution_run_profile_undeclared_id',
  'plugin_execution_run_profile_duplicate_id',
  'plugin_request_interceptor_invalid_registration',
  'plugin_request_interceptor_manifest_fields_redeclared',
  'plugin_request_interceptor_undeclared_id',
  'plugin_request_interceptor_duplicate_id',
  'plugin_scm_hosting_provider_invalid_registration',
  'plugin_scm_hosting_provider_undeclared_id',
  'plugin_scm_hosting_provider_duplicate_id',
  'scm_hosting_provider_duplicate',
  'plugin_scm_backend_invalid_registration',
  'plugin_scm_backend_undeclared_id',
  'plugin_scm_backend_duplicate_id',
  'plugin_scm_backend_missing_activation',
  'plugin_scm_backend_activation_drift',
  'scm_backend_duplicate',
  'plugin_mcp_server_undeclared_id',
  'plugin_mcp_discovery_source_undeclared_id',
  'installable_duplicate_key',
  'installable_duplicate_capability',
  'plugin_hook_handler_missing',
  'plugin_hook_handler_invalid',
  'plugin_action_undeclared_id',
  'plugin_action_duplicate_id',
  'plugin_action_metadata_drift',
  'plugin_action_manifest_fields_redeclared',
  'plugin_tool_manifest_fields_redeclared',
  'plugin_command_manifest_fields_redeclared',
  'plugin_manifest_engine_range_invalid',
  'plugin_compatibility_projection_invalid',
  'plugin_compatibility_projection_missing',
  // The packed distributable package violates the public Plugin SDK runtime
  // dependency contract (absent, forbidden form, unsupported specifier, or
  // unresolvable from the isolated pack environment).
  'plugin_pack_sdk_dependency_invalid',
  'target_absent',
  'point_absent',
  'protocol_unsupported',
  'required_operation_missing',
  'action_not_found',
  'action_schema_invalid',
  'action_surface_mismatch',
  'action_danger_level_mismatch',
  'descriptor_unsupported',
  'descriptor_missing',
  'descriptor_invalid',
  'required_surface_missing',
  'surface_schema_invalid',
  'renderer_not_found',
  'contribution_identity_conflict',
  'contributor_contribution_limit_exceeded',
  'snapshot_limit_exceeded',
  'contributor_retired',
  'target_retired',
  'target_semantics_unavailable',
  'descriptor_semantic_invalid',
  'surface_semantic_invalid',
]);
export type PluginDiagnosticCode = z.infer<typeof PluginDiagnosticCodeSchema>;

/**
 * One optional bundled plugin that publication excluded, carried from the
 * build-time producer (`scripts/workspaces/bundledPluginPublicationFailure.mjs`,
 * whose `.d.mts` mirrors this shape) into the generated manifests and catalog.
 */
export type BundledPluginPublicationFailure = Readonly<{
  packageName: string;
  pluginId: string;
  diagnostic: Readonly<{
    code: Extract<PluginDiagnosticCode, 'plugin_package_build_failed' | 'plugin_manifest_invalid' | 'plugin_ui_artifact_invalid'>;
    message: string;
  }>;
}>;

/**
 * An author-actionable source location, always relative to the plugin's local
 * development project root. Present only for a locally trusted development
 * plugin whose authenticated root is known; every other realm publishes the
 * ordinary redacted message and nothing else.
 */
export const PluginDiagnosticSourceLocationSchema = z.strictObject({
  file: z.string().check(z.trim(), z.minLength(1)),
  line: z.optional(z.number().check(z.int(), z.positive())),
  column: z.optional(z.number().check(z.int(), z.nonnegative())),
});
export type PluginDiagnosticSourceLocationRecord = z.infer<
  typeof PluginDiagnosticSourceLocationSchema
>;

export const PluginCompatibilityDiagnosticSchema = z.strictObject({
  code: PluginDiagnosticCodeSchema,
  message: PluginDiagnosticTextV1Schema,
  contribution: z.optional(HostPluginContributionIdentityV1Schema),
  details: z.optional(PluginJsonValueV2Schema),
  stage: z.optional(PluginDiagnosticStageV1Schema),
  /** Local-development realm only; see `PluginDiagnosticSourceLocationSchema`. */
  source: z.optional(PluginDiagnosticSourceLocationSchema),
  /** Local-development realm only: root-rebased, credential- and path-redacted. */
  stack: z.optional(PluginDiagnosticTextV1Schema),
});
export type PluginCompatibilityDiagnostic = z.infer<typeof PluginCompatibilityDiagnosticSchema>;
