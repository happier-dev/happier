import { vi } from 'vitest';
import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
    AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1, SOCIAL_SCHEDULED_POST_ACTION_V1, parsePluginHostActionInvocation,
    type ActionExecutionOptions, type PluginAccountActionContext, type PluginActionInputById, type PluginInvocableActionId,
} from '@happier-dev/plugin-sdk/actions';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

import { SOCIAL_ACTIONS } from './actionIds.js';
import * as social from './manifest.js';
import { scheduledPosts } from './postRecords.js';

export const account = { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'alice' };
export const project = { machineId: 'machine-1', directory: '/repo' };
export const photo = { path: 'media/photo.png', sha256: '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81' };
export const scheduledCause = { kind: 'trigger', triggerKind: 'schedule', triggerId: 'schedule-trigger', triggerRevision: 0,
    occurredAt: 2000, occurrenceKey: 'A'.repeat(43), evidence: { scheduledFor: 2000 } } as const;

// The fixture dispatches Account Actions and simulates their Computer hops through the same host services.
type SocialActionFixtureContext = Omit<PluginInvocationContext & PluginAccountActionContext, 'ui'>;
type SocialPostActionId = typeof SOCIAL_SCHEDULED_POST_ACTION_V1[keyof typeof SOCIAL_SCHEDULED_POST_ACTION_V1];
const socialPostActionIds = Object.values(SOCIAL_SCHEDULED_POST_ACTION_V1);

function isSocialPostActionId(id: string): id is SocialPostActionId {
    return socialPostActionIds.some(actionId => actionId === id);
}

function parseActionInput<Id extends PluginInvocableActionId>(id: Id, raw: unknown): PluginActionInputById[Id] {
    // The host parser selects the same Action ID's schema. Its dynamic return type unions all inputs.
    return parsePluginHostActionInvocation(id, raw).input as PluginActionInputById[Id];
}

