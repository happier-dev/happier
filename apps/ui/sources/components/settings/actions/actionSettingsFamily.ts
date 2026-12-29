import { ACTION_ID_FAMILIES_V1, type ActionId, type ActionIdFamilyV1 } from '@happier-dev/protocol/actions/actionIds';
import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { parseQualifiedPluginResourcePolicyId, type ActionSettingsActionId } from '@happier-dev/protocol/actions/actionSettings';

import type { TranslationKey } from '@/text';

/** Categories and subgroups in picker order. Protocol families keep their grant identity. */
export const ACTION_SETTINGS_CATEGORY_SUBGROUPS = {
    session: ['conversation', 'lifecycle', 'organization', 'access', 'execution'],
    agents: ['configuration', 'setup', 'voice'],
    prompts: ['prompts', 'memory'],
    workflows: ['workflows', 'automations'],
    projects: ['setup', 'execution'],
    scm: ['git', 'review'],
    files: ['files', 'code'],
    artifacts: ['artifacts', 'documents'],
    boards: ['boards', 'tasks'],
    deployments: ['deployments', 'data'],
    localServices: ['services', 'previews'],
    machines: ['connect', 'manage', 'access'],
    resources: ['resources'],
    homes: ['homes', 'teams'],
    account: ['account', 'access', 'appSettings', 'plans'],
    connections: ['services', 'secrets', 'mcp'],
    plugins: ['management', 'development'],
    browser: ['control', 'automation'],
    simulator: ['simulator', 'computer'],
    appearance: ['workspace', 'appearance', 'shell'],
    notifications: ['notifications'],
    usage: ['usage'],
    community: ['community', 'publishing'],
    diagnostics: ['updates', 'diagnostics'],
    general: ['general'],
} as const;

export type ActionSettingsFamily = keyof typeof ACTION_SETTINGS_CATEGORY_SUBGROUPS;

export const ACTION_SETTINGS_FAMILY_ORDER = Object.keys(ACTION_SETTINGS_CATEGORY_SUBGROUPS) as readonly ActionSettingsFamily[];

export const ACTION_SETTINGS_FAMILY_TITLE_KEYS: Readonly<Record<ActionSettingsFamily, Extract<TranslationKey, `settingsActions.families.${string}.title`>>> = {
    session: 'settingsActions.families.session.title',
    agents: 'settingsActions.families.agents.title',
    prompts: 'settingsActions.families.prompts.title',
    workflows: 'settingsActions.families.workflows.title',
    projects: 'settingsActions.families.projects.title',
    scm: 'settingsActions.families.scm.title',
    files: 'settingsActions.families.files.title',
    artifacts: 'settingsActions.families.artifacts.title',
    boards: 'settingsActions.families.boards.title',
    deployments: 'settingsActions.families.deployments.title',
    localServices: 'settingsActions.families.localServices.title',
    machines: 'settingsActions.families.machines.title',
    resources: 'settingsActions.families.resources.title',
    homes: 'settingsActions.families.homes.title',
    account: 'settingsActions.families.account.title',
    connections: 'settingsActions.families.connections.title',
    plugins: 'settingsActions.families.plugins.title',
    browser: 'settingsActions.families.browser.title',
    simulator: 'settingsActions.families.simulator.title',
    appearance: 'settingsActions.families.appearance.title',
    notifications: 'settingsActions.families.notifications.title',
    usage: 'settingsActions.families.usage.title',
    community: 'settingsActions.families.community.title',
    diagnostics: 'settingsActions.families.diagnostics.title',
    general: 'settingsActions.families.general.title',
};

/** Only Resources is divided by the protocol Action's effect and safety facts. */
export const ACTION_SETTINGS_FAMILY_SPLIT: Partial<Record<ActionSettingsFamily, 'safety'>> = {
    resources: 'safety',
};

type Placement = {
    [Category in ActionSettingsFamily]: Readonly<{
        category: Category;
        subgroup: (typeof ACTION_SETTINGS_CATEGORY_SUBGROUPS)[Category][number];
    }>;
}[ActionSettingsFamily];

