import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCliSettingsDeclarationActionFixture as createCliSettingsDeclarationAction } from './settingsDeclarationAction.test-support';
import { AccountSettingsV2UpdateRequestSchema, API_TOKEN_FULL_GRANT_V1, createActionExecutor, ExternalActionExecutionAuthorizationV1Schema,
    type AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { readLegacyVoiceTranscriptEpoch } from '@happier-dev/protocol/voice/settings/voiceSettingsPersistence';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { createCliSettingsActionDeps } from './cliActionDeps/settings';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import fastify from 'fastify';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, buildApprovalProfileArtifactHeaderV1,
    type ApprovalProfileArtifactV1, type ApprovalProfileContentV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { readActionAudiencePolicy } from '@happier-dev/protocol/actions/actionAudiencePolicy';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAccountArtifactRoutes, registerActionHttpBodyBoundary } from '@/session/actions/widgetApproval.testkit';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { admitAccountWritePolicy, sealExternalActionTransportCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { sealAccountSettingsV2RawContent } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { prepareApiTokenDeploymentAccountProjection } from '@/daemon/sessionEncryption/requesterAccountActionProjection';

afterEach(() => vi.restoreAllMocks());

describe('headless settings conditional writes', () => {
    it('sets an Account preference found by text through the headless Action executor', async () => {
        let version = 1;
        let content: AccountSettingsStoredContentEnvelope = { t: 'plain', v: { favoriteMachines: ['neighbor'] } };
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (url.endsWith('/v1/account/encryption/currentness')) {
                return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            }
            if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content, version } };
            throw new Error(`Unexpected HTTP read: ${url}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
            if (!url.endsWith('/v2/account/settings')) throw new Error(`Unexpected HTTP write: ${url}`);
            const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
            expect(request.expectedVersion).toBe(version);
            if (!request.content) throw new Error('Expected stored Account settings');
            content = request.content;
            return { status: 200, data: { success: true, version: ++version } };
        });
        const token = `test.${Buffer.from(JSON.stringify({ sub: 'settings-discovery-test' })).toString('base64url')}.test`;
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), settingsDeclarationAction:
            createCliSettingsDeclarationAction({ credentials: { token, encryption: null }, serverId: 'discovery-home', serverHttpBaseUrl: 'https://discovery-home.example.test' }),
        });
        const context = { surface: 'cli', authority: 'present_user', bypassApprovals: true } as const;
        const discovery = await executor.execute('settings.list', { query: 'message timestamps' }, context);
        if (!discovery.ok) throw new Error(JSON.stringify(discovery));
        const listed = SettingsDeclarationActionOutputSchemasV1['settings.list'].parse(discovery.result);
        const row = listed.items.find(item => item.anchor === 'transcript.messageTimestamps');
        const value = row?.allowedValues?.find(choice => choice === 'always');
        if (!row || value === undefined) throw new Error('Expected the catalog to advertise the requested value');
        const { anchor } = row;
        expect(await executor.execute('settings.get', { anchor }, context)).toMatchObject({ ok: true, result: { anchor, value: 'hover_web_hidden_mobile' } });
        expect(await executor.execute('settings.set', { anchor, value }, context)).toMatchObject({ ok: true, result: { anchor, value } });
        expect(await executor.execute('settings.get', { anchor }, context)).toMatchObject({ ok: true, result: { anchor, value } });
        expect(await executor.execute('settings.set', { anchor, value: 'invented-mode' }, context))
            .toMatchObject({ ok: false, errorCode: 'invalid_setting_value' });
        expect(content).toEqual({ t: 'plain', v: { favoriteMachines: ['neighbor'], transcriptMessageTimestampDisplayMode: value } });

        for (const voiceSetting of [
            { anchor: 'voiceConversations.canApproveRequests', value: true },
            { anchor: 'voicePrivacy.shareRecentMessages', value: true },
        ]) {
            const before = version;
            const cli = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
            await expect(executor.execute('settings.set', voiceSetting, { ...cli, authority: 'account_automation' }))
                .resolves.toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
            expect(version).toBe(before);
            await expect(executor.execute('settings.set', voiceSetting, cli))
                .resolves.toMatchObject({ ok: true, result: voiceSetting });
        }

        for (const apiKey of ['unreadable-inline-key', { t: 'encrypted', v: false }]) {
            content = { t: 'plain', v: { voice: { providerId: 'local_conversation', adapters: { local_conversation: {
                agent: { transcript: { persistenceMode: 'persistent', epoch: 4 } },
                stt: { provider: 'openai_compat', openaiCompat: { apiKey } },
            } } } } };
            const setting = { anchor: 'voicePrivacy.shareRecentMessages', value: true } as const;
            await expect(executor.execute('settings.set', setting, {
                surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
            })).resolves.toMatchObject({ ok: true, result: setting });
            expect(readLegacyVoiceTranscriptEpoch(content.t === 'plain' ? content.v : null)).toBe(4);
        }
    });

    it('saves Account settings only for their owner or once the owner approved the change', async () => {
        const serverId = 'shared-home';
        const sessionId = 'shared-session';
        let version = 1;
        let content: AccountSettingsStoredContentEnvelope = { t: 'plain', v: {} };
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content, version } };
            throw new Error(`Unexpected HTTP read: ${url}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
            if (!url.endsWith('/v2/account/settings')) throw new Error(`Unexpected HTTP write: ${url}`);
            const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
            if (!request.content) throw new Error('Expected stored Account settings');
            content = request.content;
            return { status: 200, data: { success: true, version: ++version } };
        });
        const executorFor = (accountId: string) => createActionExecutor({ ...createUnavailableActionTransportDeps(),
            settingsDeclarationAction: createCliSettingsDeclarationAction({ serverId, serverHttpBaseUrl: 'https://shared-home.example.test',
                credentials: { token: `test.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.test`, encryption: null } }) });
        const agentCaller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
        const workflowCaller = { kind: 'workflowRun' as const, runId: 'run',
            authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'safe-yolo' as const } };
        // The recorded answer as the approval replay hands it to the saver.
        const change = (runtimeAccountId: string, requester: string, approver: string, actionId: 'settings.set' | 'settings.reset',
            input: Readonly<{ anchor: string; value?: unknown }>, actionCaller: typeof agentCaller | typeof workflowCaller = agentCaller) =>
            executorFor(runtimeAccountId).execute(actionId, input, {
                surface: 'agent', authority: 'account_automation', serverId, defaultSessionId: sessionId, runtimeAccountId, actionCaller,
                actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'admitted-turn',
                    requester: { serverId, accountId: requester }, persona: { serverId, sessionId }, origin: null }),
                bypassApprovals: true, approvedActionReplay: { artifactId: 'approval',
                    origin: { surface: 'agent', authority: 'account_automation', caller: agentCaller } },
                presentUserApproval: { artifactId: 'approval', actionId, requestId: 'request', inputDigest: 'digest',
                    requestSurface: 'agent', decidingAccountId: approver },
            });
        const permission = { anchor: 'agents.defaultPermission', value: { agentTargetKey: 'agent:happier.agent.claude/claude', value: 'yolo' } };
        const preference = { anchor: 'transcript.messageTimestamps', value: 'always' };

        for (const setting of [permission, preference]) {
            for (const caller of [agentCaller, workflowCaller]) {
                expect(await change('owner', 'guest', 'guest', 'settings.set', setting, caller))
                    .toMatchObject({ ok: false, errorCode: 'permission_denied' });
            }
        }
        expect(await change('owner', 'guest', 'guest', 'settings.reset', { anchor: preference.anchor }))
            .toMatchObject({ ok: false, errorCode: 'permission_denied' });
        expect({ content, version }).toEqual({ content: { t: 'plain', v: {} }, version: 1 });

        // The owner's own turn, a guest's request the owner approved, and the guest's own Account.
        for (const [account, requester, approver] of [['owner', 'owner', 'owner'], ['owner', 'guest', 'owner'], ['guest', 'guest', 'guest']] as const) {
            for (const setting of [permission, preference]) {
                const before = version;
                const saved = await change(account, requester, approver, 'settings.set', setting);
                expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
                expect(version).toBe(before + 1);
            }
            content = { t: 'plain', v: {} };
        }
    });

    it('lets an agent read and set the expression skin tone the picker writes, on the same Account key', async () => {
        let version = 1;
        let content: AccountSettingsStoredContentEnvelope = { t: 'plain', v: { favoriteMachines: ['neighbor'] } };
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (url.endsWith('/v1/account/encryption/currentness')) {
                return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            }
            if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content, version } };
            throw new Error(`Unexpected HTTP read: ${url}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
            if (!url.endsWith('/v2/account/settings')) throw new Error(`Unexpected HTTP write: ${url}`);
            const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
            if (!request.content) throw new Error('Expected stored Account settings');
            content = request.content;
            return { status: 200, data: { success: true, version: ++version } };
        });
        const token = `test.${Buffer.from(JSON.stringify({ sub: 'skin-tone-test' })).toString('base64url')}.test`;
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), settingsDeclarationAction:
            createCliSettingsDeclarationAction({ credentials: { token, encryption: null }, serverId: 'skin-home', serverHttpBaseUrl: 'https://skin-home.example.test' }),
        });
        const agent = { surface: 'agent', authority: 'account_automation', bypassApprovals: true } as const;
        const listed = await executor.execute('settings.list', { query: 'skin tone' }, agent);
        if (!listed.ok) throw new Error(JSON.stringify(listed));
        const anchor = 'transcript.expressionSkinTone';
        expect(SettingsDeclarationActionOutputSchemasV1['settings.list'].parse(listed.result).items).toEqual(expect.arrayContaining([
            expect.objectContaining({ anchor, readable: true, writable: true, allowedValues: expect.arrayContaining(['medium']) }),
        ]));
        expect(await executor.execute('settings.get', { anchor }, agent)).toMatchObject({ ok: true, result: { anchor, value: 'default' } });
        expect(await executor.execute('settings.set', { anchor, value: 'medium' }, agent)).toMatchObject({ ok: true, result: { anchor, value: 'medium' } });
        expect(await executor.execute('settings.set', { anchor, value: 'purple' }, agent)).toMatchObject({ ok: false, errorCode: 'invalid_setting_value' });
        // The picker's own writer (useSettingMutable('expressionSkinTone')) reads this exact key.
        expect(content).toEqual({ t: 'plain', v: { favoriteMachines: ['neighbor'], expressionSkinTone: 'medium' } });
    });

    it('finds Account preferences and exposes the operands accepted by their writers', async () => {
        const action = createCliSettingsDeclarationAction({});
        const context = { surface: 'cli' } as const;
        for (const [query, anchor, option] of [
            ['message timestamps', 'transcript.messageTimestamps', 'always'],
            ['tab bar size', 'appearance.tabBarSize', 'compact'],
            ['cycle history across all sessions', 'session.composer.historyScope', 'global'],
        ] as const) {
            const result = await action({ actionId: 'settings.list', input: { query }, context });
            expect(result).toMatchObject({ items: expect.arrayContaining([
                expect.objectContaining({ anchor, readable: true, writable: true, allowedValues: expect.arrayContaining([option]) }),
            ]) });
        }
    });

    it('keeps device settings discoverable while reporting that headless access needs a client', async () => {
        const action = createCliSettingsDeclarationAction({});
        const anchor = 'transcript.density';
        const context = { surface: 'cli' } as const;
        const result = await action({ actionId: 'settings.list', input: { pageId: 'transcript' }, context });
        const row = SettingsDeclarationActionOutputSchemasV1['settings.list'].parse(result).items.find(item => item.anchor === anchor);
        expect(row).toMatchObject({ storageScope: 'local', readable: false, writable: false, unavailableReason: 'client_unavailable' });
        expect(await action({ actionId: 'settings.get', input: { anchor }, context }))
            .toMatchObject({ ok: false, details: { reason: 'client_unavailable' } });
        const machineView = await action({ actionId: 'settings.list', input: { pageId: 'machines', query: 'whole-disk view' }, context });
        expect(machineView).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({
            anchor: 'machines.storage.view', title: 'Whole-disk view for this machine', unavailableReason: 'client_unavailable',
        })]) });
    });

    it('delivers every full declaration through byte-budgeted discovery without changing unbudgeted discovery', async () => {
        const action = createCliSettingsDeclarationAction({});
        const complete = SettingsDeclarationActionOutputSchemasV1['settings.list'].parse(
            await action({ actionId: 'settings.list', input: {}, context: { surface: 'cli' } }));
        const items = [];
        let cursor: number | undefined;
        do {
            const page = SettingsDeclarationActionOutputSchemasV1['settings.list'].parse(
                await action({ actionId: 'settings.list', input: { maxBytes: 64 * 1024, ...(cursor ? { cursor } : {}) }, context: { surface: 'cli' } }));
            expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(64 * 1024);
            expect(page).toMatchObject({ total: complete.items.length });
            items.push(...page.items);
            cursor = page.nextCursor;
        } while (cursor);
        expect(items).toEqual(complete.items);
        expect(complete).toEqual({ items: complete.items });
    });
    it('omits the mounted Voice edit from discovery without hiding present-user scalar settings', async () => {
        const action = createCliSettingsDeclarationAction({});
        const discovery = await action({ actionId: 'settings.list', input: { pageId: 'voiceConversations' }, context: { surface: 'cli' } });
        expect(discovery).toMatchObject({ items: expect.not.arrayContaining([
            expect.objectContaining({ anchor: 'voiceConversations.edit' }),
        ]) });
        const transcript = await action({ actionId: 'settings.list', input: { pageId: 'transcript' }, context: { surface: 'cli' } });
        expect(transcript).toMatchObject({ items: expect.arrayContaining([
            expect.objectContaining({ anchor: 'transcript.showToolCalls', readable: true, writable: true }),
        ]) });
    });
    it('refuses a captured App draft target before reading or mutating Home settings', async () => {
        const read = vi.spyOn(axios, 'get');
        const write = vi.spyOn(axios, 'post');
        const action = createCliSettingsDeclarationAction({ serverId: 'home-a', serverHttpBaseUrl: 'https://home-a.example.test' });
        for (const actionId of ['settings.get', 'settings.set'] as const) {
            expect(await action({ actionId, input: { anchor: 'appearance.atmosphereSource',
                ...(actionId === 'settings.set' ? { value: 'none' } : {}), target: { kind: 'public_profile_draft', serverId: 'home-a' } },
                context: { surface: 'cli', serverId: 'home-a' } }))
                .toMatchObject({ ok: false, errorCode: 'unavailable', details: { reason: 'client_unavailable' } });
        }
        expect(read).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
        const discovery = await action({ actionId: 'settings.list', input: { pageId: 'appearance' }, context: { surface: 'cli' } });
        expect(discovery).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({
            anchor: 'appearance.atmospherePictureLibrary', readable: false, writable: false, unavailableReason: 'unsupported_host',
        })]) });
    });
    it('routes catalog-dependent atmosphere and private Project settings to an answering client', async () => {
        const action = createCliSettingsDeclarationAction({});
        for (const anchor of ['appearance.homeAtmosphere', 'appearance.atmosphereLooks', 'appearance.projectAtmosphere']) {
            expect(await action({ actionId: 'settings.get', input: { anchor,
                ...(anchor === 'appearance.projectAtmosphere' ? { target: { kind: 'project', serverId: 'home-a', projectKey: 'project-a' } } : {}) },
                context: { surface: 'agent', serverId: 'home-a' } })).toMatchObject({ ok: false, errorCode: 'unavailable',
                    details: { reason: 'client_unavailable', recovery: { kind: 'connect_client' } } });
        }
    });
    it('patches Workflow Lines through the headless Agent setting and preserves retained collection choices', async () => {
        const baseline = {
            sessionListDensity: 'cozy',
            collectionDisplayPreferencesV1: {
                workflow: { presentation: 'table', lines: 1, details: { trigger: false } },
                workflowRun: { lines: 2 },
            },
        };
        let content: AccountSettingsStoredContentEnvelope = { t: 'plain', v: baseline };
        let version = 1;
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (url.endsWith('/v1/account/encryption/currentness')) {
                return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            }
            if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content, version } };
            throw new Error(`Unexpected HTTP read: ${url}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
            if (!url.endsWith('/v2/account/settings')) throw new Error(`Unexpected HTTP write: ${url}`);
            const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
            expect(request.expectedVersion).toBe(version);
            if (!request.content) throw new Error('Expected stored Account settings');
            content = request.content;
            return { status: 200, data: { success: true, version: ++version } };
        });
        const token = `test.${Buffer.from(JSON.stringify({ sub: 'collection-display-test' })).toString('base64url')}.test`;
        const action = createCliSettingsDeclarationAction({ credentials: { token, encryption: null }, serverId: 'collection-home', serverHttpBaseUrl: 'https://collection-home.example.test' });
        const anchor = 'appearance.collectionDisplay';
        const context = { surface: 'agent' } as const;
        const value = { kind: 'workflow', lines: 3, details: { steps: true } };
        const workflow = { presentation: 'table', lines: 3, details: { trigger: false, steps: true } };
        expect(await action({ actionId: 'settings.set', input: { anchor, value }, context }))
            .toMatchObject({ anchor });
        expect(await action({ actionId: 'settings.get', input: { anchor }, context })).toMatchObject({
            anchor, value: { workflow, workflowRun: { lines: 2 }, sessionWork: { rowLayout: { preset: 'calm' } } },
        });
        expect(content).toEqual({ t: 'plain', v: { ...baseline, collectionDisplayPreferencesV1: {
            ...baseline.collectionDisplayPreferencesV1, workflow, sessionWork: { rowLayout: { preset: 'calm' } },
        } } });
    });
    it('lets the Session Action read, change and reset one declared Services column preference', async () => {
        const anchor = 'appearance.collectionColumns';
        const collectionId = 'happier.services.apps';
        const sibling = { orderedIds: ['state'], placements: { state: 'hidden' } };
        let content: AccountSettingsStoredContentEnvelope = { t: 'plain', v: { collectionColumnPreferencesV1: { sibling } } };
        let version = 1;
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (url.endsWith('/v1/account/encryption/currentness')) {
                return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            }
            if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content, version } };
            throw new Error(`Unexpected HTTP read: ${url}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
            if (!url.endsWith('/v2/account/settings')) throw new Error(`Unexpected HTTP write: ${url}`);
            const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
            expect(request.expectedVersion).toBe(version);
            if (!request.content) throw new Error('Expected stored Account settings');
            content = request.content;
            return { status: 200, data: { success: true, version: ++version } };
        });
        const token = `test.${Buffer.from(JSON.stringify({ sub: 'collection-columns-test' })).toString('base64url')}.test`;
        const action = createCliSettingsDeclarationAction({ credentials: { token, encryption: null },
            serverId: 'collection-home', serverHttpBaseUrl: 'https://collection-home.example.test' });
        const context = { surface: 'agent' } as const;
        const read = () => action({ actionId: 'settings.get', input: { anchor }, context });
        const set = (preferences: unknown) => action({ actionId: 'settings.set', input: { anchor, value: { collectionId, preferences } }, context });
        const preferences = { orderedIds: ['state', 'requests'], placements: { state: 'pinned', requests: 'hidden' } };
        expect(await read()).toMatchObject({ anchor, value: { sibling } });
        expect(await set(preferences)).toMatchObject({ anchor });
        expect(version).toBe(2);
        expect(await read()).toMatchObject({ value: { sibling, [collectionId]: preferences } });
        expect(await set({ ...preferences, placements: { requests: 'hidden', state: 'pinned' } })).toMatchObject({ anchor });
        expect(version).toBe(2);
        expect(await set(null)).toMatchObject({ anchor });
        expect(version).toBe(3);
        expect(content).toEqual({ t: 'plain', v: { collectionColumnPreferencesV1: { sibling } } });
        expect(await read()).toMatchObject({ value: { sibling } });
    });

    it('saves Custom, keeps it while switching presets and skips a repeated write', async () => {
        const artifact = { presentation: 'grid' };
        const baseline = { collectionDisplayPreferencesV1: { artifact } };
        let content: AccountSettingsStoredContentEnvelope = { t: 'plain', v: baseline };
        let version = 1;
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (url.endsWith('/v1/account/encryption/currentness')) {
                return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            }
            if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content, version } };
            throw new Error(`Unexpected HTTP read: ${url}`);
        });
        const write = vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
            if (!url.endsWith('/v2/account/settings')) throw new Error(`Unexpected HTTP write: ${url}`);
            const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
            expect(request.expectedVersion).toBe(version);
            if (!request.content) throw new Error('Expected stored Account settings');
            content = request.content;
            return { status: 200, data: { success: true, version: ++version } };
        });
        const token = `test.${Buffer.from(JSON.stringify({ sub: 'collection-latest-message-test' })).toString('base64url')}.test`;
        const action = createCliSettingsDeclarationAction({ credentials: { token, encryption: null }, serverId: 'collection-home', serverHttpBaseUrl: 'https://collection-home.example.test' });
        const anchor = 'appearance.collectionDisplay';
        const context = { surface: 'agent' } as const;
        const read = () => action({ actionId: 'settings.get', input: { anchor }, context });

        expect(await read()).toMatchObject({ value: { artifact, sessionWork: { rowLayout: { preset: 'calm' } } } });
        const layout = { top: ['title', 'status'], middle: ['latestMessage'], bottom: [], hidden: ['progress'], keepLines: false };
        const patch = (value: unknown) => action({ actionId: 'settings.set', input: { anchor, value }, context });
        expect(await patch({ kind: 'sessionWork', rowLayout: { preset: 'custom', custom: layout } })).toMatchObject({ anchor });
        expect(await patch({ kind: 'sessionWork', rowLayout: { preset: 'compact' } })).toMatchObject({ anchor });
        expect(await patch({ kind: 'sessionWork', rowLayout: { preset: 'compact' } })).toMatchObject({ anchor });
        expect(await action({ actionId: 'settings.set', input: { anchor, value: { kind: 'sessionWork', rowLayout: { preset: 'compact' } },
            reversal: { kind: 'capture' } }, context })).toMatchObject({ anchor, settingsVersion: 3, reversalUnavailableReason: 'no_change' });
        const rowLayout = { preset: 'compact', custom: layout };
        expect(await read()).toMatchObject({ value: { artifact, sessionWork: { rowLayout } } });
        expect(content).toEqual({ t: 'plain', v: { collectionDisplayPreferencesV1: { artifact, sessionWork: { rowLayout } } } });
        expect(write).toHaveBeenCalledTimes(2);
    });

    it('refuses a read-only reset before reading or writing Account material', async () => {
        const read = vi.spyOn(axios, 'get');
        const write = vi.spyOn(axios, 'post');
        const action = createCliSettingsDeclarationAction({ serverId: 'home-a', serverHttpBaseUrl: 'https://home-a.example.test' });
        expect(await action({ actionId: 'settings.reset', input: { anchor: 'homeAdministration.serverSettings.HAPPIER_CANONICAL_SERVER_URL',
            target: { kind: 'home', serverId: 'home-a' } },
            context: { surface: 'cli' } })).toMatchObject({ ok: false, errorCode: 'setting_read_only' });
        expect(read).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
    });

    it.each(['settings.workflowRuns.maxActiveRunsPerMachine', 'coordination.autoFollowAssigned'])
        ('keeps non-Account reset unsupported for %s without borrowing an owner', async anchor => {
            const read = vi.spyOn(axios, 'get');
            const write = vi.spyOn(axios, 'post');
            const action = createCliSettingsDeclarationAction({});
            expect(await action({ actionId: 'settings.reset', input: { anchor }, context: { surface: 'cli' } }))
                .toMatchObject({ ok: false, errorCode: 'setting_reset_unsupported' });
            expect(read).not.toHaveBeenCalled();
            expect(write).not.toHaveBeenCalled();
        });
    it.each([
        { actionId: 'settings.get', input: { anchor: 'delegation.workDepthLimit', includeVersion: true } },
        { actionId: 'settings.set', input: { anchor: 'delegation.workDepthLimit', value: 2, expectedSettingsVersion: 4 } },
        { actionId: 'settings.set', input: { anchor: 'delegation.workDepthLimit', value: 2, reversal: { kind: 'capture' } } },
        { actionId: 'settings.get', input: { anchor: 'notifications.machineOffline', key: 'machine' } },
        { actionId: 'settings.set', input: { anchor: 'notifications.machineOffline', key: 'machine', value: true } },
    ] as const)('requires Account credentials before the headless conditional owner can read or mutate', async request => {
        const action = createCliSettingsDeclarationAction({});
        expect(await action({ ...request, context: { surface: 'agent' } }))
            .toMatchObject({ ok: false, errorCode: 'not_authenticated' });
    });
    it('never borrows daemon credentials for an external conditional preference read', async () => {
        const read = vi.spyOn(axios, 'get');
        const write = vi.spyOn(axios, 'post');
        const action = createCliSettingsDeclarationAction({ credentials: { token: 'daemon', encryption: null } });
        for (const input of [{ anchor: 'usage.coachPreferences', includeVersion: true },
            { anchor: 'notifications.machineOffline', key: 'machine' }]) {
            expect(await action({ actionId: 'settings.get', input,
                context: { surface: 'agent', externalActionCredential: { accountId: 'account', principalId: 'principal',
                    credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1 } } }))
                .toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
        }
    });
    it('uses the current Account material for a same-Account Session Action authorization', async () => {
        const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
        const token = `${encode({ alg: 'none' })}.${encode({ sub: 'owner', tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })}.signature`;
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proof', binding: {
            serverIdentityId: 'home', accountId: 'owner', principalId: 'owner', credentialId: 'credential',
            custodianAccountId: 'owner', installationId: 'installation', grant: API_TOKEN_FULL_GRANT_V1,
            machineId: 'machine', actionId: 'settings.get', requestId: 'request',
            requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
        } });
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
            content: { t: 'plain', v: {} }, version: 1,
        } });
        const action = createCliSettingsDeclarationAction({ credentials: { token, encryption: null } });
        const controller = new AbortController();

        expect(await action({ actionId: 'settings.get', input: { anchor: 'appearance.atmospherePlanetDigits' },
            context: { surface: 'agent', signal: controller.signal, externalActionExecutionAuthorization: authorization } }))
            .toEqual({ anchor: 'appearance.atmospherePlanetDigits', value: true });
        expect(get).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ signal: controller.signal }));

        const foreignToken = `${encode({ alg: 'none' })}.${encode({ sub: 'custodian', tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })}.signature`;
        const foreignAction = createCliSettingsDeclarationAction({ credentials: { token: foreignToken, encryption: null } });
        expect(await foreignAction({ actionId: 'settings.get', input: { anchor: 'appearance.atmospherePlanetDigits' },
            context: { surface: 'agent', externalActionExecutionAuthorization: authorization } }))
            .toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
    });
});

describe('API-token requester Account custody for settings reads', () => {
    // Live fa27: actions.policy.get from SDK, external MCP and HTTP PATs refused
    // requester_account_material_unavailable while the signed CLI succeeded.
    const home = 'https://token-home.test';
    const serverIdentityId = 'srv_token-home';
    const requesterId = 'token-requester';
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const installed = { token: `${encode({ alg: 'none' })}.${encode({ sub: 'daemon-owner' })}.signature`, encryption: null };
    const target = { kind: 'machine' as const, machineId: 'custodian-machine' };
    const requesterSettings = { actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'deployments.deploy': ['agent'] } } };
    const profile: ApprovalProfileContentV1 = {
        name: 'Requester review',
        actions: { 'deployments.deploy': { approvalRequiredSurfaces: ['agent'] } },
    };

    const tokenRoot = (actionId: string, options: Readonly<{ bindingAccountId?: string; signedAccountId?: string }> = {}) => ({
        v: 1, token: `${actionId}-token-root`,
        binding: { accountId: options.bindingAccountId ?? requesterId, principalId: requesterId,
            credentialId: '33333333-3333-4333-8333-333333333333', grant: API_TOKEN_FULL_GRANT_V1, accountEncryptionMode: 'plain',
            serverIdentityId, machineId: target.machineId, custodianAccountId: 'daemon-owner', installationId: 'installation',
            actionId, requestId: `${actionId}-request`, requestEnvelopeDigest: 'e'.repeat(43), target },
        // The admitted signed-root signer; Home admits each request by its root purpose.
        requesterHttpProjection: { accountId: options.signedAccountId ?? requesterId, serverId: 'token-home', serverIdentityId,
            serverHttpBaseUrl: home, accountEncryptionMode: 'plain', isCurrent: async () => true,
            createRequestHeaders: async (request: Readonly<{ effectActionId: string; method: string; path: string }>) =>
                request.effectActionId === actionId ? { [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: `${actionId}-token-root`,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: request.effectActionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: `signed ${request.method} ${request.path}` } : null },
    }) as unknown as ExternalActionExecutorContextAuthorization;
    type ExternalActionExecutorContextAuthorization = NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>;

    const contextFor = async (authorization: ExternalActionExecutorContextAuthorization): Promise<ActionExecutorContext> => {
        // The executor attaches the token's admitted content projection before dispatch.
        await prepareApiTokenDeploymentAccountProjection(authorization);
        return { surface: 'mcp', authority: 'account_automation', externalActionExecutionAuthorization: authorization,
            externalActionCredential: { accountId: requesterId, principalId: requesterId,
                credentialId: '33333333-3333-4333-8333-333333333333', grant: API_TOKEN_FULL_GRANT_V1 } };
    };

    const setupHome = (scope: 'full' | 'machine' = 'full') => {
        const app = fastify();
        registerActionHttpBodyBoundary(app);
        const seen: Array<Readonly<{ method: string; url: string; authorization?: string; signed?: string }>> = [];
        app.addHook('preHandler', async (request, reply) => {
            // Home binds each signed request to its method and exact path, query included.
            const signature = request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
            const signed = signature === `signed ${request.method} ${request.url}` ? signature : undefined;
            const authorization = request.headers.authorization;
            seen.push({ method: request.method, url: request.url,
                ...(typeof authorization === 'string' ? { authorization } : {}), ...(typeof signed === 'string' ? { signed } : {}) });
            // Home serves only the requester's signed root; a custodian bearer reaches nothing here.
            if (typeof signed !== 'string' || authorization !== undefined) return reply.code(401).send({ error: 'invalid_token' });
            if (scope === 'machine') return reply.code(403).send({ error: 'credential_scope_denied',
                authorizationRefusal: 'credential_action_admission', details: { reason: 'target_not_granted' } });
        });
        app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: requesterSettings }, version: 7 }));
        const artifacts = registerAccountArtifactRoutes(app, requesterId, { encryptionMode: 'plain' });
        const content: ApprovalProfileArtifactV1 = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile };
        artifacts.seed('requester-profile', encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(content)),
            encodePlainArtifactStoredContent({ body: JSON.stringify(content) }));
        const restore = installAxiosFastifyAdapter({ app, origin: home });
        return { seen, close: async () => { restore(); await app.close(); } };
    };

    it("reads the token requester's own Action policy and approval profiles over its signed root, never the custodian's bearer", async () => {
        const { seen, close } = setupHome();
        try {
            const action = createCliSettingsDeclarationAction({ credentials: installed, serverId: 'custodian-home',
                serverHttpBaseUrl: 'https://custodian-home.test' });
            const profilesRoot = tokenRoot('actions.policy.get');
            expect(await action({ actionId: 'actions.policy.get', input: { profiles: true }, context: await contextFor(profilesRoot) }))
                .toMatchObject({ profiles: [{ id: 'requester-profile', access: 'owner', profile: { ...profile, id: 'requester-profile' } }] });
            const policy = await action({ actionId: 'actions.policy.get', input: { actionId: 'deployments.deploy', audience: 'agent' },
                context: await contextFor(tokenRoot('actions.policy.get')) });
            expect(policy).toEqual(readActionAudiencePolicy(normalizeActionsSettingsV1(requesterSettings.actionsSettingsV1),
                'deployments.deploy', 'agent'));
            expect(policy).toMatchObject({ mode: 'allowed' });
            expect(await action({ actionId: 'settings.get', input: { anchor: 'appearance.atmospherePlanetDigits' },
                context: await contextFor(tokenRoot('settings.get')) })).toEqual({ anchor: 'appearance.atmospherePlanetDigits', value: true });
            // Exactly the requester-own reads Home's token-root purpose admits.
            expect([...new Set(seen.map(request => `${request.method} ${request.url}`))].sort()).toEqual([
                'GET /v1/artifacts?limit=500&kinds=%5B%22approval-profile.v1%22%5D',
                'GET /v2/account/settings',
                'POST /v1/artifacts/read',
            ]);
            expect(seen.filter(request => request.authorization !== undefined || request.signed === undefined)).toEqual([]);
        } finally { await close(); }
    });

    it("opens current-format encrypted settings with the token's own content access, and refuses typed without it", async () => {
        const contentRoot = new Uint8Array(32).fill(51);
        const machineKey = new Uint8Array(32).fill(52);
        const wrappingSecret = new Uint8Array(32).fill(53);
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
        const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
        const content = sealAccountSettingsV2RawContent({ envelopeKind: 'encrypted', writePolicy, randomBytes: tweetnacl.randomBytes,
            raw: requesterSettings, credentials: { token: '', encryption: { type: 'dataKey', machineKey, publicKey, contentRoot } } });
        const contentPublicKey = encodeBase64(publicKey);
        const encryptionAccess = await wrapApiTokenEncryptionAccessV2({ wrappingSecret, contentPrivateKey: machineKey, contentRoot,
            randomBytes: tweetnacl.randomBytes, context: { serverIdentityId, accountId: requesterId, contentPublicKey,
                tokenId: '33333333-3333-4333-8333-333333333333',
                accountXWingPublicKey: encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot), 'base64url') } });
        const app = fastify();
        registerActionHttpBodyBoundary(app);
        app.get('/v2/account/settings', async () => ({ content, version: 7 }));
        app.post(ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, async () => ({ v: 1, accountId: requesterId,
            tokenId: '33333333-3333-4333-8333-333333333333', encryptionAccess }));
        const restore = installAxiosFastifyAdapter({ app, origin: home });
        const plain = tokenRoot('actions.policy.get');
        const encryptedRoot = () => ({ ...plain, binding: { ...plain.binding, accountEncryptionMode: 'e2ee' as const,
            custodianAccountId: requesterId }, requesterHttpProjection: { ...plain.requesterHttpProjection!, accountEncryptionMode: 'e2ee' as const } });
        const admitted = encryptedRoot();
        const release = retainApiTokenDeploymentContentAccess(admitted, { contentPublicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url') },
            { resolveAccountId: () => requesterId, contentRoot, requestCiphertext: sealExternalActionTransportCiphertext({
                material: { type: 'contentRoot', contentRoot }, framing: writePolicy, payload: {}, randomBytes: tweetnacl.randomBytes }) });
        try {
            const action = createCliSettingsDeclarationAction({ credentials: installed, serverId: 'custodian-home',
                serverHttpBaseUrl: 'https://custodian-home.test' });
            const input = { actionId: 'deployments.deploy', audience: 'agent' };
            expect(await action({ actionId: 'actions.policy.get', input, context: await contextFor(admitted) }))
                .toEqual(readActionAudiencePolicy(normalizeActionsSettingsV1(requesterSettings.actionsSettingsV1), 'deployments.deploy', 'agent'));
            expect(await action({ actionId: 'actions.policy.get', input, context: await contextFor(encryptedRoot()) }))
                .toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
        } finally { release(); restore(); await app.close(); }
    });

    it('refuses typed without Home reads when the signed root belongs to another Account, or for a token mutation', async () => {
        const { seen, close } = setupHome();
        try {
            const action = createCliSettingsDeclarationAction({ credentials: installed, serverId: 'custodian-home',
                serverHttpBaseUrl: 'https://custodian-home.test' });
            // A token for this requester cannot read another Account's policy, nor spend custody projected for a different Account.
            for (const root of [tokenRoot('actions.policy.get', { bindingAccountId: 'other-account' }),
                tokenRoot('actions.policy.get', { signedAccountId: 'other-account' })]) {
                expect(await action({ actionId: 'actions.policy.get', input: { profiles: true }, context: await contextFor(root) }))
                    .toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
            }
            // Mutations need their own effect admission; they stay refused typed.
            expect(await action({ actionId: 'actions.policy.set', input: { actionId: 'deployments.deploy', audience: 'agent', mode: 'allowed' },
                context: await contextFor(tokenRoot('actions.policy.set')) }))
                .toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
            expect(seen).toEqual([]);
        } finally { await close(); }
    });

    it('refuses a token write of an Account setting before anyone is asked, and still asks for a Home setting', async () => {
        const { seen, close } = setupHome();
        try {
            const approvalsCreate = vi.fn(async () => ({ artifactId: 'asked' }));
            const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), approvalsCreate,
                actionAutomations: createActionAutomationPortV1({ accountId: requesterId, seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
                ...createCliSettingsActionDeps({ credentials: installed, serverId: 'custodian-home', serverHttpBaseUrl: 'https://custodian-home.test' },
                    { callMachineAction: async () => { throw new Error('No Machine call expected'); } }) });
            const price = { anchor: 'usage.modelPrices', value: { 'gpt-5.4': { kind: 'rates', inputUsdPerMillion: 1, outputUsdPerMillion: 1 } } };
            const refused = { ok: false, errorCode: 'requester_account_material_unavailable' };
            // The daemon's own facts for a token call: without them no approval can be filed at all.
            const facts: ActionExecutorContext = { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' },
                runtimeAccountId: requesterId, serverId: 'token-home', serverIdentityId, defaultSessionMachineId: target.machineId };
            const tokenCall = async (actionId: string): Promise<ActionExecutorContext> => ({ ...facts,
                // The projection travels beside the signed root, never inside what an approval stores.
                ...await contextFor(Object.defineProperty(tokenRoot(actionId), 'requesterHttpProjection', { enumerable: false })),
                actionRequestId: `${actionId}-request`, externalActionTarget: target, signExternalActionApprovalInput: () => 'A'.repeat(4_412) });
            expect(await executor.execute('settings.set', price, await tokenCall('settings.set'))).toMatchObject(refused);
            expect(await executor.execute('settings.reset', { anchor: price.anchor }, await tokenCall('settings.reset'))).toMatchObject(refused);
            expect(await executor.execute('approval.request.create', { actionId: 'settings.set', actionArgs: price,
                summary: 'Change prices', createdBy: { surface: 'mcp' } }, await tokenCall('approval.request.create'))).toMatchObject(refused);
            expect(approvalsCreate).not.toHaveBeenCalled();
            expect(seen).toEqual([]);

            // The same change from the person's own Session, and a Home setting from the token, are still asked about.
            for (const [input, asking] of [[price, facts],
                [{ anchor: 'coordination.managerPolicy', value: true }, await tokenCall('settings.set')]] as const) {
                approvalsCreate.mockClear();
                const asked = await executor.execute('settings.set', input, asking);
                expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                expect(approvalsCreate).toHaveBeenCalledOnce();
            }
            expect(seen).toEqual([]);

            // Only a token's write asks the owner first: with that owner out of reach the person's Agent is asked as before.
            approvalsCreate.mockClear();
            const unreachable = createActionExecutor({ ...createUnavailableActionTransportDeps(), approvalsCreate,
                settingsDeclarationWriteRefusal: async () => { throw new Error('owner out of reach'); } });
            await unreachable.execute('settings.set', price, facts);
            expect(approvalsCreate).toHaveBeenCalledOnce();
        } finally { await close(); }
    });

    it("passes Home's typed scope refusal through for a target-restricted token", async () => {
        const { close } = setupHome('machine');
        try {
            const action = createCliSettingsDeclarationAction({ credentials: installed, serverId: 'custodian-home',
                serverHttpBaseUrl: 'https://custodian-home.test' });
            for (const input of [{ profiles: true }, { actionId: 'deployments.deploy', audience: 'agent' }] as const) {
                expect(await action({ actionId: 'actions.policy.get', input, context: await contextFor(tokenRoot('actions.policy.get')) }))
                    .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
            }
        } finally { await close(); }
    });
});
