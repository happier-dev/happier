import { describe, expect, it } from 'vitest';
import { SessionModelSelectionIntentV1Schema } from '@happier-dev/protocol/providers/selection/v1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';

import type { Metadata } from '@happier-dev/session-core/state';
import { createOperationAccountIdentitySource } from '../api/account/operationAccountCurrentness';
import { writeUiSessionStateField } from './engine';

function buildMetadata(overrides: Partial<Metadata> = {}): Metadata {
    return {
        path: '/tmp',
        host: 'h',
        ...overrides,
    };
}

describe('writeUiSessionStateField', () => {
    it('attaches and detaches an approval profile reference through the registered metadata owner', async () => {
        let metadata = buildMetadata({ work: { memoryEnabled: true } });
        const write = (approvalProfileId: string | null, revision: number) => writeUiSessionStateField({
            sessionId: 's1', fieldId: 'intent.approvalProfileId', value: approvalProfileId,
            expectedMetadataRevision: revision, metadataReason: 'ui-profile',
            updateSessionMetadataWithRetry: async (_id, updater) => {
                metadata = updater(metadata, 7);
                return { version: 8 };
            },
        });
        expect(await write('custom:deploy', 7)).toMatchObject({ ok: true, version: 8 });
        expect(metadata).toMatchObject({ approvalProfileId: 'custom:deploy', work: { memoryEnabled: true } });
        const attached = metadata;
        expect(await write('builtin:full-trust', 6)).toEqual({ ok: false, reason: 'conflict' });
        expect(metadata).toBe(attached);
        expect(await write(null, 7)).toMatchObject({ ok: true });
        expect(metadata.approvalProfileId).toBeNull();
        expect(metadata.work).toEqual({ memoryEnabled: true });
    });

    it('sets and clears a source-bound explanatory reason without changing runtime state', async () => {
        let metadata = buildMetadata({ work: { memoryEnabled: true }, runtimeActivityState: 'active' });
        const runtimeActivityState = metadata.runtimeActivityState;
        const writes: string[] = [];
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            sessionStateFieldSet: async write => {
                const result = await writeUiSessionStateField({
                    sessionId: write.sessionId, fieldId: write.fieldId, value: write.value,
                    metadataReason: 'reason-action',
                    updateSessionMetadataWithRetry: async (id, updater) => {
                        writes.push(id);
                        metadata = updater(metadata);
                        return { version: 5 };
                    },
                });
                return result.ok ? { ...result, sessionId: write.sessionId, reason: write.value } : result;
            },
        }));
        const context = { surface: 'agent' as const, defaultSessionId: 'other',
            actionCaller: { kind: 'session' as const, sessionId: 'worker', starterDepth: 0, turnDepth: 0 } };
        expect(await executor.execute('session.status.set_reason', { reason: 'Waiting for the local build' }, context))
            .toMatchObject({ ok: true, result: { ok: true, version: 5 } });
        expect(metadata.work).toMatchObject({ memoryEnabled: true, statusReason: 'Waiting for the local build' });
        expect(metadata).not.toHaveProperty('sessionWorkStateV1');
        expect(metadata.runtimeActivityState).toBe(runtimeActivityState);
        expect(await executor.execute('session.status.set_reason', { reason: 'Done', sessionId: 'other' }, context))
            .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        expect(writes).toEqual(['worker']);
        expect(await executor.execute('session.status.set_reason', { reason: null },
            { surface: 'ui', authority: 'present_user', defaultSessionId: 'worker' })).toMatchObject({ ok: true });
        expect(metadata.work).toEqual({ memoryEnabled: true, statusReasonSetAt: expect.any(Number) });
    });
    it('applies registered Bot and view Actions through real bindings to Account persistence', async () => {
        let metadata = buildMetadata({ summary: { text: 'Keep', updatedAt: 1 },
            work: { sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Keep' }, viewPreferences: { toolCalls: 'shown' } } });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            sessionStateFieldSet: write => writeUiSessionStateField({
                sessionId: write.sessionId, fieldId: write.fieldId,
                value: write.fieldId === 'display.title' ? { title: String(write.value) } : write.value,
                metadataReason: 'registered-field-action',
                // The persistence transport is the only replaced boundary.
                updateSessionMetadataWithRetry: async (_id, updater) => {
                    metadata = updater(metadata);
                    return { version: 5 };
                },
            }),
        }));
        expect(await executor.execute('session.title.set', { sessionId: 's1', title: 'Renamed' }, { surface: 'cli' }))
            .toMatchObject({ ok: true, result: { ok: true, version: 5 } });
        expect(metadata.summary?.text).toBe('Renamed');
        expect(await executor.execute('session.bot.set', { sessionId: 's1', bot: { kind: 'bot' } }, { surface: 'cli' }))
            .toMatchObject({ ok: true, result: { ok: true, version: 5 } });
        expect(metadata).toMatchObject({ bot: { kind: 'bot' }, work: { memoryEnabled: false, viewPreferences: { toolCalls: 'shown' } } });
        expect(await executor.execute('session.view.toolCalls.set', { sessionId: 's1', toolCalls: 'hidden' },
            { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
        expect(await executor.execute('session.bot.set', { sessionId: 's1', bot: null }, { surface: 'cli' })).toMatchObject({ ok: true });
        expect(metadata).not.toHaveProperty('bot');
        expect(metadata.work).toMatchObject({ viewPreferences: { toolCalls: 'hidden' } });
        expect(await executor.execute('session.view.toolCalls.set', { sessionId: 's1', toolCalls: null },
            { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
        expect(metadata.work).not.toHaveProperty('viewPreferences.toolCalls');
        expect(metadata.work).toMatchObject({ sessionRolesV1: { notes: 'Keep' } });
        expect(metadata.summary?.text).toBe('Renamed');
    });
    it('refuses a Bot inverse when refreshed metadata no longer contains the accepted marker', async () => {
        const changed = buildMetadata({ work: { viewPreferences: { toolCalls: 'shown' } } });
        let persisted = changed;
        const result = await writeUiSessionStateField({ sessionId: 's1', fieldId: 'display.bot', value: null,
            metadataReason: 'ui-bot-undo', expectedValue: { kind: 'bot' },
            updateSessionMetadataWithRetry: async (_id, updater) => {
                persisted = updater(changed);
                return { version: 10 };
            } });
        expect(result).toEqual({ ok: false, reason: 'conflict' });
        expect(persisted).toBe(changed);
    });
    it('persists and clears only the tool visibility override through Account metadata without a runtime facet', async () => {
        let metadata = buildMetadata({ summary: { text: 'Name', updatedAt: 12 },
            work: { sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Keep' } } });
        const updateSessionMetadataWithRetry = async (_id: string, updater: (value: Metadata) => Metadata) => {
            metadata = updater(metadata);
            return { version: 9 };
        };
        for (const value of ['shown', 'grouped', 'hidden', null] as const) {
            expect(await writeUiSessionStateField({ sessionId: 's1', fieldId: 'view.transcriptToolCalls', value,
                metadataReason: 'ui-tool-visibility', updateSessionMetadataWithRetry })).toEqual({ ok: true, version: 9 });
            if (value === null) expect(metadata.work).not.toHaveProperty('viewPreferences.toolCalls');
            else expect(metadata.work).toMatchObject({ viewPreferences: { toolCalls: value } });
            expect(metadata.work).toMatchObject({ sessionRolesV1: { notes: 'Keep' } });
            expect(metadata.summary).toEqual({ text: 'Name', updatedAt: 12 });
        }
    });
    it('persists Bot promotion and demotion through the Account metadata port without a runtime facet', async () => {
        let metadata = buildMetadata({ summary: { text: 'Name', updatedAt: 12 } });
        const updateSessionMetadataWithRetry = async (_sessionId: string, updater: (value: Metadata) => Metadata) => {
            metadata = updater(metadata);
            return { version: 9 };
        };
        expect(await writeUiSessionStateField({ sessionId: 's1', fieldId: 'display.bot', value: { kind: 'bot' },
            metadataReason: 'ui-bot', updateSessionMetadataWithRetry })).toEqual({ ok: true, version: 9 });
        expect(metadata).toMatchObject({ bot: { kind: 'bot' }, summary: { text: 'Name', updatedAt: 12 } });
        expect(await writeUiSessionStateField({ sessionId: 's1', fieldId: 'display.bot', value: null,
            metadataReason: 'ui-bot', updateSessionMetadataWithRetry })).toEqual({ ok: true, version: 9 });
        expect(metadata).not.toHaveProperty('bot');
        expect(metadata.summary).toEqual({ text: 'Name', updatedAt: 12 });
    });
    it('routes UI writes through the session-state engine metadata port', async () => {
        const updates: Metadata[] = [];

        const result = await writeUiSessionStateField({
            sessionId: 's1',
            fieldId: 'intent.model',
            value: SessionModelSelectionIntentV1Schema.parse({
                v: 1,
                updatedAt: 12,
                selection: {
                    agentTargetKey: 'agent:happier.agent.gemini/gemini',
                    providerConnectionId: null,
                    modelId: 'gemini-2.5-pro',
                },
            }),
            metadataReason: 'ui-model-override',
            updateSessionMetadataWithRetry: async (_sessionId, updater) => {
                updates.push(updater(buildMetadata()));
                return { version: 7 };
            },
        });

        expect(result).toEqual({ ok: true, version: 7 });
        expect(updates).toEqual([
            expect.objectContaining({
                modelSelectionIntentV1: {
                    v: 1,
                    updatedAt: 12,
                    selection: {
                        agentTargetKey: 'agent:happier.agent.gemini/gemini',
                        providerConnectionId: null,
                        modelId: 'gemini-2.5-pro',
                    },
                },
            }),
        ]);
    });

    it('lets the UI title publisher preserve explicit title timestamps through the engine port', async () => {
        const updates: Metadata[] = [];

        const result = await writeUiSessionStateField({
            sessionId: 's1',
            fieldId: 'display.title',
            value: { title: 'Published title', updatedAt: 13 },
            metadataReason: 'ui-display-title',
            updateSessionMetadataWithRetry: async (_sessionId, updater) => {
                updates.push(updater(buildMetadata()));
                return { version: 8 };
            },
            metadataPostprocess: (metadata) => ({
                ...metadata,
                voiceScope: { kind: 'voice_home' },
            }),
        });

        expect(result).toEqual({ ok: true, version: 8 });
        expect(updates).toEqual([
            expect.objectContaining({
                summary: {
                    text: 'Published title',
                    updatedAt: 13,
                },
                voiceScope: { kind: 'voice_home' },
            }),
        ]);
    });

    it('maps UI metadata authorization failures to forbidden', async () => {
        const result = await writeUiSessionStateField({
            sessionId: 's1',
            fieldId: 'display.title',
            value: { title: 'Published title', updatedAt: 13 },
            metadataReason: 'ui-display-title',
            updateSessionMetadataWithRetry: async () => {
                throw new Error('not authenticated');
            },
        });

        expect(result).toEqual({ ok: false, reason: 'forbidden' });
    });

    it.each(['metadata_privacy_upgrade_required', 'account_encryption_currentness_changed'] as const)(
        'preserves the %s refusal when renaming a session', async code => {
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({
                sessionStateFieldSet: async write => {
                    const result = await writeUiSessionStateField({
                        sessionId: write.sessionId, fieldId: write.fieldId,
                        value: { title: String(write.value) }, metadataReason: 'ui-display-title',
                        updateSessionMetadataWithRetry: async () => {
                            if (code === 'metadata_privacy_upgrade_required') {
                                throw Object.assign(new Error('Private metadata transport details'), { code });
                            }
                            const identity = createOperationAccountIdentitySource({
                                credentials: { token: 'test-token' },
                                request: async () => Response.error(),
                            });
                            identity.dispose();
                            identity.assertCurrent();
                            return { version: 1 };
                        },
                    });
                    return result.ok ? result : { ok: false, errorCode: result.reason, error: result.reason };
                },
            }));

            expect(await executor.execute('session.title.set', { sessionId: 's1', title: 'Renamed' },
                { surface: 'ui', authority: 'present_user' })).toMatchObject({
                ok: false, errorCode: code, error: code, failureCause: { errorCode: code },
            });
        },
    );

    it('maps canonical forbidden ACK failures to forbidden', async () => {
        const result = await writeUiSessionStateField({
            sessionId: 's1',
            fieldId: 'display.title',
            value: { title: 'Published title', updatedAt: 13 },
            metadataReason: 'ui-display-title',
            updateSessionMetadataWithRetry: async () => {
                throw Object.assign(new Error('Forbidden session metadata update'), {
                    code: 'forbidden' as const,
                });
            },
        });

        expect(result).toEqual({ ok: false, reason: 'forbidden' });
    });

});
