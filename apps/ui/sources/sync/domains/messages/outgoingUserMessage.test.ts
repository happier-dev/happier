import { afterEach, describe, expect, it, vi } from 'vitest';

import { SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { storage } from '@/sync/domains/state/storage';

const initialStorageState = storage.getState();

describe('outgoing user message projection', () => {
    it.each([
        ['metadata', { v: 1, updatedAt: 42, modelId: 'auto' }],
        ['the device cache before publish', undefined],
    ])('sends a prompt with Automatic when a released Gemini Session recorded its model in %s', async (_label, modelOverrideV1) => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');
        const metadata = { flavor: 'gemini', path: '/workspace', host: 'test', modelOverrideV1 };
        const session = { id: 'released', active: false, metadata, modelMode: 'auto', modelModeUpdatedAt: 42 };
        const send = (modelMode = session.modelMode) =>
            buildOutgoingUserTextRecord({ text: 'hello again', agentId: 'gemini', modelMode,
                permissionMode: 'default', settings: {}, session });

        const record = send();
        expect(record.content).toEqual({ type: 'text', text: 'hello again' });
        expect(record.meta).not.toHaveProperty('model');
        expect(record.meta).not.toHaveProperty('modelSelectionV1');
        expect(send('gemini-2.5-flash').meta).toHaveProperty('model', 'gemini-2.5-flash');
    });

    it.each([
        { source: 'account_provider_connection', providerConnectionId: 'pc_work' },
        { source: 'connected_account', purpose: { consumer: { pluginId: 'example.gateway', localId: 'gateway' }, purpose: 'inference' },
            endpointTemplateId: 'inference' },
        { source: 'team_resource', teamId: 'team', resourceId: 'resource',
            expectedResourceRevision: 2, deliveryMode: 'vendor-native' },
    ])('carries the current $source without a native legacy message projection', async ref => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');
        const modelSelection = { v: 2, updatedAt: 12,
            ref: { ...ref, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'shared-model' } };
        const session = { metadataLayoutVersion: 1, metadata: { v: 1, agentPresentation: { agentId: 'codex' } },
            ownerMetadataView: null, composerOptionsInput: { modelSelectionIntentV2: modelSelection },
            modelMode: 'local-native', modelModeUpdatedAt: 20 };
        const raw = buildOutgoingUserTextRecord({ text: 'hello', agentId: 'codex', permissionMode: 'default', settings: {}, session });
        expect(raw.meta).toMatchObject({ modelSelectionV1: modelSelection });
        expect(raw.meta).not.toHaveProperty('model');
    });

    it('lets a waiting own-computer message inherit a new Direct Team model unless it picked its own', async () => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');
        const oldModel = { v: 2, updatedAt: 12, ref: { source: 'team_resource', teamId: 'team',
            resourceId: 'first', expectedResourceRevision: 2, deliveryMode: 'direct',
            agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'first-model' } };
        const send = (metaOverrides?: Record<string, unknown>) => buildOutgoingUserTextRecord({
            text: 'waiting message', agentId: 'codex', permissionMode: 'default', settings: {},
            session: { metadataLayoutVersion: 1, metadata: { v: 1, agentPresentation: { agentId: 'codex' } },
                accessLevel: null, ownerMetadataView: null, composerOptionsInput: { modelSelectionIntentV2: oldModel } },
            metaOverrides,
        }).meta;
        expect(send()).not.toHaveProperty('modelSelectionV1');
        expect(send()).not.toHaveProperty('model');
        expect(send({ modelSelectionV1: oldModel })).toMatchObject({ modelSelectionV1: oldModel });
    });

    it('names a newly chosen Direct Team model while the running Agent still has another one', async () => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const team = (resourceId: string) => ({ teamId: 'team', resourceId, expectedResourceRevision: 0,
            deliveryMode: 'direct', agentTargetKey, modelId: 'shared-model' });
        const send = (chosen: string, active: boolean) => {
            const modelSelectionIntentV2 = { v: 2, updatedAt: 12, ref: { source: 'team_resource', ...team(chosen) } };
            const ownerMetadataView = { path: '/workspace', host: 'test', modelSelectionIntentV2, sessionModelsV1: { v: 1, agentId: 'codex',
                updatedAt: 11, currentModelId: 'shared-model', availableModels: [], activeSelectionV1: { v: 2, source: 'runtime_readback',
                    selection: { agentTargetKey, providerConnectionId: null, modelId: 'shared-model' }, runner: { pid: 42, processStartTimeMs: 10 },
                    teamCredentialModel: { kind: 'team_credential_provider_model', ...team('running') } } } };
            return buildOutgoingUserTextRecord({ text: 'hello', agentId: 'codex', permissionMode: 'default', settings: {},
                session: { active, accessLevel: null, metadataLayoutVersion: 1, metadata: { v: 1, agentPresentation: { agentId: 'codex' } }, ownerMetadataView } }).meta;
        };
        expect(send('chosen', true)).toMatchObject({ modelSelectionV1: { ref: { resourceId: 'chosen' } } });
        expect(send('running', true)).not.toHaveProperty('modelSelectionV1');
        expect(send('chosen', false)).not.toHaveProperty('modelSelectionV1');
    });

    it.each(['codex', 'claude', 'opencode'])('sends an explicit Automatic choice only for a stopped Session on a guest computer for %s', async agentId => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');
        const agentTargetKey = `agent:happier.agent.${agentId}/${agentId}`;
        const selection = { agentTargetKey, providerConnectionId: null, modelId: 'default' };
        const intentV1 = { modelSelectionIntentV1: { v: 1, updatedAt: 20, selection } };
        const automatic = { v: 2, updatedAt: 20, ref: { source: 'native', agentTargetKey, modelId: 'default' } };
        const session = { id: 'guest-session', active: false, accessLevel: null,
            modelMode: 'default', modelModeUpdatedAt: 20, metadataLayoutVersion: 1,
            metadata: { v: 1, agentPresentation: { agentId } },
            ownerMetadataView: null, composerOptionsInput: intentV1 };
        const sealedStart = { kind: 'owner', ownerMetadataEnvelope: { t: 'encrypted' },
            ownerMetadata: { sessionId: session.id, workspace: { machineId: 'guest-computer' },
                scopedInstallation: { machineId: 'guest-computer', installationKeyFingerprint: 'installation-fingerprint' } } };
        const guestSession = { ...session, [SESSION_OWNER_METADATA_PROJECTION]: sealedStart };
        type Outgoing = Parameters<typeof buildOutgoingUserTextRecord>[0];
        const send = (values: Partial<Outgoing>) => buildOutgoingUserTextRecord({
            text: 'hello', agentId, modelMode: 'default', permissionMode: 'default', settings: {}, session: guestSession, ...values,
        });
        expect(send({}).content).toEqual({ type: 'text', text: 'hello' });
        expect(send({}).meta).toMatchObject({ modelSelectionV1: automatic });
        expect(send({}).meta).not.toHaveProperty('model');
        expect(send({ session: { ...guestSession, composerOptionsInput: { modelSelectionIntentV2: automatic } } }).meta)
            .toMatchObject({ modelSelectionV1: automatic });
        for (const raw of [
            send({ session }),
            send({ session: { ...session, [SESSION_OWNER_METADATA_PROJECTION]: { ...sealedStart, ownerMetadata: { sessionId: session.id } } } }),
            send({ session: { ...guestSession, active: true } }),
            send({ session: { ...guestSession, accessLevel: 'edit' } }),
            send({ session: { ...guestSession, composerOptionsInput: {} } }),
            send({ allowedModels: [] }),
            send({ metaOverrides: { modelSelectionV1: null } }),
        ]) {
            expect(raw.meta).not.toHaveProperty('modelSelectionV1');
            expect(raw.meta).not.toHaveProperty('model');
        }
        expect(send({ metaOverrides: { model: 'message-model' } }).meta).toHaveProperty('model', 'message-model');
        expect(send({ metaOverrides: { model: 'message-model' } }).meta).not.toHaveProperty('modelSelectionV1');
    });
    it("carries the person's own Mode and Agent options, and nothing of theirs for a restricted sender", async () => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');
        const choices = {
            sessionModeOverrideV1: { v: 1, updatedAt: 30, modeId: 'plan' },
            sessionConfigOptionOverridesV1: { v: 1, updatedAt: 31, overrides: { effort: { updatedAt: 31, value: 'high' } } },
        };
        const send = (restriction: Partial<Parameters<typeof buildOutgoingUserTextRecord>[0]>, ownerMetadataView: unknown = choices) =>
            buildOutgoingUserTextRecord({ text: 'hello', agentId: 'opencode', permissionMode: 'default', settings: {},
                session: { metadataLayoutVersion: 1, metadata: { v: 1, agentPresentation: { agentId: 'opencode' } }, ownerMetadataView },
                ...restriction }).meta;
        expect(send({})).toMatchObject(choices);
        for (const meta of [
            send({ allowedModels: [] }), send({ allowedPermissionModes: ['default'] }),
            send({ inheritSessionExecutionOptions: true }), send({}, null),
        ]) {
            expect(meta).not.toHaveProperty('sessionModeOverrideV1');
            expect(meta).not.toHaveProperty('sessionConfigOptionOverridesV1');
        }
    });
    it('sends to a custom Agent Session before its Agent target is known', async () => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');
        const raw = buildOutgoingUserTextRecord({ text: 'hello', agentId: 'custom-acp', permissionMode: 'default', settings: {},
            session: { metadataLayoutVersion: 1, metadata: { v: 1, agentPresentation: { agentId: 'custom-acp' } }, ownerMetadataView: null } });
        expect(raw.content).toEqual({ type: 'text', text: 'hello' });
        expect(raw.meta).not.toHaveProperty('modelSelectionV1');
    });
    it('uses the admitted permission mode after caller overrides, without changing unrestricted messages', async () => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');
        const send = (permissionMode: 'yolo' | 'safe-yolo', allowedPermissionModes: readonly ('default' | 'safe-yolo')[] | null) => buildOutgoingUserTextRecord({
            text: 'hello', agentId: 'codex', permissionMode, settings: {}, session: null,
            allowedPermissionModes, metaOverrides: { permissionMode: 'yolo' },
        });
        expect(send('yolo', ['default', 'safe-yolo']).meta?.permissionMode).toBe('default');
        expect(send('safe-yolo', ['default', 'safe-yolo']).meta?.permissionMode).toBe('default');
        expect(send('yolo', null).meta?.permissionMode).toBe('yolo');
        expect(buildOutgoingUserTextRecord({ text: 'hello', agentId: 'codex', permissionMode: 'safe-yolo', settings: {},
            session: null, allowedPermissionModes: ['default', 'safe-yolo'] }).meta?.permissionMode).toBe('safe-yolo');
    });
    it('carries bounded model intent using shared Agent identity without exposing a full owner view', async () => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');
        const selection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'sealed-model' };
        const raw = buildOutgoingUserTextRecord({ text: 'hello', agentId: 'codex', permissionMode: 'default', settings: {},
            session: { metadataLayoutVersion: 1, metadata: { v: 1, agentPresentation: { agentId: 'codex' } },
                ownerMetadataView: null, composerOptionsInput: { modelSelectionIntentV1: { v: 1, updatedAt: 20, selection } } } });
        expect(raw.meta).toEqual(expect.objectContaining({
            model: 'sealed-model', modelSelectionV1: { v: 1, updatedAt: 20, ref: selection },
        }));
    });
    it("runs a message on the model chosen for it, before the Session's saved one, and only on an allowed one", async () => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const saved = { agentTargetKey, providerConnectionId: null, modelId: 'saved-model' };
        const chosen = { v: 1 as const, updatedAt: 30, ref: { agentTargetKey, providerConnectionId: null, modelId: 'chosen-model' } };
        const send = (allowedModels: (typeof saved)[] | null, modelSelectionV1: typeof chosen | null = chosen) => buildOutgoingUserTextRecord({ text: 'hello', agentId: 'codex',
            permissionMode: 'default', settings: {}, allowedModels, metaOverrides: { modelSelectionV1 },
            session: { metadataLayoutVersion: 1, metadata: { v: 1, agentPresentation: { agentId: 'codex' } }, ownerMetadataView: null,
                composerOptionsInput: { modelSelectionIntentV1: { v: 1, updatedAt: 20, selection: saved } } } }).meta;
        expect(send(null)).toMatchObject({ model: 'chosen-model', modelSelectionV1: chosen });
        expect(send([saved])).toMatchObject({ model: 'saved-model', modelSelectionV1: { ref: saved } });
        // The computer holds a newer choice than this copy of the Session: the message names no model at all.
        expect(send(null, null)).not.toHaveProperty('model');
        expect(send(null, null)).not.toHaveProperty('modelSelectionV1');
        expect(send([saved], null)).toMatchObject({ model: 'saved-model', modelSelectionV1: { ref: saved } });
    });
    afterEach(() => {
        storage.setState(initialStorageState, true);
        vi.restoreAllMocks();
    });

    it('runs a model-restricted message on the first allowed model when the Session is on Automatic or a refused model', async () => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const m1 = { agentTargetKey, providerConnectionId: null, modelId: 'model-one' };
        const m2 = { agentTargetKey, providerConnectionId: null, modelId: 'model-two' };
        const refused = { agentTargetKey, providerConnectionId: null, modelId: 'model-refused' };
        const sessionOn = (selection: typeof m1 | null) => ({
            metadataLayoutVersion: 1,
            metadata: { v: 1, agentPresentation: { agentId: 'codex' } },
            ownerMetadataView: null,
            composerOptionsInput: selection ? { modelSelectionIntentV1: { v: 1, updatedAt: 20, selection } } : {},
        });
        const foreign = { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'claude-model' };
        const send = (selection: typeof m1 | null) => buildOutgoingUserTextRecord({
            text: 'hello', agentId: 'codex', permissionMode: 'default', settings: {},
            session: sessionOn(selection), allowedModels: [foreign, m1, m2],
        });

        expect(send(null).meta).toEqual(expect.objectContaining({ modelSelectionV1: expect.objectContaining({ ref: m1 }) }));
        expect(send(refused).meta).toEqual(expect.objectContaining({ modelSelectionV1: expect.objectContaining({ ref: m1 }) }));
        expect(send(m2).meta).toEqual(expect.objectContaining({ modelSelectionV1: { v: 1, updatedAt: 20, ref: m2 } }));
        expect(buildOutgoingUserTextRecord({ text: 'hello', agentId: 'codex', permissionMode: 'default', settings: {},
            session: null, allowedModels: [foreign, m1] }).meta).toMatchObject({ modelSelectionV1: { ref: m1 } });
        // Unrestricted: the Session's own choice, Automatic included, is untouched.
        expect(buildOutgoingUserTextRecord({ text: 'hello', agentId: 'codex', permissionMode: 'default', settings: {},
            session: sessionOn(null), allowedModels: null }).meta).not.toHaveProperty('modelSelectionV1');
    });

    it('projects a local outbound pending user message before the session row is hydrated', async () => {
        vi.setSystemTime(new Date('2026-06-26T08:00:00.000Z'));
        const {
            buildOutgoingUserTextRecord,
            clearLocalOutboundUserMessage,
            projectLocalOutboundUserMessage,
        } = await import('./outgoingUserMessage');

        const rawRecord = buildOutgoingUserTextRecord({
            text: 'start the first turn',
            displayText: 'start the first turn',
            agentId: 'codex',
            modelMode: 'default',
            permissionMode: 'default',
            settings: {},
            session: null,
        });

        expect(rawRecord.meta).toEqual(expect.objectContaining({
            happierProvenanceV1: { v: 1, kind: 'host', producer: 'happierApp' },
            happierInputRequestV1: {
                v: 1,
                producer: 'happierApp',
                caller: { kind: 'host' },
                permission: {},
            },
        }));

        projectLocalOutboundUserMessage({
            sessionId: 'session-created-before-hydration',
            localId: 'local-first-turn',
            text: 'start the first turn',
            displayText: 'start the first turn',
            rawRecord,
            deliveryStatus: 'queued',
        });

        expect(storage.getState().sessionPending['session-created-before-hydration']?.messages).toMatchObject([
            {
                id: 'local-first-turn',
                localId: 'local-first-turn',
                source: 'local_outbound',
                deliveryStatus: 'queued',
                text: 'start the first turn',
                displayText: 'start the first turn',
                rawRecord,
            },
        ]);
        expect(storage.getState().sessions['session-created-before-hydration']).toBeUndefined();

        clearLocalOutboundUserMessage({
            sessionId: 'session-created-before-hydration',
            localId: 'local-first-turn',
        });

        expect(storage.getState().sessionPending['session-created-before-hydration']?.messages ?? []).toEqual([]);
    });

    it('carries a provider model literally named default without leaking it to released native-only readers', async () => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');

        const rawRecord = buildOutgoingUserTextRecord({
            text: 'continue',
            agentId: 'opencode',
            modelMode: 'default',
            permissionMode: 'default',
            settings: {},
            metaOverrides: { model: 'must-not-leak-to-released-reader' },
            session: {
                id: 'session-provider-default',
                modelMode: 'default',
                modelModeUpdatedAt: 10,
                metadata: {
                    flavor: 'opencode',
                    modelSelectionIntentV1: {
                        v: 1,
                        updatedAt: 20,
                        selection: {
                            agentTargetKey: 'agent:happier.agent.opencode/opencode',
                            providerConnectionId: 'pc_openrouter',
                            modelId: 'default',
                        },
                    },
                },
            },
        });

        expect(rawRecord.meta).toEqual(expect.objectContaining({
            modelSelectionV1: {
                v: 1,
                updatedAt: 20,
                ref: {
                    agentTargetKey: 'agent:happier.agent.opencode/opencode',
                    providerConnectionId: 'pc_openrouter',
                    modelId: 'default',
                },
            },
        }));
        expect(rawRecord.meta).not.toHaveProperty('model');
    });

    it('dual-writes a native selection for current and released readers', async () => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');

        const rawRecord = buildOutgoingUserTextRecord({
            text: 'continue',
            agentId: 'codex',
            modelMode: 'gpt-5.5',
            permissionMode: 'default',
            settings: {},
            session: {
                id: 'session-native-model',
                modelMode: 'gpt-5.5',
                modelModeUpdatedAt: 20,
                metadata: {
                    flavor: 'codex',
                    modelSelectionIntentV1: {
                        v: 1,
                        updatedAt: 20,
                        selection: {
                            agentTargetKey: 'agent:happier.agent.codex/codex',
                            providerConnectionId: null,
                            modelId: 'gpt-5.5',
                        },
                    },
                },
            },
        });

        expect(rawRecord.meta).toEqual(expect.objectContaining({
            model: 'gpt-5.5',
            modelSelectionV1: {
                v: 1,
                updatedAt: 20,
                ref: {
                    agentTargetKey: 'agent:happier.agent.codex/codex',
                    providerConnectionId: null,
                    modelId: 'gpt-5.5',
                },
            },
        }));
    });

    it('stamps Voice admission after stripping caller-controlled protected metadata', async () => {
        const { buildOutgoingUserTextRecord } = await import('./outgoingUserMessage');

        const rawRecord = buildOutgoingUserTextRecord({
            text: 'send this to the coding session',
            agentId: null,
            permissionMode: 'default',
            settings: {},
            session: null,
            metaOverrides: {
                happierProvenanceV1: { v: 1, kind: 'cli' },
                happierInputRequestV1: {
                    v: 1,
                    producer: 'cli',
                    caller: { kind: 'host' },
                    permission: {},
                },
                happierInputAuthorityV1: {
                    v: 1,
                    producer: 'cli',
                    caller: { kind: 'host' },
                    permission: {
                        admittedPermissionCeiling: 'read',
                    },
                },
            },
            hostAdmissionOrigin: 'voice',
        });

        expect(rawRecord.meta).toEqual(expect.objectContaining({
            happierProvenanceV1: { v: 1, kind: 'voice' },
            happierInputRequestV1: {
                v: 1,
                producer: 'voiceInput',
                caller: { kind: 'host' },
                permission: {},
            },
        }));
        expect(rawRecord.meta).not.toHaveProperty('happierInputAuthorityV1');
    });
});