export function harness(respond: (request: HttpRequest) => unknown = () => ({ data: { id: '1' } }),
    status: (request: HttpRequest) => number = () => 201) {
    const { collection: store } = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: social.manifest.id });
    const put = vi.fn(store.put);
    let exists = true;
    let requester = 'owner';
    const materialize = vi.fn(async () => ({
        kind: 'environment', env: { HAPPIER_SOCIAL_GRANT: JSON.stringify({
            token: 'test-token', scopes: [], identity: { id: 'alice', handle: 'alice', displayName: 'Alice', profileUrl: 'https://x.com/alice' },
        }) },
    }));
    const calls: HttpRequest[] = [];
    const cloudPosts = new Map<string, { value: ReturnType<typeof scheduledPosts.schema.parse>; revision: number }>();
    const automations = new Map<string, { automationId: string; revision: number; enabled: boolean; inputs: unknown;
        context: { inputs: unknown; inlineDefinition?: unknown; display?: unknown };
        triggers: { id: string; revision: number; [key: string]: unknown }[] }>();
    const workflows = new Map<string, string>();
    let bytes = Uint8Array.of(1, 2, 3);
    let artifactAvailable = false;
    let activeCloudRun = false;
    let admittedMachineRun: { automationId: string; state: 'running' | 'queued' | 'claimed' } | undefined;
    const artifactRevision = { headerVersion: 1, bodyVersion: 1 };
    const trigger = vi.fn(async (id: SocialPostActionId | typeof AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1 | 'workflow.trigger.add' | 'workflow.trigger.list' | 'workflow.run.list' | 'workflow.trigger.update' | 'workflow.trigger.run_now' | 'artifact.publish_from_file' | 'artifact.get' | 'artifact.create' | { pluginId: string; localId: string }, raw: unknown, _options?: ActionExecutionOptions): Promise<unknown> => {
        if (typeof id !== 'string') {
            if (id.localId === SOCIAL_ACTIONS.publish) return {
                kind: 'approval_request_created', artifactId: 'approved-draft', actionId: 'happier.social/actions/post-publish',
            };
            if (id.localId === SOCIAL_ACTIONS.metrics) return { status: 'available', asOf: Date.now(), counts: { likes: 0 } };
            throw new PluginError({ code: 'action_unavailable' });
        }
        if (isSocialPostActionId(id)) {
            if (id === SOCIAL_SCHEDULED_POST_ACTION_V1.list) {
                parseActionInput(id, raw);
                const rows = requester === 'owner' ? [...cloudPosts.values()] : [];
                _options?.cloudSocialPost?.openedPage?.({ rows });
                return { count: rows.length };
            }
            const input = parseActionInput(id, raw);
            const { scheduledPostId } = input;
            const current = requester === 'owner' ? cloudPosts.get(scheduledPostId) : undefined;
            if (id === SOCIAL_SCHEDULED_POST_ACTION_V1.get) {
                _options?.cloudSocialPost?.opened?.(current ?? null);
                return current ? { found: true, revision: current.revision } : { found: false };
            }
            if (id === SOCIAL_SCHEDULED_POST_ACTION_V1.create) {
                if (current) throw new PluginError({ code: 'plugin_collection_conflict' });
                const value = scheduledPosts.schema.parse(_options?.cloudSocialPost?.value);
                cloudPosts.set(scheduledPostId, { value, revision: 1 });
                return { scheduledPostId, revision: 1 };
            }
            if (!current) throw new PluginError({ code: 'scheduled_post_not_found' });
            if (!('expectedRevision' in input) || current.revision !== input.expectedRevision) {
                throw new PluginError({ code: 'plugin_collection_conflict' });
            }
            if (id === SOCIAL_SCHEDULED_POST_ACTION_V1.delete) {
                cloudPosts.delete(scheduledPostId);
                return { ok: true };
            }
            const value = scheduledPosts.schema.parse(_options?.cloudSocialPost?.value);
            if (activeCloudRun) throw new PluginError({ code: 'scheduled_post_active' });
            if (value.outcome !== null && current.value.outcome !== null) throw new PluginError({ code: 'scheduled_post_outcome_forbidden' });
            cloudPosts.set(scheduledPostId, { value, revision: current.revision + 1 });
            return { scheduledPostId, revision: current.revision + 1 };
        }
        if (id === 'artifact.create') {
            parseActionInput(id, raw);
            return { artifactId: 'learning-artifact' };
        }
        if (id === 'artifact.publish_from_file' || id === 'artifact.get') {
            if (!artifactAvailable) throw new PluginError({ code: 'action_unavailable' });
            if (id === 'artifact.publish_from_file') return { artifactId: 'artifact-1', revision: artifactRevision };
            const handoff = _options?.artifactBinaryTransfer?.scheduledMediaHandoff;
            handoff?.prepared({
                binding: { requesterAccountId: handoff.request.requesterAccountId, teamId: handoff.request.teamId,
                    scheduledPostId: handoff.request.scheduledPostId, scheduledAt: handoff.request.scheduledAt,
                    artifactId: 'artifact-1', revision: 1, blobId: 'blob-1', recipientKeyId: 'worker-key', provider: handoff.request.provider },
                keyEnvelope: 'sealed-key',
                bindingTag: 'bound',
            });
            return { artifact: { revision: artifactRevision, body: { sha256: photo.sha256 } } };
        }
        if (id === 'workflow.run.list') {
            const input = parseActionInput(id, raw);
            const runs = admittedMachineRun && input.automationId === admittedMachineRun.automationId
                && (!input.states || input.states.includes(admittedMachineRun.state)) ? [admittedMachineRun] : [];
            return { runs, nextCursor: null };
        }
        if (id === 'workflow.trigger.list') {
            const input = parseActionInput(id, raw);
            return { sets: [...automations.values()].filter(set => !('automationId' in input) || set.automationId === input.automationId) };
        }
        if (id === AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1) {
            const input = parseActionInput(id, raw);
            const fixtureTimes = input.preferredTimes.includes('09:00')
                ? ['2026-03-07T14:00:00Z', '2026-03-08T13:00:00Z']
                : ['2026-03-07T15:00:00Z', '2026-03-08T14:00:00Z'];
            return { status: 'ready', nextRunAt: fixtureTimes.map(time => Date.parse(time)).find(time => !input.occupied.includes(time)) };
        }
        if (id === 'workflow.trigger.update') {
            const input = parseActionInput(id, raw);
            const current = automations.get(input.automationId);
            if (!current || current.revision !== input.expectedRevision) throw new PluginError({ code: 'automation_revision_conflict' });
            const set = { ...current, revision: current.revision + 1, enabled: input.patch.enabled ?? current.enabled,
                context: input.patch.display === undefined ? current.context : { ...current.context, display: input.patch.display },
                triggers: current.triggers.map(item => item.id === input.triggerId
                    ? (() => {
                        const nextTrigger = input.patch.trigger;
                        const changed = nextTrigger !== undefined &&
                            (JSON.stringify(item.schedule) !== JSON.stringify(nextTrigger.kind === 'schedule' ? nextTrigger.schedule : undefined)
                                || (nextTrigger.kind === 'schedule' && nextTrigger.advanceRevision === true));
                        return { ...item, ...(nextTrigger ?? {}),
                            revision: item.revision + (changed || (input.patch.enabled !== undefined && input.patch.enabled !== item.enabled) ? 1 : 0),
                            enabled: input.patch.enabled ?? item.enabled };
                    })() : item) };
            automations.set(set.automationId, set);
            if (input.patch.enabled === false) activeCloudRun = false;
            return { set, triggerRevision: set.triggers.find(item => item.id === input.triggerId)?.revision };
        }
        if (id === 'workflow.trigger.run_now') {
            const input = parseActionInput(id, raw);
            return { run: { id: 'manual-run', automationId: input.automationId } };
        }
        const input = parseActionInput(id, raw);
        const workflow = input.workflow ?? (input.target?.kind === 'workflow' ? input.target.ref : undefined);
        const automationId = (workflow && workflows.get(workflow)) || 'automation-' + (automations.size + 1);
        if (workflow) workflows.set(workflow, automationId);
        const inputs = 'inputs' in input ? input.inputs : undefined;
        const context = { inputs, inlineDefinition: input.target?.kind === 'inline' ? input.target.definition : undefined,
            ...('display' in input ? { display: input.display } : {}) };
        const nextRunAt = input.trigger.kind === 'schedule' && input.trigger.schedule.kind === 'once'
            ? input.trigger.schedule.scheduledAt : null;
        const set = { automationId, revision: 1, enabled: true, inputs, context,
            ...('cloudGrowth' in input ? {} : { project: input.project }), triggers: [{ ...input.trigger, id: 'schedule-trigger', revision: 0, nextRunAt }] };
        automations.set(automationId, set);
        return { set };
    });
    const getBinding = vi.fn(async () => {
        if (requester !== 'owner') throw new PluginError({ code: 'connected_account_not_authorized' });
        return { purpose: 'social', service: account.service, account, target: { kind: 'account', displayName: 'Alice' } };
    });
    const collection = { ...store, put, get: vi.fn(store.get) };
    let actionCollection: typeof store = collection;
    const savedKv = new Map<string, { version: number; value: JsonValue }>();
    const kv = {
        get: vi.fn(async (key: string) => savedKv.get(key) ?? null),
        set: vi.fn(async (key: string, value: JsonValue, options: { expectedVersion: number | 'absent' }) => {
            const previous = savedKv.get(key);
            if ((previous?.version ?? 'absent') !== options.expectedVersion) throw new PluginError({ code: 'plugin_kv_conflict' });
            const version = (previous?.version ?? 0) + 1;
            savedKv.set(key, { version, value });
            return { version };
        }),
    };
    const services = {
        storage: { account: { collection: () => actionCollection, kv } },
        actions: { execute: trigger },
        connectedAccounts: { getBinding, materialize },
        fs: {
            async stat() {
                if (!exists) throw new PluginError({ code: 'plugin_fs_not_found' });
                return { kind: 'file', size: bytes.length };
            },
            async readFile() { return bytes; },
        },
        http: { async request(request: HttpRequest) {
            calls.push(request);
            const body = Buffer.from(JSON.stringify(await respond(request)));
            return { status: status(request), finalUrl: request.url, headers: {}, body };
        } },
    };
    function context(at: number, automated = false, triggerRevision: number = scheduledCause.triggerRevision,
        scheduledFor: number = scheduledCause.evidence.scheduledFor) {
        const invocation = {
            services: { ...services, actions: { execute: async (...args: Parameters<typeof trigger>): Promise<unknown> => {
                const [id, input, options] = args;
                if (typeof id !== 'string' && id.pluginId === social.manifest.id) {
                    const child = { ...invocation, surface: 'plugin' as const, signal: options?.signal ?? invocation.signal };
                    switch (id.localId) {
                        case SOCIAL_ACTIONS.scheduleOnComputer: {
                            const action = social.actions[SOCIAL_ACTIONS.scheduleOnComputer];
                            return action.run(action.inputSchema.parse(input), child);
                        }
                        case SOCIAL_ACTIONS.scheduledUpdateOnComputer: {
                            const action = social.actions[SOCIAL_ACTIONS.scheduledUpdateOnComputer];
                            return action.run(action.inputSchema.parse(input), child);
                        }
                        case SOCIAL_ACTIONS.publishOnComputer: {
                            const action = social.actions[SOCIAL_ACTIONS.publishOnComputer];
                            return action.run(action.inputSchema.parse(input), child);
                        }
                    }
                }
                return trigger(...args);
            } } }, surface: 'agent', agentCaller: true, chosenMachine: { machineId: project.machineId, installationId: 'installation' },
            requesterAccount: { accountId: requester }, invokedAtMs: at, signal: new AbortController().signal,
            ...(automated ? { caller: { kind: 'automationRun', automationId: 'automation-1', runId: 'run-1',
                cause: { ...scheduledCause, triggerRevision, evidence: { scheduledFor } } } } : {}),
        } as unknown as SocialActionFixtureContext;
        return invocation;
    }
    async function actionHost(contributors: Parameters<typeof createPluginTestkit>[0]['targetedContributionContributors'] = []) {
        return createPluginTestkit({ manifest: social.manifest, module: social.plugin,
            services: context(1000).services, targetedContributionContributors: contributors });
    }
    return { collection, store, kv, cloudPosts, trigger, calls, context, actionHost, getBinding, materialize, automations,
        reopenCollection: (reopened: typeof store) => { actionCollection = reopened; },
        removeFile: () => { exists = false; }, mutateFile: () => { bytes = Uint8Array.of(3, 2, 1); },
        restorePhoto: () => { bytes = Uint8Array.of(1, 2, 3); },
        enableArtifact: () => { artifactAvailable = true; },
        markCloudRunActive: () => { activeCloudRun = true; },
        markMachineRunAdmitted: (run: NonNullable<typeof admittedMachineRun>) => { admittedMachineRun = run; },
        changePerson: () => { requester = 'other'; } };
}

export async function schedulePost(fixture: ReturnType<typeof harness>, parts = [{ text: 'Ready to ship' }]) {
    return social.actions['post-schedule'].run({ account, project, parts, scheduledAt: 2000 }, fixture.context(1000));
}
