import { reviewReviewersForEngineIdsV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { describe, expect, it } from 'vitest';
import { projectMachineAgent, projectMachineAgentForCredential, reconcileMachineAgents, resolveMachineAgentSignIn } from './machineAgentModel';
import type { MachineAgent } from './machineAgentTypes';
import { SessionModelRefSchema, type SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { resolveReviewWalkthroughPlan } from '@/sync/domains/reviews/reviewWalkthroughPlan';

describe('machine agent projection', () => {
    it.each(['account_provider_connection', 'team_resource'] as const)('defers unread %s model authentication to route admission', source => {
        const agent = projectMachineAgent({ agentId: 'codex', title: 'Codex', checking: false, stale: false, job: null,
            connectedServices: [], facts: { agentId: 'codex', title: 'Codex', installed: true, version: '1', latestVersion: null,
                update: { supported: false, command: null }, signIn: { status: 'signedOut', loginSupport: 'login_terminal' },
                platform: { supported: true }, install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [] } });
        const ref = SessionModelRefSchema.parse(source === 'account_provider_connection'
            ? { source, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model-a', providerConnectionId: 'pc_work' }
            : { source, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model-a',
                teamId: 'team-a', resourceId: 'resource-a', expectedResourceRevision: 0, deliveryMode: 'brokered' });
        const native: SessionModelRef = {
            source: 'native', agentTargetKey: ref.agentTargetKey, modelId: ref.modelId,
        };
        expect(projectMachineAgentForCredential({ ...agent, signIn: { ...agent.signIn,
            native: { status: 'signedIn', loginSupport: 'login_terminal' } } }, { credentialBindings: null, modelRef: native })?.state).toBe('ready');
        expect(projectMachineAgentForCredential(agent, { credentialBindings: null, modelRef: native })?.state).toBe('needsSignIn');
        expect(projectMachineAgentForCredential(agent, { credentialBindings: null, modelRef: ref })?.state).toBe('unknown');
        expect(projectMachineAgentForCredential({ ...agent, installed: false }, { credentialBindings: null, modelRef: ref })?.state).toBe('notInstalled');
        expect(projectMachineAgentForCredential({ ...agent, platform: { supported: false, reason: 'arch' } },
            { credentialBindings: null, modelRef: ref })?.state).toBe('unsupported');
    });
    it('distinguishes an unread Team credential catalog from a known missing selected resource', () => {
        const serviceId = 'happier.agent.codex/openai-codex';
        const agent = projectMachineAgent({ agentId: 'codex', title: 'Codex', checking: false, stale: false, job: null,
            connectedServices: [{ serviceId, title: 'Codex', connected: false, healthy: false, profileLabel: null, profiles: [] }],
            facts: { agentId: 'codex', title: 'Codex', installed: true, version: '1', latestVersion: null,
                update: { supported: false, command: null }, signIn: { status: 'signedOut', loginSupport: 'login_terminal' },
                platform: { supported: true }, install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [] } });
        const credentialBindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
            [serviceId]: { source: 'team_resource', resourceId: 'resource-a', deliveryMode: 'brokered' },
        } };
        expect(projectMachineAgentForCredential(agent, { credentialBindings, teamCredentialResources: [] })?.state).toBe('needsSignIn');
        expect(projectMachineAgentForCredential(agent, { credentialBindings })?.state).toBe('unknown');
    });
    it('retains published installation without inventing probe or authentication readiness across credential projections', () => {
        const agent = projectMachineAgent({ agentId: 'claude', title: 'Claude', facts: null, installed: true,
            checking: false, stale: false, connectedServices: [], job: null });
        const selection = { credentialBindings: null };
        for (const projected of [agent, projectMachineAgentForCredential(agent, selection),
            projectMachineAgentForCredential(projectMachineAgentForCredential(agent, selection), selection)]) {
            expect(projected).toMatchObject({ installed: true, state: 'unknown', signIn: { status: 'unknown' } });
            expect(projected?.signIn.native).toBeUndefined();
        }
    });
    it.each([false, undefined])('admits no-login native authentication (required=%s) without relaxing selected credentials or missing facts', required => {
        const serviceId = 'acme.agent/account';
        const signIn = { status: 'unknown' as const, loginSupport: 'unsupported' as const, required };
        const facts = { agentId: 'acme.agent', title: 'Local helper', installed: true, version: null, latestVersion: null,
            update: { supported: false, command: null }, signIn, platform: { supported: true as const },
            install: { available: false, mode: 'none' as const, sizeBytes: null, guideUrl: null }, dependencies: [] };
        const input = { agentId: facts.agentId, title: facts.title, checking: false, stale: false, job: null,
            connectedServices: [], facts };
        const agent = projectMachineAgent(input);
        expect(projectMachineAgentForCredential(agent, { credentialBindings: null })).toMatchObject({ state: 'ready',
            signIn: { status: 'unknown', via: null, nativeLogin: 'unsupported', native: signIn } });
        expect(projectMachineAgentForCredential(projectMachineAgent({ ...input,
            facts: { ...facts, signIn: { status: 'unknown', loginSupport: 'unsupported' } },
        }), { credentialBindings: null })?.state).toBe('ready');
        expect(projectMachineAgentForCredential(projectMachineAgent({ ...input,
            facts: { ...facts, signIn: { ...signIn, required: true } },
        }), { credentialBindings: null })?.state).toBe('unknown');
        const credentialBindings = { v: 2 as const, bindingsByServiceId: { [serviceId]: {
            source: 'connected' as const, selection: 'profile' as const, profileId: 'expired',
        } } };
        expect(projectMachineAgentForCredential(agent, { credentialBindings })?.state).toBe('unknown');
        const withAccount = projectMachineAgent({ ...input, connectedServices: [{ serviceId, title: 'Account',
            connected: true, healthy: false, profileLabel: 'Expired', profiles: [
                { profileId: 'expired', healthy: false, profileLabel: 'Expired' },
            ] }] });
        const native = projectMachineAgentForCredential(withAccount, { credentialBindings: null });
        expect(native?.state).toBe('ready');
        expect(projectMachineAgentForCredential(withAccount, { credentialBindings: null,
            credentialBindingsReady: false })?.state).toBe('unknown');
        expect(projectMachineAgentForCredential(withAccount, { credentialBindings: { v: 2,
            bindingsByServiceId: { [serviceId]: { source: 'native' } } } })?.state).toBe('ready');
        expect(resolveReviewWalkthroughPlan({ engines: [{ engineId: 'local-review', label: 'Local review',
            enabled: true, structuredNarration: true }], reviewers: reviewReviewersForEngineIdsV1(['local-review']),
            walkthrough: false, narratorEngineId: null })).toMatchObject({ canStart: true, blocked: null });
        expect(projectMachineAgentForCredential(withAccount, { credentialBindings })?.state).toBe('needsSignIn');
        expect(projectMachineAgentForCredential(agent, { credentialBindings: null, providerRoute: {
            ready: false, suppressedConnectedServiceIds: [],
        } })?.state).toBe('unknown');
        expect(projectMachineAgentForCredential(projectMachineAgent({ ...input, facts: null }), { credentialBindings: null })?.state).toBe('unknown');
        expect(projectMachineAgentForCredential({ ...agent, installed: false }, { credentialBindings: null })?.state).toBe('notInstalled');
        expect(projectMachineAgent({ ...input, facts: { ...facts, signIn: { ...signIn, status: 'signedOut' } } }).state).toBe('ready');
    });
    it('uses only an admitted Provider route to suppress its replaced native authentication', () => {
        const serviceId = 'happier.agent.claude/claude-subscription';
        const agent = projectMachineAgent({ agentId: 'claude', title: 'Claude', checking: false, stale: false, job: null,
            connectedServices: [{ serviceId, title: 'Claude subscription', connected: false, healthy: false, profileLabel: null, profiles: [] }],
            facts: { agentId: 'claude', title: 'Claude', installed: true, version: '1', latestVersion: '1', update: { supported: false, command: null },
                signIn: { status: 'signedOut', loginSupport: 'login_terminal' }, platform: { supported: true },
                install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [] } });
        const providerRoute = { ready: true, suppressedConnectedServiceIds: ['claude-subscription', 'anthropic'] };
        const selection = { credentialBindings: null, providerRoute };
        expect(projectMachineAgentForCredential(agent, selection)).toMatchObject({ state: 'ready', signIn: { status: 'signedOut' } });
        expect(projectMachineAgentForCredential({ ...agent, signIn: { ...agent.signIn, connectedServices: [] } }, {
            credentialBindings: null,
            providerRoute: { ...providerRoute, acceptedConnectedServiceIds: [serviceId] },
        })).toMatchObject({ state: 'ready', signIn: { status: 'signedOut' } });
        expect(projectMachineAgentForCredential({ ...agent, signIn: { ...agent.signIn,
            native: { status: 'unknown', loginSupport: 'login_terminal' }, status: 'unknown' } }, selection)?.state).toBe('ready');
        expect(projectMachineAgentForCredential(agent, { ...selection, credentialBindings: { v: 2, bindingsByServiceId: {
            [serviceId]: { source: 'connected', selection: 'profile', profileId: 'expired' },
        } } })?.state).toBe('ready');
        expect(projectMachineAgentForCredential(agent, { ...selection, credentialBindings: { v: 2, bindingsByServiceId: {
            'acme.agent/anthropic': { source: 'connected', selection: 'profile', profileId: 'missing' },
        } } })?.state).toBe('unknown');
        // Account inventory may retain services from a different Agent. The exact
        // selected route's declaration, not those rows, owns native auth replacement.
        const inventoryWithOtherService = { ...agent, signIn: { ...agent.signIn, connectedServices: [
            ...agent.signIn.connectedServices, { serviceId: 'happier.agent.muse/muse-account', title: 'Muse',
                connected: false, healthy: false, profileLabel: null, profiles: [] },
        ] } };
        expect(projectMachineAgentForCredential({ ...agent, signIn: { ...agent.signIn,
            native: { status: 'signedIn', loginSupport: 'login_terminal' }, status: 'signedIn' } },
            { credentialBindings: null })?.state).toBe('ready');
        expect(projectMachineAgentForCredential(inventoryWithOtherService, { ...selection,
            providerRoute: { ...providerRoute, acceptedConnectedServiceIds: [serviceId] },
        })?.state).toBe('ready');
        // Claude also accepts the optional Kimi upstream. An unselected alternative
        // does not restore native vendor sign-in after its selected Provider route is admitted.
        expect(projectMachineAgentForCredential(agent, { ...selection, providerRoute: { ...providerRoute,
            acceptedConnectedServiceIds: [serviceId, 'happier.agent.claude/anthropic', 'happier.agent.kimi/kimi-code'],
        } })?.state).toBe('ready');
        expect(projectMachineAgentForCredential(agent, { credentialBindings: null })?.state).toBe('needsSignIn');
        expect(projectMachineAgentForCredential(agent, { ...selection, providerRoute: { ...providerRoute, ready: false } })?.state).toBe('unknown');
        expect(projectMachineAgentForCredential(agent, { ...selection, providerRoute: { ...providerRoute, suppressedConnectedServiceIds: [] } })?.state).toBe('needsSignIn');
        expect(projectMachineAgentForCredential({ ...agent, stale: true }, selection)?.stale).toBe(true);
        expect(projectMachineAgentForCredential({ ...agent, installed: false, state: 'notInstalled' }, selection)?.state).toBe('notInstalled');
        expect(projectMachineAgentForCredential({ ...agent, platform: { supported: false, reason: 'arch' } }, selection)?.state).toBe('unsupported');
        const withOtherAccount = { ...agent, signIn: { ...agent.signIn, connectedServices: [
            ...agent.signIn.connectedServices, { serviceId: 'acme.agent/anthropic', title: 'Other account', connected: false,
                healthy: false, profileLabel: null, profiles: [] },
        ] } };
        expect(projectMachineAgentForCredential(withOtherAccount, selection)?.state).toBe('ready');
        expect(projectMachineAgentForCredential(withOtherAccount, { ...selection, credentialBindings: { v: 2, bindingsByServiceId: {
            'acme.agent/anthropic': { source: 'connected', selection: 'profile', profileId: 'missing' },
        } } })?.state).toBe('needsSignIn');
    });
    it('admits a selected healthy account or pool without native CLI sign-in proof', () => {
        const serviceId = 'happier.agent.claude/claude-account';
        const agent: MachineAgent = {
            agentId: 'claude', title: 'Claude', installed: true, state: 'ready', stale: false,
            version: null, latestVersion: null, update: null, job: null, dependencies: [],
            platform: { supported: true },
            install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null, requiresVendorConsent: false },
            signIn: resolveMachineAgentSignIn({
                native: { status: 'unknown', loginSupport: 'status_only' },
                connectedServices: [{ serviceId, title: 'Claude subscription', connected: true, healthy: true,
                    profileLabel: 'Work', profiles: [{ profileId: 'work', healthy: true, profileLabel: 'Work' }] }],
            }),
        };
        const project = (binding: { source: 'connected'; selection: 'profile'; profileId: string }
            | { source: 'connected'; selection: 'group'; groupId: string }) => projectMachineAgentForCredential(agent, {
            credentialBindings: { v: 2, bindingsByServiceId: { [serviceId]: binding } },
            groupOptionsByServiceId: { [serviceId]: [{ groupId: 'pool', label: 'Pool', activeProfileId: 'work',
                memberProfileIds: ['work'], generation: 1, enabledMemberCount: 1, autoSwitch: false, status: 'ready' }] },
        });
        for (const selected of [
            project({ source: 'connected', selection: 'profile', profileId: 'work' }),
            project({ source: 'connected', selection: 'group', groupId: 'pool' }),
        ]) {
            expect(selected).toMatchObject({ state: 'ready', signIn: { status: 'signedIn', via: { kind: 'connected', serviceId } } });
        }
        expect(project({ source: 'connected', selection: 'profile', profileId: 'missing' })?.state).toBe('needsSignIn');
        expect(projectMachineAgentForCredential(agent, { credentialBindings: null })?.state).toBe('unknown');
        expect(projectMachineAgentForCredential({ ...agent, installed: false, state: 'notInstalled' }, {
            credentialBindings: { v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId: 'work' } } },
        })?.state).toBe('notInstalled');
    });
    it('a healthy accepted connected account satisfies sign-in when the native CLI is signed out', () => {
        const connectedServices = [{ serviceId: 'chatgpt', title: 'ChatGPT', connected: true, healthy: true, profileLabel: 'Work' }];
        expect(resolveMachineAgentSignIn({ native: { status: 'signedOut', loginSupport: 'login_terminal' }, connectedServices })).toMatchObject({
            status: 'signedIn', via: { kind: 'connected', serviceId: 'chatgpt', title: 'ChatGPT', profileLabel: 'Work' },
        });
        expect(resolveMachineAgentSignIn({ native: { status: 'signedOut', loginSupport: 'login_terminal' }, connectedServices: [{ ...connectedServices[0], healthy: false }] }).status).toBe('signedOut');
    });
    it('preserves individual agent references and suppresses a no-op list update', () => {
        const initial = ['claude', 'codex'].map((agentId) => projectMachineAgent({ agentId, title: agentId, facts: null, checking: true, stale: false, connectedServices: [], job: null }));
        const same = initial.map((agent) => ({ ...agent }));
        expect(reconcileMachineAgents(initial, same)).toBe(initial);
        const changed = reconcileMachineAgents(initial, [same[0], { ...same[1], stale: true }]);
        expect(changed[0]).toBe(initial[0]);
        expect(changed[1]).not.toBe(initial[1]);
    });
    it('does not infer native authentication when a selected connected service has not been projected', () => {
        expect(resolveMachineAgentSignIn({ native: { status: 'signedIn', loginSupport: 'status_only' },
            connectedServices: [], credentialBindings: { v: 2, bindingsByServiceId: {
                'acme.agent/account': { source: 'connected', selection: 'profile', profileId: 'work' },
            } },
        })).toMatchObject({ status: 'unknown', via: null });
    });
    it('uses only the launch credential while retaining aggregate connected availability', () => {
        const connectedServices = [{ serviceId: 'acme.agent/account', title: 'Account', connected: true, healthy: true, profileLabel: 'Work',
            profiles: [{ profileId: 'work', healthy: true, profileLabel: 'Work' }, { profileId: 'expired', healthy: false, profileLabel: 'Expired' }] }];
        const native = { status: 'signedOut' as const, loginSupport: 'login_terminal' as const };
        expect(resolveMachineAgentSignIn({ native, connectedServices }).status).toBe('signedIn');
        expect(resolveMachineAgentSignIn({ native, connectedServices, credentialBindings: null }).status).toBe('signedOut');
        expect(resolveMachineAgentSignIn({ native: { ...native, status: 'signedIn' }, connectedServices, credentialBindings: null }).via).toMatchObject({ kind: 'native' });
        const binding = (profileId: string) => ({ v: 2 as const, bindingsByServiceId: {
            'acme.agent/account': { source: 'connected' as const, selection: 'profile' as const, profileId },
        } });
        expect(resolveMachineAgentSignIn({ native, connectedServices, credentialBindings: binding('work') }).status).toBe('signedIn');
        expect(resolveMachineAgentSignIn({ native: { ...native, status: 'signedIn' }, connectedServices, credentialBindings: binding('expired') }).status).toBe('signedOut');
        expect(resolveMachineAgentSignIn({ native, connectedServices: [], credentialBindings: null }).status).toBe('signedOut');
        const groupBinding = { v: 2 as const, bindingsByServiceId: { 'acme.agent/account': {
            source: 'connected' as const, selection: 'group' as const, groupId: 'team',
        } } };
        const group = { groupId: 'team', label: 'Team', activeProfileId: 'expired', memberProfileIds: ['work', 'expired'],
            generation: 1, enabledMemberCount: 2, autoSwitch: false, status: 'ready' as const };
        expect(resolveMachineAgentSignIn({ native, connectedServices, credentialBindings: groupBinding,
            groupOptionsByServiceId: { 'acme.agent/account': [group] } }).status).toBe('signedOut');
        expect(resolveMachineAgentSignIn({ native, connectedServices, credentialBindings: groupBinding,
            groupOptionsByServiceId: { 'acme.agent/account': [{ ...group, activeProfileId: 'work' }] } }).status).toBe('signedIn');
    });
});
