import { listJiraCreationPlaces } from './source/creationPlaces.js';
/** Finite Account HTTP operations; shared by declarations and portable activation. */
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginSubjectKindListInputV1Schema, PluginSubjectKindListResultV1Schema, type PluginSubjectProjectionV1 } from '@happier-dev/plugin-sdk/automations';
import { TriageSourceConnectedAccountInputsV1, TriageSourcesContributionProtocolV1, TriageTaskVersionedEditConnectedAccountInputV1Schema, TriageTaskWriteResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { listTriageIssueSubjectPageV1 } from '@happier-dev/triage-sources/runtime';
import { JIRA_ACCOUNT_PURPOSE, JIRA_ACTIONS, JIRA_PLUGIN_ID, JIRA_SOURCE_ID } from './contracts.js';
import { getJiraEntry, listJiraInstances, listJiraScopeUnits, scanJiraSource } from './source/operations.js';
import { JIRA_TASK_FIELDS } from './source/metadata.js';
import { readJiraDetail } from './source/detail.js';
import { JiraDetailInputSchema, JiraDetailResultSchema } from './source/detailContract.js';
import { JiraCommentInputSchema, createJiraIssue, editJiraIssue, transitionJiraIssue, commentJiraIssue } from './source/writes.js';
import { listJiraIssueTypes } from './source/configuration.js';
import { JiraIssueTypesInputSchema, JiraIssueTypesResultSchema } from './source/configurationContract.js';
const ACCOUNT_EXECUTION = { target: 'account', account: { artifactId: 'jira-account-runtime', exportName: 'activate' } } as const;
const sources = TriageSourcesContributionProtocolV1;
const access = [JIRA_ACCOUNT_PURPOSE, 'jira-api'];
const bindings = [{ path: 'instance.binding.account', purpose: JIRA_ACCOUNT_PURPOSE }];
const issueSubject = { kind: 'plugin', subjectKindId: 'issue', identityField: 'localRef' } satisfies PluginSubjectProjectionV1;
const jiraCreateFieldTitles = {
    title: 'Title',
    body: 'Description',
    assigneeIds: 'Assignees',
    labelIds: 'Labels',
    priority: 'Priority',
    dueDate: 'Due date',
    parent: 'Parent',
} satisfies Record<(typeof JIRA_TASK_FIELDS)[number], string>;
export const JIRA_ACCOUNT_ACTIONS = {
    [JIRA_ACTIONS.listIssueSubjects]: {
        execution: ACCOUNT_EXECUTION, title: { key: 'plugins.jira.actions.issues.list-subjects', fallback: 'List Jira issue subjects' }, surfaces: ['plugin', 'ui', 'agent'],
        readOnly: true, returnsContent: 'none', dangerLevel: 'safe', hostAccess: access,
        inputSchema: PluginSubjectKindListInputV1Schema.jsonSchema, resultSchema: PluginSubjectKindListResultV1Schema.jsonSchema,
        run: (raw: unknown, context: PluginAccountActionContext) => listTriageIssueSubjectPageV1(raw, context, {
            source: { pluginId: JIRA_PLUGIN_ID, localId: JIRA_SOURCE_ID }, scan: scanJiraSource,
        }),
    },
    [JIRA_ACTIONS.listCreationPlaces]: {
        execution: ACCOUNT_EXECUTION, readsAccountContent: true, title: { key: 'plugins.jira.text.listJiraTaskCreationPlaces', fallback: 'List Jira task creation places' }, placementBindings: [],
        surfaces: sources.operations.listCreationPlaces.declaration.surfaces, dangerLevel: 'safe',
        inputSchema: TriageSourceConnectedAccountInputsV1.listCreationPlaces.jsonSchema,
        resultSchema: sources.operations.listCreationPlaces.declaration.resultSchema.jsonSchema,
        hostAccess: access, connectedAccountPurposeBindings: bindings, run: listJiraCreationPlaces,
    },
    [JIRA_ACTIONS.issueTypes]: {
        execution: ACCOUNT_EXECUTION,
        title: { key: 'plugins.jira.text.readJiraIssueTypes', fallback: 'Read Jira issue types' }, surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'],
        placementBindings: [], dangerLevel: 'safe', hostAccess: access,
        connectedAccountPurposeBindings: [{ path: 'binding.account', purpose: JIRA_ACCOUNT_PURPOSE }],
        inputSchema: JiraIssueTypesInputSchema.jsonSchema, resultSchema: JiraIssueTypesResultSchema.jsonSchema,
        run: listJiraIssueTypes,
    },
    [JIRA_ACTIONS.create]: {
        execution: ACCOUNT_EXECUTION,
        title: { key: 'plugins.jira.actions.issues.create', fallback: 'Create a Jira issue' }, surfaces: sources.operations.create.declaration.surfaces,
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.jira.text.createJiraIssue', fallback: 'Create Jira issue' },
          body: { key: 'plugins.jira.text.createThisIssueOnTheSelectedJiraQuestion', fallback: 'Create this issue on the selected Jira Cloud site?' },
          inputFields: [
            { path: 'instance.locator.displayLabel', title: { key: 'bundledPlugins.shared.source', fallback: 'Source' } },
            { path: 'kindId', title: { key: 'bundledPlugins.shared.type', fallback: 'Type' } },
            ...JIRA_TASK_FIELDS.map(field => ({ path: `fields.${field}`, title: { key: `plugins.jira.create.field.${field}`, fallback: jiraCreateFieldTitles[field] } })),
            { path: 'placeId', title: { key: 'bundledPlugins.shared.place', fallback: 'Place' } },
          ],
        },
        dangerLevel: 'writesRemote', changesAccount: true, hostAccess: access, connectedAccountPurposeBindings: bindings,
        inputSchema: TriageSourceConnectedAccountInputsV1.create.jsonSchema,
        resultSchema: TriageTaskWriteResultV1Schema.jsonSchema, run: createJiraIssue,
    },
    [JIRA_ACTIONS.edit]: {
        approvalScope: issueSubject,
        execution: ACCOUNT_EXECUTION,
        title: { key: 'plugins.jira.actions.issues.edit', fallback: 'Edit a Jira issue' }, surfaces: sources.operations.edit.declaration.surfaces,
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.jira.text.editJiraIssue', fallback: 'Edit Jira issue' },
          body: { key: 'plugins.jira.text.applyTheseChangesToTheSelectedJiraQuestion', fallback: 'Apply these changes to the selected Jira issue?' },
          inputFields: [
            { path: 'lastKnownLocator.displayPath', title: { key: 'bundledPlugins.shared.issue', fallback: 'Issue' } },
            { path: 'instance.locator.displayLabel', title: { key: 'bundledPlugins.shared.source', fallback: 'Source' } },
            { path: 'localRef.entryId', title: { key: 'bundledPlugins.shared.item', fallback: 'Item' } },
            { path: 'fields.title', title: { key: 'bundledPlugins.shared.title', fallback: 'Title' } },
            { path: 'fields.body', title: { key: 'bundledPlugins.shared.description', fallback: 'Description' } },
            { path: 'fields.assigneeIds', title: { key: 'bundledPlugins.shared.assignees', fallback: 'Assignees' } },
            { path: 'fields.labelIds', title: { key: 'bundledPlugins.shared.labels', fallback: 'Labels' } },
            { path: 'fields.priority', title: { key: 'bundledPlugins.shared.priority', fallback: 'Priority' } },
            { path: 'fields.dueDate', title: { key: 'bundledPlugins.shared.dueDate', fallback: 'Due date' } },
            { path: 'fields.parent', title: { key: 'bundledPlugins.shared.parent', fallback: 'Parent' } },
          ],
        },
        dangerLevel: 'writesRemote', hostAccess: access, connectedAccountPurposeBindings: bindings,
        inputSchema: TriageTaskVersionedEditConnectedAccountInputV1Schema.jsonSchema,
        resultSchema: TriageTaskWriteResultV1Schema.jsonSchema, run: editJiraIssue,
    },
    [JIRA_ACTIONS.transition]: {
        approvalScope: issueSubject,
        execution: ACCOUNT_EXECUTION,
        title: { key: 'plugins.jira.actions.issues.transition', fallback: 'Transition a Jira issue' }, surfaces: sources.operations.transition.declaration.surfaces,
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.jira.text.transitionJiraIssue', fallback: 'Transition Jira issue' },
          body: { key: 'plugins.jira.text.applyThisNativeWorkflowTransitionToTheQuestion', fallback: 'Apply this native workflow transition to the selected Jira issue?' },
          inputFields: [
            { path: 'lastKnownLocator.displayPath', title: { key: 'bundledPlugins.shared.issue', fallback: 'Issue' } },
            { path: 'instance.locator.displayLabel', title: { key: 'bundledPlugins.shared.source', fallback: 'Source' } },
            { path: 'localRef.entryId', title: { key: 'bundledPlugins.shared.item', fallback: 'Item' } },
            { path: 'transitionId', title: { key: 'bundledPlugins.shared.newStatus', fallback: 'New status' } },
            { path: 'fieldValues', title: { key: 'bundledPlugins.shared.transitionFields', fallback: 'Transition fields' } },
          ],
        },
        dangerLevel: 'writesRemote', hostAccess: access, connectedAccountPurposeBindings: bindings,
        inputSchema: TriageSourceConnectedAccountInputsV1.transition.jsonSchema,
        resultSchema: TriageTaskWriteResultV1Schema.jsonSchema, run: transitionJiraIssue,
    },
    [JIRA_ACTIONS.comment]: {
        approvalScope: { ...issueSubject, identityField: 'entry.localRef' },
        execution: ACCOUNT_EXECUTION,
        title: { key: 'plugins.jira.actions.issues.comment', fallback: 'Comment on a Jira issue' }, surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'],
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.jira.text.commentOnJiraIssue', fallback: 'Comment on Jira issue' },
          body: { key: 'plugins.jira.text.publishThisCommentOnTheSelectedJiraQuestion', fallback: 'Publish this comment on the selected Jira issue?' },
          inputFields: [
            { path: 'entry.lastKnownLocator.displayPath', title: { key: 'bundledPlugins.shared.issue', fallback: 'Issue' } },
            { path: 'entry.instance.locator.displayLabel', title: { key: 'bundledPlugins.shared.source', fallback: 'Source' } },
            { path: 'entry.localRef.entryId', title: { key: 'bundledPlugins.shared.item', fallback: 'Item' } },
            { path: 'body', title: { key: 'bundledPlugins.shared.comment', fallback: 'Comment' } },
          ],
        },
        dangerLevel: 'writesRemote', changesAccount: true, hostAccess: access,
        connectedAccountPurposeBindings: [{ path: 'entry.instance.binding.account', purpose: JIRA_ACCOUNT_PURPOSE }],
        inputSchema: JiraCommentInputSchema.jsonSchema,
        resultSchema: TriageTaskWriteResultV1Schema.jsonSchema, run: commentJiraIssue,
    },
    [JIRA_ACTIONS.listInstances]: {
        execution: ACCOUNT_EXECUTION, readsAccountContent: true,
        title: { key: 'plugins.jira.text.discoverJiraSites', fallback: 'Discover Jira sites' }, surfaces: sources.operations.listInstances.declaration.surfaces,
        placementBindings: [], dangerLevel: 'safe', hostAccess: access,
        inputSchema: TriageSourceConnectedAccountInputsV1.listInstances.jsonSchema,
        resultSchema: sources.operations.listInstances.declaration.resultSchema.jsonSchema, run: listJiraInstances,
    },
    [JIRA_ACTIONS.scan]: {
        execution: ACCOUNT_EXECUTION,
        title: 'Scan Jira issues', surfaces: sources.operations.scan.declaration.surfaces,
        dangerLevel: 'safe', hostAccess: access, connectedAccountPurposeBindings: bindings,
        inputSchema: TriageSourceConnectedAccountInputsV1.scan.jsonSchema,
        resultSchema: sources.operations.scan.declaration.resultSchema.jsonSchema, run: scanJiraSource,
    },
    [JIRA_ACTIONS.listScopeUnits]: {
        execution: ACCOUNT_EXECUTION, readsAccountContent: true,
        title: { key: 'plugins.jira.text.listJiraProjects', fallback: 'List Jira projects' }, surfaces: sources.operations.listScopeUnits.declaration.surfaces,
        placementBindings: [], dangerLevel: 'safe', hostAccess: access,
        connectedAccountPurposeBindings: [{ path: 'draft.binding.account', purpose: JIRA_ACCOUNT_PURPOSE }],
        inputSchema: TriageSourceConnectedAccountInputsV1.listScopeUnits.jsonSchema,
        resultSchema: sources.operations.listScopeUnits.declaration.resultSchema.jsonSchema, run: listJiraScopeUnits,
    },
    [JIRA_ACTIONS.get]: {
        execution: ACCOUNT_EXECUTION,
        title: { key: 'plugins.jira.text.readAJiraIssue', fallback: 'Read a Jira issue' }, surfaces: sources.operations.get.declaration.surfaces,
        placementBindings: [], dangerLevel: 'safe', hostAccess: access, connectedAccountPurposeBindings: bindings,
        inputSchema: TriageSourceConnectedAccountInputsV1.get.jsonSchema,
        resultSchema: sources.operations.get.declaration.resultSchema.jsonSchema, run: getJiraEntry,
    },
    [JIRA_ACTIONS.detail]: {
        execution: ACCOUNT_EXECUTION,
        title: { key: 'plugins.jira.text.readJiraIssueDetails', fallback: 'Read Jira issue details' }, surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'],
        placementBindings: [], dangerLevel: 'safe', hostAccess: access, connectedAccountPurposeBindings: bindings,
        inputSchema: JiraDetailInputSchema.jsonSchema,
        resultSchema: JiraDetailResultSchema.jsonSchema, run: readJiraDetail,
    }
} as const;