const PROTOCOL_FAMILY_PLACEMENTS = {
    messaging: { category: 'session', subgroup: 'conversation' },
    composer_ingress: { category: 'session', subgroup: 'conversation' },
    session_authoring: { category: 'session', subgroup: 'conversation' },
    session_transcripts: { category: 'session', subgroup: 'conversation' },
    session_read_state: { category: 'session', subgroup: 'conversation' },
    session_message_pins: { category: 'session', subgroup: 'conversation' },
    session_lifecycle: { category: 'session', subgroup: 'lifecycle' },
    session_control: { category: 'session', subgroup: 'lifecycle' },
    session_agent_transition: { category: 'session', subgroup: 'lifecycle' },
    session_targeting: { category: 'session', subgroup: 'lifecycle' },
    session_follow: { category: 'session', subgroup: 'lifecycle' },
    external_sessions: { category: 'session', subgroup: 'lifecycle' },
    session_attention: { category: 'session', subgroup: 'lifecycle' },
    session_organization_move: { category: 'session', subgroup: 'organization' },
    session_organization_resources: { category: 'session', subgroup: 'organization' },
    session_board: { category: 'session', subgroup: 'organization' },
    session_access: { category: 'session', subgroup: 'access' },
    session_permissions: { category: 'session', subgroup: 'access' },
    session_capabilities: { category: 'session', subgroup: 'access' },
    session_tools: { category: 'session', subgroup: 'access' },
    execution_run_control: { category: 'session', subgroup: 'execution' },
    session_terminals: { category: 'session', subgroup: 'execution' },
    subagent_registry: { category: 'session', subgroup: 'execution' },

    agent_acp_catalog: { category: 'agents', subgroup: 'configuration' },
    launch_profiles: { category: 'agents', subgroup: 'configuration' },
    crews: { category: 'agents', subgroup: 'configuration' },
    providers: { category: 'agents', subgroup: 'configuration' },
    model_preferences: { category: 'agents', subgroup: 'configuration' },
    machine_agent_install: { category: 'agents', subgroup: 'setup' },
    machine_agent_sign_in: { category: 'agents', subgroup: 'setup' },
    voice_controls: { category: 'agents', subgroup: 'voice' },
    companion_controls: { category: 'agents', subgroup: 'voice' },

    prompt_library: { category: 'prompts', subgroup: 'prompts' },
    prompt_picker: { category: 'prompts', subgroup: 'prompts' },
    memory: { category: 'prompts', subgroup: 'memory' },

    workflows: { category: 'workflows', subgroup: 'workflows' },
    workflow_authoring: { category: 'workflows', subgroup: 'workflows' },
    workflow_effects: { category: 'workflows', subgroup: 'workflows' },
    workflow_diagnostics: { category: 'workflows', subgroup: 'workflows' },
    workflow_event_catalog: { category: 'workflows', subgroup: 'workflows' },
    automation_occurrences: { category: 'workflows', subgroup: 'automations' },
    automation_schedule: { category: 'workflows', subgroup: 'automations' },
    automation_events: { category: 'workflows', subgroup: 'automations' },
    automation_conversation: { category: 'workflows', subgroup: 'automations' },

    project_sources: { category: 'projects', subgroup: 'setup' },
    project_readiness: { category: 'projects', subgroup: 'setup' },
    project_definitions: { category: 'projects', subgroup: 'setup' },
    project_execution: { category: 'projects', subgroup: 'execution' },
    project_workers: { category: 'projects', subgroup: 'execution' },

    scm_git: { category: 'scm', subgroup: 'git' },
    scm_repository: { category: 'scm', subgroup: 'git' },
    scm_pull_request: { category: 'scm', subgroup: 'review' },
    scm_diff_summary: { category: 'scm', subgroup: 'review' },
    review_reads: { category: 'scm', subgroup: 'review' },
    review_comments: { category: 'scm', subgroup: 'review' },
    intent_start: { category: 'scm', subgroup: 'review' },

    filesystem: { category: 'files', subgroup: 'files' },
    workspace_file_search: { category: 'files', subgroup: 'files' },
    client_files: { category: 'files', subgroup: 'files' },
    code_intelligence: { category: 'files', subgroup: 'code' },

    artifacts: { category: 'artifacts', subgroup: 'artifacts' },
    artifact_folders: { category: 'artifacts', subgroup: 'artifacts' },
    artifact_access: { category: 'artifacts', subgroup: 'artifacts' },
    collection_space_membership: { category: 'artifacts', subgroup: 'artifacts' },
    doc_collaboration: { category: 'artifacts', subgroup: 'documents' },
    media_annotation: { category: 'artifacts', subgroup: 'documents' },
    copied_stock_media: { category: 'artifacts', subgroup: 'documents' },
    unsplash_media: { category: 'artifacts', subgroup: 'documents' },
    capture_viewing: { category: 'artifacts', subgroup: 'documents' },

    boards: { category: 'boards', subgroup: 'boards' },
    reports: { category: 'boards', subgroup: 'boards' },
    internal_tasks: { category: 'boards', subgroup: 'tasks' },
    todo_session_link: { category: 'boards', subgroup: 'tasks' },
    list_reorder: { category: 'boards', subgroup: 'tasks' },

    deployments: { category: 'deployments', subgroup: 'deployments' },
    deployment_suggestions: { category: 'deployments', subgroup: 'deployments' },
    hosted_data_views: { category: 'deployments', subgroup: 'data' },

    local_services_inventory: { category: 'localServices', subgroup: 'services' },
    local_services_launcher: { category: 'localServices', subgroup: 'services' },
    local_services_actions: { category: 'localServices', subgroup: 'services' },
    local_services_preview: { category: 'localServices', subgroup: 'previews' },
    local_services_public_preview: { category: 'localServices', subgroup: 'previews' },

    machine_connection: { category: 'machines', subgroup: 'connect' },
    machine_reachability: { category: 'machines', subgroup: 'connect' },
    remote_hosts: { category: 'machines', subgroup: 'connect' },
    machine_pools: { category: 'machines', subgroup: 'manage' },
    managed_machines: { category: 'machines', subgroup: 'manage' },
    machine_presets: { category: 'machines', subgroup: 'manage' },
    ephemeral_runner: { category: 'machines', subgroup: 'manage' },
    local_daemon_services: { category: 'machines', subgroup: 'manage' },
    machine_scheduled: { category: 'machines', subgroup: 'manage' },
    machine_reboot: { category: 'machines', subgroup: 'manage' },
    machine_access: { category: 'machines', subgroup: 'access' },
    machine_roles: { category: 'machines', subgroup: 'access' },
    machine_isolation: { category: 'machines', subgroup: 'access' },
    machine_agent_isolation: { category: 'machines', subgroup: 'access' },
    machine_admin_access: { category: 'machines', subgroup: 'access' },

    machine_vitals: { category: 'resources', subgroup: 'resources' },
    machine_processes: { category: 'resources', subgroup: 'resources' },
    machine_storage: { category: 'resources', subgroup: 'resources' },
    machine_resources: { category: 'resources', subgroup: 'resources' },
    machine_guard: { category: 'resources', subgroup: 'resources' },
    machine_work_summary: { category: 'resources', subgroup: 'resources' },

    home_runtime: { category: 'homes', subgroup: 'homes' },
    home_governance: { category: 'homes', subgroup: 'homes' },
    home_identity: { category: 'homes', subgroup: 'homes' },
    home_hub_layout: { category: 'homes', subgroup: 'homes' },
    account_home_continuation: { category: 'homes', subgroup: 'homes' },
    teams: { category: 'homes', subgroup: 'teams' },
    roles: { category: 'homes', subgroup: 'teams' },
    organization_policy: { category: 'homes', subgroup: 'teams' },
    identity_providers: { category: 'homes', subgroup: 'teams' },

    account_profile: { category: 'account', subgroup: 'account' },
    account_lifecycle: { category: 'account', subgroup: 'account' },
    account_sessions: { category: 'account', subgroup: 'account' },
    account_security: { category: 'account', subgroup: 'account' },
    account_api_tokens: { category: 'account', subgroup: 'access' },
    approvals: { category: 'account', subgroup: 'access' },
    capability_rules: { category: 'account', subgroup: 'access' },
    settings_declarations: { category: 'account', subgroup: 'appSettings' },
    plans: { category: 'account', subgroup: 'plans' },

    connected_services_configuration: { category: 'connections', subgroup: 'services' },
    identity_github_apps: { category: 'connections', subgroup: 'services' },
    personal_saved_secrets: { category: 'connections', subgroup: 'secrets' },
    secret_requests: { category: 'connections', subgroup: 'secrets' },
    saved_secret_sharing: { category: 'connections', subgroup: 'secrets' },
    mcp_servers: { category: 'connections', subgroup: 'mcp' },
    mcp_apps: { category: 'connections', subgroup: 'mcp' },

    plugin_account_administration: { category: 'plugins', subgroup: 'management' },
    plugin_settings_administration: { category: 'plugins', subgroup: 'management' },
    plugin_permission_grants: { category: 'plugins', subgroup: 'management' },
    registries: { category: 'plugins', subgroup: 'management' },
    npm_registry_profiles: { category: 'plugins', subgroup: 'management' },
    skills: { category: 'plugins', subgroup: 'management' },
    plugin_dev_loop: { category: 'plugins', subgroup: 'development' },
    plugin_webhooks: { category: 'plugins', subgroup: 'development' },
    plugin_execution_origin: { category: 'plugins', subgroup: 'development' },
    account_plugin_data: { category: 'plugins', subgroup: 'development' },
    plugin_collection_sharing: { category: 'plugins', subgroup: 'development' },

    browser_control: { category: 'browser', subgroup: 'control' },
    browser_context: { category: 'browser', subgroup: 'control' },
    browser_diagnostics: { category: 'browser', subgroup: 'control' },
    browser_automation: { category: 'browser', subgroup: 'automation' },
    browser_recording: { category: 'browser', subgroup: 'automation' },

    devices_simulator: { category: 'simulator', subgroup: 'simulator' },
    computer: { category: 'simulator', subgroup: 'computer' },
    screen_capture_delivery: { category: 'simulator', subgroup: 'computer' },

    workspace_layout: { category: 'appearance', subgroup: 'workspace' },
    desktop_windows: { category: 'appearance', subgroup: 'workspace' },
    desktop_shell: { category: 'appearance', subgroup: 'workspace' },
    widgets: { category: 'appearance', subgroup: 'workspace' },
    themes: { category: 'appearance', subgroup: 'appearance' },
    app_shell: { category: 'appearance', subgroup: 'shell' },
    current_ui_context: { category: 'appearance', subgroup: 'shell' },
    command_palette: { category: 'appearance', subgroup: 'shell' },
    find: { category: 'appearance', subgroup: 'shell' },
    clipboard: { category: 'appearance', subgroup: 'shell' },
    external_links: { category: 'appearance', subgroup: 'shell' },

    notifications: { category: 'notifications', subgroup: 'notifications' },
    notification_configuration: { category: 'notifications', subgroup: 'notifications' },

    usage: { category: 'usage', subgroup: 'usage' },
    usage_sources: { category: 'usage', subgroup: 'usage' },

    community_index: { category: 'community', subgroup: 'community' },
    friends: { category: 'community', subgroup: 'community' },
    discussion: { category: 'community', subgroup: 'community' },
    growth_social_posts: { category: 'community', subgroup: 'publishing' },
    bot_templates: { category: 'community', subgroup: 'publishing' },

    app_updates: { category: 'diagnostics', subgroup: 'updates' },
    updates: { category: 'diagnostics', subgroup: 'updates' },
    diagnostics: { category: 'diagnostics', subgroup: 'diagnostics' },
    peer_mediation_observability: { category: 'diagnostics', subgroup: 'diagnostics' },
    bug_report_submission: { category: 'diagnostics', subgroup: 'diagnostics' },
    daemon_admin: { category: 'diagnostics', subgroup: 'diagnostics' },

    observation: { category: 'general', subgroup: 'general' },
    operation_output: { category: 'general', subgroup: 'general' },
    discovery: { category: 'general', subgroup: 'general' },
    scope: { category: 'general', subgroup: 'general' },
    inventory: { category: 'general', subgroup: 'general' },
} as const satisfies Record<ActionIdFamilyV1, Placement>;

