import type { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import type { PromptLibraryCatalogUnavailableReasonV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import type { SessionSkillPlanV1 } from '@happier-dev/protocol/prompts/library/skills/resolveSessionSkillPlanV1';

/** Why a runner's skill plan is unavailable; forwarded catalog reasons keep their own identity. */
export type RunnerSkillsUnavailableReason =
  | typeof REQUESTER_ADMITTED_FACTS_UNAVAILABLE
  | 'requester_account_context_unavailable' | 'project_context_unavailable' | 'project_skill_migration_unavailable'
  | 'skill_rules_unavailable' | 'catalog-unobserved' | 'session_skill_selection_unavailable' | 'skill_plan_unavailable'
  | 'content_unreadable' | 'native_scan_failed' | 'materialize_failed' | 'skill_rules_changed' | 'scope-retired'
  | PromptLibraryCatalogUnavailableReasonV1 | 'loading';

type SkillNoticeReason = RunnerSkillsUnavailableReason | SessionSkillPlanV1['items'][number]['reason']
  | SessionSkillPlanV1['diagnostics'][number]['kind'] | 'launch_path_unsupported' | typeof SKILL_NOTICE_UNKNOWN_DETAIL;

/** The shared code for a cause this table does not know; its words stay in the runner log, never on the wire. */
export const SKILL_NOTICE_UNKNOWN_DETAIL = 'skill_preparation_failed';

/**
 * Each reason's wire `detail`: one snake_case code per cause, so the app treats it as a code and never shows it as words.
 * `satisfies` makes a new reason a compile error here instead of a raw string in the transcript.
 */
const SKILL_NOTICE_DETAIL = {
  requester_admitted_facts_unavailable: 'requester_admitted_facts_unavailable',
  requester_account_context_unavailable: 'requester_account_context_unavailable',
  project_context_unavailable: 'project_context_unavailable',
  project_skill_migration_unavailable: 'project_skill_migration_unavailable',
  skill_rules_unavailable: 'skill_rules_unavailable',
  'catalog-unobserved': 'catalog_unobserved',
  session_skill_selection_unavailable: 'session_skill_selection_unavailable',
  skill_plan_unavailable: 'skill_plan_unavailable',
  content_unreadable: 'content_unreadable',
  native_scan_failed: 'native_scan_failed',
  materialize_failed: 'materialize_failed',
  skill_rules_changed: 'skill_rules_changed',
  'scope-retired': 'scope_retired',
  loading: 'catalog_loading',
  failed: 'catalog_failed',
  'account-not-found': 'account_not_found',
  'account-inconsistent': 'account_inconsistent',
  'account-mode-mismatch': 'account_mode_mismatch',
  'encryption-material-unavailable': 'encryption_material_unavailable',
  'invalid-stored-content': 'invalid_stored_content',
  unauthorized: 'catalog_unauthorized',
  forbidden: 'catalog_forbidden',
  unsupported: 'catalog_unsupported',
  unreachable: 'catalog_unreachable',
  database_transaction_conflict_exhausted: 'database_transaction_conflict_exhausted',
  cancelled: 'catalog_cancelled',
  'source-version-conflict': 'source_version_conflict',
  'authority-not-confirmed': 'authority_not_confirmed',
  rule_on: 'rule_on',
  rule_off: 'rule_off',
  no_rule: 'no_rule',
  session_added: 'session_added',
  session_removed: 'session_removed',
  managed_off: 'managed_off',
  not_portable: 'not_portable',
  agent_unsupported: 'agent_unsupported',
  native_same_name: 'native_same_name',
  duplicate_name: 'duplicate_name',
  launch_path_unsupported: 'launch_path_unsupported',
  skill_preparation_failed: SKILL_NOTICE_UNKNOWN_DETAIL,
} as const satisfies Record<SkillNoticeReason, `${string}_${string}`>;

/** The notice `detail` for a typed reason, or the shared unknown code for an executor's own words (an errno, a code). */
export function resolveSkillNoticeDetail(reason: string): Readonly<{ detail: string; unknown?: string }> {
  return Object.hasOwn(SKILL_NOTICE_DETAIL, reason)
    ? { detail: SKILL_NOTICE_DETAIL[reason as SkillNoticeReason] }
    : { detail: SKILL_NOTICE_UNKNOWN_DETAIL, unknown: reason };
}
