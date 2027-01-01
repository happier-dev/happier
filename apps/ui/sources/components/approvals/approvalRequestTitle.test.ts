import { describe, expect, it } from 'vitest';

import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { ConversationObservationV1Schema } from '@happier-dev/channels-protocol/v1';
import { postConversationDiscussionInput } from '../../../../../packages/plugins/channels/src/discussionInput';
import { createPluginInstallationReviewFixture } from '@happier-dev/protocol/testing/pluginInstallationReviewFixture';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildApprovalPreviewSummary } from '@happier-dev/protocol/actions/executor/approvalPreparation';
import { projectApprovalReviewInput } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { presentActionApproval, readActionApprovalSubject, readApprovalPreviewSummary } from './actionApprovalPresentation';
import { readActionApprovalReview } from './actionApprovalReview';
import { resolveApprovalRequestTitle } from './approvalRequestTitle';

describe('resolveApprovalRequestTitle', () => {
    it('names a Run start as the App does, with the Agent it starts', () => {
        const spec = getActionSpec('execution.run.start');
        const actionArgs = { intent: 'agent', instructions: 'Check the checkout page', permissionMode: 'default', retentionPolicy: 'resumable',
            runClass: 'long_lived', ioMode: 'request_response',
            backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
        const { title } = resolveApprovalRequestTitle({ actionId: spec.id, actionArgs, storedTitle: buildApprovalPreviewSummary(spec, actionArgs) });
        expect(title.startsWith(t('actionPresentation.titles.execution_run_start'))).toBe(true);
    });

    it('localizes a generated private-entry title retained from a Session request', async () => {
        await preloadTranslations('de');
        const language = getPreferredLanguage();
        setPreferredLanguageFromSettings('de');
        try {
            const spec = getActionSpec(SECRET_REQUEST_ACTION_ID_V1);
            const actionArgs = { purpose: 'Build service access', delivery: { kind: 'session_commands', variable: 'BUILD_TOKEN' } };
            const storedTitle = buildApprovalPreviewSummary(spec, actionArgs);
            const result = resolveApprovalRequestTitle({ actionId: spec.id, actionArgs, storedTitle });
            expect(result).toMatchObject({ title: 'Secret anfordern', actionTitle: null });
        } finally {
            setPreferredLanguageFromSettings(language);
        }
    });
    it('localizes a generated push title that uses the captured repository name', async () => {
        await preloadTranslations('de');
        const language = getPreferredLanguage();
        setPreferredLanguageFromSettings('de');
        try {
            const spec = getActionSpec('scm.remote.push');
            const actionArgs = { cwd: '/checkout', remote: 'origin', branch: 'main' };
            const scmRepository = { name: 'project', branch: 'main' };
            const storedTitle = buildApprovalPreviewSummary(spec, actionArgs, { scmRepository });
            const preview = { summary: storedTitle, scmRepository };
            const input = {
                actionId: spec.id, actionArgs, storedTitle, preview,
                previewSummary: readApprovalPreviewSummary(preview, { actionId: spec.id, actionArgs }),
            };
            expect(resolveApprovalRequestTitle(input)).toMatchObject({ title: 'Commits pushen', actionTitle: null });
            expect(resolveApprovalRequestTitle({ ...input, storedTitle: 'Push after checking CI' }).title)
                .toBe('Push after checking CI');
        } finally {
            setPreferredLanguageFromSettings(language);
        }
    });

    it('identifies incoming Channel messages by public provenance without revealing routing or message content', () => {
        const actionArgs = { discussionId: 'private-discussion-id', localId: 'private-binding-delivery-id',
            content: { v: 1, parts: [{ t: 'text', text: 'Private incoming body' }],
                externalSource: { kind: 'channel', providerPluginId: 'example.mail',
                    conversationDisplayName: 'Billing thread', senderDisplayName: 'Jordan' } } };
        const input = { actionId: 'discussion.post', actionArgs, storedTitle: 'Post a discussion message',
            incomingDiscussionNames: { providerPluginId: 'example.mail', providerName: 'Email', ownerName: 'Channel owner' } };
        const result = resolveApprovalRequestTitle(input);
        for (const name of ['Incoming message', 'Email', 'Channel owner', 'Billing thread']) expect(result.title).toContain(name);
        for (const value of ['private-discussion-id', 'private-binding-delivery-id', 'example.mail', 'Private incoming body']) expect(result.title).not.toContain(value);
        expect(result.actionTitle).toBeNull();
        expect(resolveApprovalRequestTitle({ ...input, storedTitle: 'Review billing before posting' }).title).toBe('Review billing before posting');
        const unnamed = resolveApprovalRequestTitle({ ...input, incomingDiscussionNames: undefined });
        expect(unnamed.title).toContain('Incoming message');
        expect(unnamed.title).toContain('Billing thread');
        expect(unnamed.title).not.toContain('example.mail');
        const unreadableProvenance = resolveApprovalRequestTitle({ ...input, actionArgs: { ...actionArgs,
            content: { ...actionArgs.content, externalSource: { ...actionArgs.content.externalSource, conversationDisplayName: undefined } } } });
        expect(unreadableProvenance.title).toBe('Post a discussion message');
        const unrelatedNames = resolveApprovalRequestTitle({ ...input,
            incomingDiscussionNames: { providerPluginId: 'example.other', providerName: 'Another integration', ownerName: 'Another owner' } });
        expect(unrelatedNames.title).toContain('Billing thread');
        expect(unrelatedNames.title).not.toContain('Another');
        const ordinary = resolveApprovalRequestTitle({ ...input, actionArgs: { discussionId: 'private-discussion-id',
            content: { v: 1, parts: [{ t: 'text', text: 'Ordinary authored message' }] } } });
        expect(ordinary.title).toBe('Post a discussion message');
    });
    it('distinguishes two Channel senders when reviewing their saved requests in the same Discussion', async () => {
        const titles = [];
        for (const [index, label] of ['First sender', 'Second sender'].entries()) {
            const observation = ConversationObservationV1Schema.parse({
                v: 1, occurrenceId: 'message-' + index, occurredAt: 1, transport: { kind: 'poll' },
                endpoint: { kind: 'direct', audience: 'direct', id: 'private-route' },
                actor: { principalId: 'private-sender-' + index, label, kind: 'human', isIntegrationSelf: false },
                message: { id: 'message-' + index, revision: '1', text: 'Private incoming body',
                    addressingEvidence: 'none', contentProvenance: 'original', providerTimestamp: 1 },
            });
            const submitted: { actionId: string; actionArgs: unknown }[] = [];
            // The Channel submits through the host boundary. Review the submitted operands.
            const context = {
                signal: new AbortController().signal,
                services: { actions: { execute: async (actionId: string, actionArgs: unknown) => {
                    submitted.push({ actionId, actionArgs });
                    return {};
                } } },
            } as PluginInvocationContext;
            await postConversationDiscussionInput({
                discussionId: 'private-discussion', localId: 'delivery-' + index, providerPluginId: 'example.mail',
                observation, conversationDisplayName: 'Billing thread', attachments: [],
            }, context);
            expect(submitted).toHaveLength(1);
            const title = resolveApprovalRequestTitle({ ...submitted[0]!, storedTitle: 'Post a discussion message' }).title;
            expect(title).toContain(label);
            expect(title).toContain('Billing thread');
            expect(title).not.toMatch(/private-route|private-sender|Private incoming body/);
            titles.push(title);
        }
        expect(new Set(titles).size).toBe(2);
    });

    it('says whether a Provider request turns it on or off', () => {
        const spec = getActionSpec('providers.connections.enabled.set');
        const titleFor = (enabled: boolean) => resolveApprovalRequestTitle({ actionId: spec.id, subject: 'OpenRouter', storedTitle: spec.title,
            actionArgs: { action: 'setEnabled', connectionId: 'pc_a', scope: 'machine', machineId: 'machine-a', enabled } }).title;
        expect(titleFor(true)).toBe(`${t('settingsProvidersCollection.turnOnTitle')} · OpenRouter`);
        expect(titleFor(false)).toBe(`${t('settingsProvidersCollection.turnOffTitle')} · OpenRouter`);
        expect(titleFor(true)).not.toBe(titleFor(false));
    });
    it('recognizes a stored generated installation title with punctuation instead of repeating its Action', () => {
        const spec = getActionSpec('machines.managed.bootstrap.respond');
        const result = resolveApprovalRequestTitle({ actionId: spec.id, storedTitle: `${spec.title}.` });
        expect(result.title).toBe(spec.title);
        expect(result.actionTitle).toBeNull();
    });
    it.each([
        ['a Store install', { machineId: 'm', source: { kind: 'marketplace', sourceId: 'store', pluginId: 'acme.tools', version: '1.2.0' } }, 'acme.tools'],
        ['an installed plugin', { machineId: 'm', source: { kind: 'installed', pluginId: 'acme.tools' } }, 'acme.tools'],
        ['a local folder', { machineId: 'm', kind: 'path', path: '/workspace/reviewed-plugin/' }, 'reviewed-plugin'],
        ['a Windows folder', { machineId: 'm', kind: 'path', path: 'C:\\plugins\\reviewed-plugin' }, 'reviewed-plugin'],
        ['an npm package', { machineId: 'm', kind: 'npm', path: '@acme/tools' }, '@acme/tools'],
    ])('names a generated plugin install after what it installs: %s, before a review is evaluated', (_label, actionArgs, name) => {
        const spec = getActionSpec('plugins.install');
        const result = resolveApprovalRequestTitle({ actionId: spec.id, actionArgs, storedTitle: `${spec.title}.` });
        expect(result.title.endsWith(`\u00b7 ${name}`)).toBe(true);
        expect(result.actionTitle).toBeNull();
    });
    it.each([
        ['plugins.uninstall', { machineId: 'm', pluginId: 'acme.tools' }, 'acme.tools'],
        ['plugins.disable', { machineId: 'm', pluginId: 'acme.tools' }, 'acme.tools'],
        ['plugins.pack', { machineId: 'm', projectRoot: '/workspace/reviewed-plugin/' }, 'reviewed-plugin'],
    ] as const)('names the plugin a generated %s request acts on', (actionId, actionArgs, name) => {
        const spec = getActionSpec(actionId);
        for (const storedTitle of [actionId, buildApprovalPreviewSummary(spec, actionArgs)]) {
            const result = resolveApprovalRequestTitle({ actionId, actionArgs, storedTitle });
            expect(result.title.endsWith(`\u00b7 ${name}`)).toBe(true);
            expect(result.actionTitle).toBeNull();
        }
    });
    it('keeps a plugin install request\'s own authored sentence', () => {
        const result = resolveApprovalRequestTitle({ actionId: 'plugins.install', storedTitle: 'Install reviewed plugin',
            actionArgs: { machineId: 'm', kind: 'path', path: '/workspace/reviewed-plugin' } });
        expect(result.title).toBe('Install reviewed plugin');
    });
    it('names a Create approval after its reviewed machine instead of the routing Home', () => {
        const actionArgs = { selection: { kind: 'one-off', homeId: 'home', launch: {
            provider: { pluginId: 'custom.machine', localId: 'vm' }, schemaVersion: 1, name: 'Build box', choices: {},
        }, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
            enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' } };
        const spec = getActionSpec('machines.managed.acquire');
        for (const [status, args] of [['open', actionArgs], ['executed', projectApprovalReviewInput(spec, actionArgs)]] as const) {
            const title = resolveApprovalRequestTitle({ storedTitle: null, actionId: spec.id, actionArgs: args, status, subject: 'This Home' }).title;
            expect(title).toContain('Build box');
            expect(title).not.toContain('This Home');
        }
    });
    const args = { controllerMachineId: 'machine-1', relationshipId: 'relationship_1' };

    it('titles a request by its Action when the stored first line only restates the request\'s own summary', () => {
        // A request stored before its Action copy was reworded still carries the old generated sentence.
        const stored = 'Synchronize this linked workspace relationship now.';
        const resolved = resolveApprovalRequestTitle({
            storedTitle: stored, previewSummary: stored, actionId: 'workspace.sync.relationship.flush', actionArgs: args,
        });
        expect(resolved.title).toBe('Sync workspace now');
        expect(resolved.actionTitle).toBeNull();
    });

    it('shows a captured Provider address review only in the preview', () => {
        const actionId = 'providers.connections.endpoint.set';
        const storedTitle = 'Change the address of Harbour from https://old.example to https://new.example?\n\nAccount request policy';
        const actionArgs = { action: 'setEndpointOverride', connectionId: 'pc_work', expectedRevision: 1, scope: 'account',
            endpointTemplateId: 'chat', baseUrl: 'https://new.example' };
        const layer = (baseUrl: string) => ({ baseUrl, publicHeaders: {}, publicHeaderSources: {} });
        const preview = { summary: storedTitle, providerEndpointPolicyReview: {
            connectionName: 'Harbour', before: layer('https://old.example'), after: layer('https://new.example'),
        } };
        const previewSummary = readApprovalPreviewSummary(preview, { actionId, actionArgs });
        const resolved = resolveApprovalRequestTitle({ actionId, actionArgs, storedTitle, preview, previewSummary });
        const rendered = [resolved.title, resolved.detail, previewSummary].join('\n');
        expect(rendered.match(/https:\/\/new\.example/g)).toHaveLength(1);
        expect(rendered.match(/Account request policy/g)).toHaveLength(1);
    });

    it('keeps an authored title that differs from the request summary', () => {
        const resolved = resolveApprovalRequestTitle({
            storedTitle: 'Release night sync', previewSummary: 'Synchronize these linked folders now.',
            actionId: 'workspace.sync.relationship.flush', actionArgs: args,
        });
        expect(resolved.title).toBe('Release night sync');
    });

    it('titles an Agent-requested Service Stop or Restart by the Service, from the summary the request stores', () => {
        const target = { kind: 'managed_service', managedServiceId: 'managed-a', machineId: 'worker',
            declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'httpPort' } } };
        for (const [actionId, action, summary, title] of [
            ['localServices.actions.stopManaged', 'stop_managed', 'Stop httpPort.', 'Stop httpPort?'],
            ['localServices.actions.restartManaged', 'restart_managed', 'Restart httpPort.', 'Restart httpPort?'],
        ] as const) {
            expect(resolveApprovalRequestTitle({ storedTitle: summary, actionId, actionArgs: { requestId: 'r', target, action } }).title).toBe(title);
        }
    });
    it('names a plugin Update by what it does, in its title and its decision, and a first install as an install', () => {
        const review = createPluginInstallationReviewFixture({ pluginId: 'acme.storage', displayName: 'Acme Storage', version: '1.1.0' });
        const request = (pendingReview: Record<string, unknown>) => ApprovalRequestV2Schema.parse({
            v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' }, actionId: 'plugins.install',
            actionArgs: { source: { kind: 'installed', pluginId: 'acme.storage' } }, summary: 'Install plugin',
            executionOriginV1: { v: 1, authority: 'present_user', caller: { kind: 'host' }, requestId: 'plugin-change',
                surface: 'ui', serverId: 'home', actionId: 'plugins.install' },
            preview: { actionId: 'plugins.install', pluginInstall: { permissionsDisclosure: 'daemonEvaluated', pendingReview: {
                kind: 'reviewRequired', reviewKind: 'installation', pendingChangeId: 'pending', review, ...pendingReview } } },
        });
        const update = request({ reason: 'authorityExpansion', currentVersion: '1.0.0', authorityExpansion: ['requiredHostAccess'] });
        const install = request({ reason: 'firstInstall', currentVersion: null, authorityExpansion: [] });
        const titleOf = (approval: typeof update) => resolveApprovalRequestTitle({ storedTitle: approval.summary,
            actionId: approval.actionId, actionArgs: approval.actionArgs, preview: approval.preview }).title;
        expect(titleOf(update)).toBe('Update plugin · Acme Storage');
        expect(readActionApprovalReview(update).approveVerb).toBe('Update');
        expect(titleOf(install)).toBe('Install plugin · Acme Storage');
        expect(readActionApprovalReview(install).approveVerb).toBe('Install');
        // The review opened where Update was pressed says the same as the retained request.
        const confirm = ({ actionId, actionArgs, preview }: typeof update) => presentActionApproval({ actionId, actionArgs, preview, kind: 'confirmation' });
        expect(confirm(update)).toMatchObject({ title: 'Update plugin', summary: null, confirmLabel: 'Update' });
        expect(confirm(install)).toMatchObject({ title: 'Install plugin', summary: null, confirmLabel: 'Install' });
    });

    it('does not name the subject by the value the request sets', () => {
        // A renamed Session already carries its new title: naming it by that title would say the value twice.
        const actionArgs = { sessionId: 'session-1', title: 'Review the storefront guide' };
        const renamed = resolveApprovalRequestTitle({ storedTitle: null, actionId: 'session.title.set', actionArgs,
            subject: 'Review the storefront guide' });
        expect(renamed.title).not.toContain('Review the storefront guide');
        const named = resolveApprovalRequestTitle({ storedTitle: null, actionId: 'session.title.set', actionArgs,
            subject: 'Billing cleanup' });
        expect(named.title).toContain('Billing cleanup');
    });

    it('R17-BACKUP-APPROVAL-FACTS: titles backup configure test/save/init approvals and resolves their approve verb & Saved Secret subject', () => {
        const savedSecretRef = formatSharedSavedSecretRefV1('backup-repo-pass');
        const makeRequest = (intent: 'test' | 'initializeAndSave' | 'save') => ApprovalRequestV2Schema.parse({
            v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' },
            actionId: 'deployments.backups.configure',
            actionArgs: {
                serverId: 'home', environmentId: 'env-1', expectedRevision: 1, intent,
                configuration: { engine: 'restic', destination: { kind: 'localPath', path: '/srv/backups' },
                    sources: { databases: true, volumes: [] } },
                backupBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword',
                    source: { kind: 'secret', ref: savedSecretRef, resourceRevision: 1 } }],
            },
            summary: 'Configure deployment backups',
            executionOriginV1: { v: 1, authority: 'present_user', caller: { kind: 'host' }, requestId: `backup-${intent}`,
                surface: 'ui', serverId: 'home', actionId: 'deployments.backups.configure' },
        });
        const testReq = makeRequest('test');
        expect(resolveApprovalRequestTitle({ storedTitle: testReq.summary, actionId: testReq.actionId, actionArgs: testReq.actionArgs }).title)
            .toBe(t('projects.deployments.review.decisionBackupTest'));
        expect(readActionApprovalReview(testReq).approveVerb)
            .toBe(t('projects.deployments.review.approveBackupTest'));
        expect(readActionApprovalSubject({ actionId: testReq.actionId, actionArgs: testReq.actionArgs }))
            .toEqual({ kind: 'savedSecret', id: savedSecretRef });

        const initReq = makeRequest('initializeAndSave');
        expect(resolveApprovalRequestTitle({ storedTitle: initReq.summary, actionId: initReq.actionId, actionArgs: initReq.actionArgs }).title)
            .toBe(t('projects.deployments.review.decisionBackupInitialize'));
        expect(readActionApprovalReview(initReq).approveVerb)
            .toBe(t('projects.deployments.review.approveBackupInitialize'));

        const saveReq = makeRequest('save');
        expect(resolveApprovalRequestTitle({ storedTitle: saveReq.summary, actionId: saveReq.actionId, actionArgs: saveReq.actionArgs }).title)
            .toBe(t('projects.deployments.review.decisionBackupSave'));
        expect(readActionApprovalReview(saveReq).approveVerb)
            .toBe(t('projects.deployments.review.approveBackupSave'));
    });
});