type CrossCuttingFamily = 'inventory' | 'scope' | 'operation_output' | 'observation';
type CrossCuttingActionId = typeof ACTION_ID_FAMILIES_V1[CrossCuttingFamily][number];

/** Cross-cutting Actions each have a home. Other Actions inherit their family placement unless listed here. */
const ACTION_PLACEMENTS = {
    'agents.backends.list': { category: 'agents', subgroup: 'configuration' },
    'machines.agents.list': { category: 'agents', subgroup: 'configuration' },
    'agents.models.list': { category: 'agents', subgroup: 'configuration' },
    'agents.config_options.list': { category: 'agents', subgroup: 'configuration' },
    'agents.session_modes.list': { category: 'agents', subgroup: 'configuration' },
    'sessions.spawn.profiles.list': { category: 'agents', subgroup: 'configuration' },
    'shell.column.get': { category: 'appearance', subgroup: 'workspace' },
    'shell.column.set': { category: 'appearance', subgroup: 'workspace' },
    'settings.column.filter.get': { category: 'appearance', subgroup: 'shell' },
    'settings.column.filter.set': { category: 'appearance', subgroup: 'shell' },
    'settings.column.filter.clear': { category: 'appearance', subgroup: 'shell' },
    'discussion.list.view.get': { category: 'community', subgroup: 'community' },
    'discussion.list.view.set': { category: 'community', subgroup: 'community' },
    'discussion.list.view.reset': { category: 'community', subgroup: 'community' },
    'sessions.spawn.connected_services.list': { category: 'connections', subgroup: 'services' },
    'sessions.spawn.mcp_servers.preview': { category: 'connections', subgroup: 'mcp' },
    'paths.list_recent': { category: 'files', subgroup: 'files' },
    'file.editor.save': { category: 'files', subgroup: 'files' },
    'file.editor.resolve': { category: 'files', subgroup: 'files' },
    'file.view.get': { category: 'files', subgroup: 'files' },
    'file.view.set': { category: 'files', subgroup: 'files' },
    'file.view.preference.set': { category: 'files', subgroup: 'files' },
    'action.operations.list': { category: 'general', subgroup: 'general' },
    'action.operations.get': { category: 'general', subgroup: 'general' },
    'action.operations.cancel': { category: 'general', subgroup: 'general' },
    'action.operations.task.respond': { category: 'general', subgroup: 'general' },
    'wait': { category: 'general', subgroup: 'general' },
    'servers.list': { category: 'homes', subgroup: 'homes' },
    'machines.list': { category: 'machines', subgroup: 'connect' },
    'machines.detail': { category: 'machines', subgroup: 'connect' },
    'machines.presence.read': { category: 'machines', subgroup: 'connect' },
    'projects.setup.set': { category: 'projects', subgroup: 'setup' },
    'projects.sessionDefaults.get': { category: 'projects', subgroup: 'setup' },
    'projects.context.update': { category: 'projects', subgroup: 'setup' },
    'projects.organization.update': { category: 'projects', subgroup: 'setup' },
    'projects.visibility.set': { category: 'projects', subgroup: 'setup' },
    'projects.workspace.update': { category: 'projects', subgroup: 'setup' },
    'projects.services.pin': { category: 'projects', subgroup: 'setup' },
    'projects.workspace.forget': { category: 'projects', subgroup: 'setup' },
    'projects.list': { category: 'projects', subgroup: 'setup' },
    'projects.open': { category: 'projects', subgroup: 'setup' },
    'projects.execution.output.read': { category: 'projects', subgroup: 'execution' },
    'projects.execution.output.open': { category: 'projects', subgroup: 'execution' },
    'projects.execution.output.copy': { category: 'projects', subgroup: 'execution' },
    'prompts.invocations.list': { category: 'prompts', subgroup: 'prompts' },
    'prompts.invocation.resolve': { category: 'prompts', subgroup: 'prompts' },
    'session.list.view.get': { category: 'session', subgroup: 'organization' },
    'session.list.view.set': { category: 'session', subgroup: 'organization' },
    'session.list.view.reset': { category: 'session', subgroup: 'organization' },
    'review.engines.list': { category: 'scm', subgroup: 'review' },
    'workflow.library.view.get': { category: 'workflows', subgroup: 'workflows' },
    'workflow.library.view.set': { category: 'workflows', subgroup: 'workflows' },
    'workflow.library.view.reset': { category: 'workflows', subgroup: 'workflows' },
    'workflow.run.view.get': { category: 'workflows', subgroup: 'workflows' },
    'workflow.run.view.set': { category: 'workflows', subgroup: 'workflows' },
    'workflow.run.view.reset': { category: 'workflows', subgroup: 'workflows' },

    'machines.command.run': { category: 'machines', subgroup: 'manage' },
    'workspace.files.exec': { category: 'session', subgroup: 'execution' },
    'machines.worker.policy.get': { category: 'machines', subgroup: 'manage' },
    'machines.worker.policy.set': { category: 'machines', subgroup: 'manage' },
    'machines.alwaysOn.enrollment.set': { category: 'machines', subgroup: 'manage' },
    'machines.maintenance.get': { category: 'machines', subgroup: 'manage' },
    'machines.maintenance.set': { category: 'machines', subgroup: 'manage' },
    [MACHINE_REPAIR_ACTION_IDS_V1.get]: { category: 'machines', subgroup: 'manage' },
    [MACHINE_REPAIR_ACTION_IDS_V1.restart]: { category: 'machines', subgroup: 'manage' },
    [MACHINE_REPAIR_ACTION_IDS_V1.reboot]: { category: 'machines', subgroup: 'manage' },
    [MACHINE_REPAIR_ACTION_IDS_V1.disable]: { category: 'machines', subgroup: 'manage' },
    'machines.driveReach.get': { category: 'machines', subgroup: 'manage' },
    'machines.driveReach.set': { category: 'machines', subgroup: 'manage' },
    'account.machineDriveReach.get': { category: 'machines', subgroup: 'manage' },
    'account.machineDriveReach.set': { category: 'machines', subgroup: 'manage' },
    'subagents.side_question.start': { category: 'session', subgroup: 'execution' },
    'subagents.plan.start': { category: 'session', subgroup: 'execution' },
    'subagents.delegate.start': { category: 'session', subgroup: 'execution' },
    'voice_agent.start': { category: 'agents', subgroup: 'voice' },
    'deployments.health.monitorPlacement.set': { category: 'deployments', subgroup: 'deployments' },
    'session.retention.leaving.list': { category: 'session', subgroup: 'lifecycle' },
    'session.retention.leaving.dismiss': { category: 'session', subgroup: 'lifecycle' },
    'session.retention.summary.get': { category: 'session', subgroup: 'lifecycle' },
    'session.export': { category: 'session', subgroup: 'lifecycle' },
    'app.icon.list': { category: 'appearance', subgroup: 'appearance' },
    'app.icon.set': { category: 'appearance', subgroup: 'appearance' },
    'session.pending.reorder': { category: 'session', subgroup: 'conversation' },
    'session.work.get': { category: 'session', subgroup: 'conversation' },
    'session.draft.open': { category: 'session', subgroup: 'conversation' },
    'session.draft.append': { category: 'session', subgroup: 'conversation' },
    'session.draft.delete': { category: 'session', subgroup: 'conversation' },
    'session.draft.model.set': { category: 'session', subgroup: 'conversation' },
    'session.draft.agent.set': { category: 'session', subgroup: 'conversation' },
    'session.draft.directory.set': { category: 'session', subgroup: 'conversation' },
    'inbox.notice.reminder.set': { category: 'notifications', subgroup: 'notifications' },
    'inbox.notice.dismiss': { category: 'notifications', subgroup: 'notifications' },
    'inbox.get': { category: 'notifications', subgroup: 'notifications' },
    'inbox.mark_all_read': { category: 'notifications', subgroup: 'notifications' },
    'session.role.set': { category: 'session', subgroup: 'access' },
    'session.roles.override.set': { category: 'session', subgroup: 'access' },
    'session.roles.override.clear': { category: 'session', subgroup: 'access' },
    'session.roles.add': { category: 'session', subgroup: 'access' },
    'session.roles.remove': { category: 'session', subgroup: 'access' },
    'session.roles.apply_to_reports': { category: 'session', subgroup: 'access' },
    'session.notes.set': { category: 'session', subgroup: 'organization' },
    'homes.reconnect': { category: 'homes', subgroup: 'homes' },
    'homes.connect': { category: 'homes', subgroup: 'homes' },
    'homes.switch': { category: 'homes', subgroup: 'homes' },
    'homes.forget': { category: 'homes', subgroup: 'homes' },
    'homes.connect_and_focus': { category: 'homes', subgroup: 'homes' },
    'homes.personal.create': { category: 'homes', subgroup: 'homes' },
    'machines.cli.updateRemote': { category: 'diagnostics', subgroup: 'updates' },
    'machines.doctor.snapshot': { category: 'diagnostics', subgroup: 'diagnostics' },
    'machines.security.inspect': { category: 'machines', subgroup: 'access' },
    'workspace.sync.conflict.resolve': { category: 'files', subgroup: 'files' },
    'workspace.sync.relationship.create': { category: 'files', subgroup: 'files' },
    'workspace.sync.relationship.replace': { category: 'files', subgroup: 'files' },
    'workspace.sync.relationship.disable': { category: 'files', subgroup: 'files' },
    'workspace.sync.relationship.enable': { category: 'files', subgroup: 'files' },
    'workspace.sync.relationship.flush': { category: 'files', subgroup: 'files' },
    'workspace.sync.relationship.terminate': { category: 'files', subgroup: 'files' },
    'workspace.sync.relationships.list': { category: 'files', subgroup: 'files' },
    'workspace.sync.conflicts.list': { category: 'files', subgroup: 'files' },
    'workspace.sync.conflict.inspect': { category: 'files', subgroup: 'files' },
    'projects.organization.color.set': { category: 'projects', subgroup: 'setup' },
    'projects.pages.list': { category: 'projects', subgroup: 'setup' },
    'projects.trust.list': { category: 'projects', subgroup: 'setup' },
    'projects.trust.revoke': { category: 'projects', subgroup: 'setup' },
    'projects.prepare': { category: 'projects', subgroup: 'setup' },
    'skills.rules.set': { category: 'plugins', subgroup: 'management' },
    'plugins.install': { category: 'plugins', subgroup: 'management' },
    'plugins.git.preview': { category: 'plugins', subgroup: 'management' },
    'plugins.uninstall': { category: 'plugins', subgroup: 'management' },
    'plugins.enable': { category: 'plugins', subgroup: 'management' },
    'plugins.disable': { category: 'plugins', subgroup: 'management' },
    'plugins.rollback': { category: 'plugins', subgroup: 'management' },
    'plugins.trust.forget': { category: 'plugins', subgroup: 'management' },
    'plugins.update_policy.set': { category: 'plugins', subgroup: 'management' },
    'plugins.list': { category: 'plugins', subgroup: 'management' },
    'mcp.rules.set': { category: 'connections', subgroup: 'mcp' },
    'store.publish': { category: 'community', subgroup: 'publishing' },
    'store.listing.publish_version': { category: 'community', subgroup: 'publishing' },
    'store.listing.update_metadata': { category: 'community', subgroup: 'publishing' },
    'store.withdraw': { category: 'community', subgroup: 'publishing' },
    'store.listing.appeal': { category: 'community', subgroup: 'publishing' },
} as const satisfies Record<CrossCuttingActionId, Placement> & Partial<Record<ActionId, Placement>>;

