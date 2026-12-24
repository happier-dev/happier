/**
 * Actions of our own plugins that another person in the Session may still ask for, each read once. An Action that writes the
 * Account's own data, publishes in its name or deletes at a connected service says `changesAccount: true` at its declaration instead.
 */
export const ACTIONS_THAT_LEAVE_THE_ACCOUNT_ALONE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  /** Creates or edits something at a service the Account connected. */
  atAnOutsideService: {
    jira: 'issues/create issues/edit issues/transition issues/comment',
    linear: 'linear/create linear/edit linear/transition linear/comment',
    posthog: 'posthog/resolve-issue posthog/suppress-issue posthog/unsuppress-issue posthog/assign-issue',
    'scm-azure-devops': 'pull-request-complete pull-request-abandon pull-request-reactivate pull-request-request-review pull-request-submit-review'
      + ' pull-request-thread-status pull-request-thread-comment-create pull-request-thread-reply',
    'scm-bitbucket': 'bitbucket/hosting/pull-request-create bitbucket/hosting/repository-create pull-request-merge pull-request-decline'
      + ' pull-request-comment-resolve pull-request-comment-unresolve pull-request-submit-review pull-request-review-comment-create'
      + ' pull-request-thread-reply',
    'scm-github': 'github/stars/star github/hosting/pull-request-create github/hosting/repository-create github/dependabot-alert/dismiss'
      + ' github/dependabot-alert/reopen github/code-scanning-alert/dismiss github/code-scanning-alert/reopen github/pull-request/file-viewed-set'
      + ' github/issue/closing-reference-add github/issue/closing-reference-remove github/issue/sub-issue-add github/issue/sub-issue-remove'
      + ' github/issue/sub-issue-reprioritize github/issue/blocked-by-add github/issue/blocked-by-remove github/issue/blocking-add'
      + ' github/issue/blocking-remove github/project/item-add github/project/item-remove github/project/field-set github/project/field-clear'
      + ' github/pull-request/edit github/entry/milestone-set github/issue/type-set github/entry/lock github/entry/unlock'
      + ' github/pull-request/change-base github/pull-request/head-branch-restore github/pull-request/revert github/issue/transfer github/issue/pin'
      + ' github/issue/unpin github/entry/subscribe github/entry/unsubscribe github/pull-request/pending-review-create'
      + ' github/pull-request/pending-review-submit github/pull-request/review-dismiss github/pull-request/convert-to-draft github/pull-request/merge'
      + ' github/pull-request/enqueue github/pull-request/dequeue github/pull-request/auto-merge-set github/pull-request/close'
      + ' github/pull-request/reopen github/pull-request/mark-ready github/pull-request/submit-review github/pull-request/review-comment-create'
      + ' github/issue/comment github/pull-request/update-branch github/pull-request/add-reviewers github/pull-request/remove-reviewers'
      + ' github/comment/edit github/comment/create github/issue/create github/issue/edit github/issue/transition github/issue/close'
      + ' github/issue/reopen github/issue/assignee-add github/issue/assignee-remove github/issue/label-add github/issue/label-remove'
      + ' github/actions/workflow-dispatch github/actions/workflow-enable github/actions/workflow-disable github/actions/run-rerun-all'
      + ' github/actions/run-rerun-failed github/actions/job-rerun github/actions/run-cancel github/actions/run-force-cancel'
      + ' github/actions/fork-run-approve github/releases/draft-create github/releases/draft-edit github/actions/deployment-approve'
      + ' github/actions/deployment-reject github/pull-request/thread-reply github/pull-request/thread-resolution',
    'scm-gitlab': 'gitlab/hosting/repository-create gitlab/hosting/merge-request-create gitlab/merge-request/merge gitlab/merge-request/mark-ready'
      + ' gitlab/merge-request/close gitlab/merge-request/reopen gitlab/issue/close gitlab/issue/reopen gitlab/merge-request/reviewer-change'
      + ' gitlab/merge-request/discussion-resolution gitlab/issue/assign gitlab/issue/label gitlab/merge-request/submit-review'
      + ' gitlab/merge-request/review-comment-create gitlab/issue/comment gitlab/merge-request/thread-reply',
    sentry: 'sentry/resolve-issue sentry/archive-issue sentry/assign-issue',
    seo: 'indexnow/submit',
  },
  /** Creates, changes or runs something at a hosting, database or Machine provider; most are steps of a core Action that answers itself. */
  hostingAndMachines: {
    'deploy-cloudflare': 'cloudflare-named/configure cloudflare-named/disable workers-link workers-deploy workers-cancel workers-promote workers-rollback pages-deploy'
      + ' pages-rollback pages-domains-add workers-domains-add pages-variables-sync workers-variables-sync records-create pages-link pages-create'
      + ' workers-create pages-upload workers-upload',
    'deploy-railway': 'deploy rollback service-create service-link cancel project-create environment-create domains-add variables-sync',
    'deploy-vercel': 'project-link project-create deploy promote rollback cancel variables-sync domains-add deploy-upload-v1',
    'deployment-neon': 'projects-provision',
    'deployment-railway': 'postgresql-provision mysql-provision',
    'deployment-supabase': 'projects-provision branches-create',
    'machine-agent37': 'acquire bootstrap power prepare-build exec put-file',
    'machine-boat': 'prepare-build acquire bootstrap renew power',
    'machine-cua': 'byoc-acquire byoc-bootstrap byoc-power byoc-exec byoc-put-file sandbox-stream space-stream sandbox-prepare-build sandbox-prepare-destroy'
      + ' space-prepare-build space-prepare-destroy sandbox-acquire sandbox-bootstrap sandbox-power sandbox-destroy sandbox-exec sandbox-put-file'
      + ' space-acquire space-bootstrap space-power space-destroy space-exec space-put-file',
    'machine-daytona': 'acquire bootstrap power renew prepare-build exec put-file',
    'machine-digitalocean': 'prepare-build snapshot acquire bootstrap power',
    'machine-docker-sandboxes': 'prepare-build prepare-destroy cloud-prepare-build cloud-acquire cloud-bootstrap cloud-power cloud-exec cloud-put-file acquire bootstrap power'
      + ' destroy exec stream put-file',
    'machine-e2b': 'acquire bootstrap power renew prepare-build exec put-file',
    'machine-fly': 'prepare-build acquire bootstrap power exec put-file',
    'machine-freestyle': 'acquire bootstrap power prepare-build exec put-file',
    'machine-hetzner': 'prepare-build snapshot acquire bootstrap power',
    'machine-maritime': 'sandbox-acquire sandbox-bootstrap sandbox-power sandbox-exec sandbox-put-file prepare-build acquire bootstrap power exec put-file',
    'machine-modal': 'acquire bootstrap prepare-build exec put-file',
    'machine-railway': 'acquire bootstrap power prepare-build exec put-file',
    'machine-superserve': 'acquire bootstrap power prepare-build exec put-file',
    'machine-upstash-box': 'acquire bootstrap power prepare-build exec put-file',
    'machine-vercel': 'acquire prepare-build bootstrap native-credential-apply power exec put-file',
  },
  /** Works on the shared Session's files, services and drafts, only reads, or saves through a core Action that answers itself. */
  sharedWorkAndReads: {
    'analytics-views': 'create update hosted-consent board-place',
    channels: 'connection/list-v1 binding/list-v1 ingress/attention-v1 delivery/attention-v1 delivery/read-v1 connection/pairing-read-v1'
      + ' connection/prepare-v1 connection/retest-v1 binding/read-v1 binding/batch-read-v1 binding/resolve-v1 binding/automation-targets-list-v1',
    'database-workbench': 'rows/export-download statement/run statement/explain edits/apply activity/cancel stats/enable insights/findings/dismiss',
    design: 'work/create store/adopt work/copy-to-repo work/copy-to-account work/update template/apply work/duplicate pages/update frame/put layout/update'
      + ' viewports/update modes/update layers/edit tokens/set turn/restore assets/add assets/import-repo-folder assets/import fonts/add'
      + ' assets/remove-background import/figma comments/reply comments/ask-agent proposals/decide proposals/create system/attach panel/save-variant'
      + ' mix/apply mix/handoff screenshot system/blocks/put system/blocks/delete work/insert-block work/insert-image work/refresh-block panel/start'
      + ' guide',
    devcontainer: 'prepare-build prepare-destroy acquire bootstrap resize power destroy rebuild exec stream put-file',
    'machine-lima': 'prepare-build prepare-destroy acquire bootstrap resize power destroy exec stream put-file',
    'machine-lume': 'prepare-build prepare-destroy acquire bootstrap power destroy',
    'machine-services': 'saved-check/run saved-checks/observe folder-watch/setup',
    posthog: 'posthog/list-scope-units posthog/configuration posthog/list-instances posthog/issue-events posthog/issue-activity posthog/code-variables'
      + ' posthog/native-overview posthog/get automation/setup-issue-transition-v1',
    'scm-azure-devops': 'triage-prepare-review-workspace',
    'scm-bitbucket': 'triage-prepare-review-workspace',
    'scm-github': 'github/actions/local-inspect github/actions/local-run triage/link-github-session github/pull-request/preview-status'
      + ' github/actions/artifact-download github/actions/job-log-download'
      + ' github/releases/list github/releases/latest-read github/releases/release-read github/releases/assets-list github/releases/notes-generate'
      + ' github/releases/notes-context-read github/releases/asset-download triage/prepare-github-review-workspace github/prepare-repository'
      + ' wait/pull-request-checks-v1 automation/setup-pull-request-checks-v1 automation/setup-repository-event-v1'
      + ' automation/setup-deployment-review-event-v1 automation/reset-repository-event-baseline-v1 github/inspect-connection github/choose-thread'
      + ' github/inspect-principal',
    'scm-gitlab': 'triage/prepare-gitlab-review-workspace',
    sentry: 'sentry/list-instances sentry/list-projects sentry/read-issue sentry/list-issue-events sentry/read-event sentry/list-tag-values'
      + ' sentry/get-issue automation/setup-issue-transition-v1',
    'seo-dataforseo': 'keywords/metrics keywords/ideas serp/top backlinks/summary keywords/gap backlinks/broken ai/visibility',
    seo: 'search/sync cwv/sync cwv/crux-sync cwv/lab-run deploy-impact/learn crawls/run gsc/sync',
    social: 'write-weekly-learnings media/prepare',
    telemetry: 'capture/clear events/delete-actor funnel/set capture/regressions/publish capture/exceptions/issues/refresh'
      + ' automation/setup-issue-transition-v1',
    triage: 'sessions/run-configured-v1 work-items/transition-v1 internal/tasks/configure-v1 internal/tasks/list-instances-v1 internal/tasks/scan-v1'
      + ' internal/tasks/get-v1 internal/tasks/create-v1 internal/tasks/edit-v1 internal/tasks/transition-v1 internal/tasks/link-session-v1'
      + ' tasks/create-v1 tasks/edit-v1 tasks/transition-v1 tasks/delete-v1 tasks/link-v1 sessions/link-entry-v1 sessions/unlink-entry-v1'
      + ' entries/prepare-pull-request-review-v1 sessions/start-entry-v1 sessions/start-pull-request-review-v1',
  },
};