/** Whole-family grants keep a single row even when individual Actions appear in other categories. */
export function resolveActionIdFamilySettingsFamily(family: ActionIdFamilyV1): ActionSettingsFamily {
    return PROTOCOL_FAMILY_PLACEMENTS[family].category;
}

/** The user-facing name of one protocol Action family (API token grants choose these). */
export function actionIdFamilyTitleKey(family: ActionIdFamilyV1): 'friends.title' | `actionFamilies.${Exclude<ActionIdFamilyV1, 'friends'>}` {
    return family === 'friends' ? 'friends.title' : `actionFamilies.${family}`;
}

export type ActionSettingsPlacement = Placement & Readonly<{
    protocolFamily: ActionIdFamilyV1 | null;
    pluginId?: string;
}>;

function buildActionPlacementIndex(): ReadonlyMap<string, ActionSettingsPlacement> {
    const index = new Map<string, ActionSettingsPlacement>();
    const overrides: Partial<Record<ActionId, Placement>> = ACTION_PLACEMENTS;
    for (const [family, actionIds] of Object.entries(ACTION_ID_FAMILIES_V1) as [ActionIdFamilyV1, readonly ActionId[]][]) {
        for (const actionId of actionIds) {
            if (index.has(actionId)) continue;
            const placement = overrides[actionId] ?? PROTOCOL_FAMILY_PLACEMENTS[family];
            index.set(actionId, { ...placement, protocolFamily: family });
        }
    }
    return index;
}

const ACTION_PLACEMENT_INDEX = buildActionPlacementIndex();
const GENERAL_PLACEMENT: ActionSettingsPlacement = { category: 'general', subgroup: 'general', protocolFamily: null };

export function resolveActionSettingsPlacement(actionId: ActionSettingsActionId): ActionSettingsPlacement {
    const builtIn = ACTION_PLACEMENT_INDEX.get(actionId);
    if (builtIn) return builtIn;

    const contributed = parseQualifiedPluginActionId(actionId) ?? parseQualifiedPluginResourcePolicyId(actionId);
    return contributed
        ? { category: 'plugins', subgroup: 'management', protocolFamily: null, pluginId: contributed.pluginId }
        : GENERAL_PLACEMENT;
}
