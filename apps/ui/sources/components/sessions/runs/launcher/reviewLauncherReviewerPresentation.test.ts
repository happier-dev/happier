import { expect, it } from 'vitest';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { ReviewReviewerSelectionV1Schema } from '@happier-dev/protocol/reviews/reviewStart';
import { TeamCredentialProviderModelSelectionV1Schema } from '@happier-dev/protocol/teams';
import { t } from '@/text';
import { presentReviewLauncherReviewer, resolveReviewLauncherRoleChoice, type ReviewLauncherInheritedModel } from './reviewLauncherReviewerPresentation';
import { resolveExecutionRunLauncherBackendChoices } from './resolveExecutionRunLauncherBackendChoices';

it('presents the account choice for an engine without a runner or selectable models', () => {
    const choices = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['coderabbit'], executionRunsBackends: {},
        reviewEngines: [{ engineId: 'coderabbit', value: 'agent:happier.review.coderabbit/coderabbit', label: 'CodeRabbit', enabled: true,
            available: true, capabilities: { structuredNarration: false } }] });
    const reviewer = { kind: 'engine' as const, engineId: 'coderabbit' };
    expect(presentReviewLauncherReviewer(reviewer, 0, [reviewer], choices[0]!).subtitle)
        .toBe(t('connectedServices.authModal.nativeAuthTitle'));
    const unbound = { ...reviewer, connectedServices: { v: 2 } };
    expect(presentReviewLauncherReviewer(unbound, 0, [unbound], choices[0]!).subtitle)
        .toBe(t('connectedServices.authModal.nativeAuthTitle'));
    const connected = { ...reviewer, connectedServices: { v: 2 as const, bindingsByServiceId: {
        'happier.review.coderabbit/coderabbit-account': { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' },
    } } };
    expect(presentReviewLauncherReviewer(connected, 0, [connected], choices[0]!).subtitle)
        .toBe(t('settings.connectedAccounts'));
    const team = { ...reviewer, connectedServices: { v: 2 as const, bindingsByServiceId: {
        'happier.review.coderabbit/coderabbit-account': { source: 'team_resource' as const, resourceId: 'team-coderabbit', deliveryMode: 'brokered' as const },
    } } };
    expect(presentReviewLauncherReviewer(team, 0, [team], choices[0]!).subtitle)
        .toBe(t('settings.connectedAccounts'));
});

it('offers the shipped Reviewer on an unrestricted Agent and prefers one that can block writes', () => {
    const [claude, codex] = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['claude', 'codex'],
        executionRunsBackends: {}, reviewEngines: (['claude', 'codex'] as const).map(id => ({
            engineId: id, value: `agent:happier.agent.${id}/${id}`, label: id, enabled: true, available: true,
            capabilities: { structuredNarration: false },
        })) });
    const claudeCatalog = claude!.agentCatalogEntry!;
    const capabilities = claudeCatalog.capabilities!;
    const { workspaceWrites: _workspaceWrites, ...sessions } = capabilities.sessions!;
    const unrestricted = { ...claude!, agentCatalogEntry: { ...claudeCatalog, capabilities: { sessions } } };
    const reviewer = { roleId: 'reviewer', name: 'Reviewer', purpose: '', workspaceWrites: 'deny' as const };

    expect(resolveReviewLauncherRoleChoice(reviewer, [unrestricted], null)).toBe(unrestricted);
    expect(resolveReviewLauncherRoleChoice(reviewer, [unrestricted, codex!], unrestricted.targetKey)).toBe(codex);
    expect(resolveReviewLauncherRoleChoice({ ...reviewer, roleId: 'my-reviewer' }, [unrestricted], null)).toBeNull();
    expect(resolveReviewLauncherRoleChoice({ ...reviewer, agentTargetKey: unrestricted.targetKey }, [unrestricted, codex!], null)).toBe(unrestricted);
});

it('names the unset runner model with the grid owner’s CLI settings choice', () => {
    const choices = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['codex'], executionRunsBackends: {},
        reviewEngines: [{ engineId: 'codex', value: 'agent:happier.agent.codex/codex', label: 'Codex', enabled: true,
            available: true, capabilities: { structuredNarration: false } }] });
    const reviewer = { kind: 'engine' as const, engineId: 'codex' };
    expect(presentReviewLauncherReviewer(reviewer, 0, [reviewer], choices[0]!).subtitle)
        .toBe(`Codex · ${t('agentInput.model.useCliSettings')}`);
    // A model the Agent's own list doesn't name reads as every Run label does, without its source prefix.
    const chosen = { ...reviewer, modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null,
        modelId: 'deepseek/deepseek-v4.1-flash' } };
    expect(presentReviewLauncherReviewer(chosen, 0, [chosen], choices[0]!).subtitle).toBe('Codex · deepseek-v4.1-flash');
});

it('names the model a reviewer takes from its Session, and says so when that model is unknown', () => {
    const [codex, claude] = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['codex', 'claude'], executionRunsBackends: {},
        reviewEngines: (['codex', 'claude'] as const).map(id => ({ engineId: id, value: `agent:happier.agent.${id}/${id}`, label: id, enabled: true,
            available: true, capabilities: { structuredNarration: false } })) });
    const agentTargetKey = 'agent:happier.agent.codex/codex';
    const shown = (choice: typeof codex, session: ReviewLauncherInheritedModel, own: object = {}) => {
        const reviewer = { kind: 'engine' as const, engineId: choice!.agentId, ...own };
        return presentReviewLauncherReviewer(reviewer, 0, [reviewer], choice!, session).subtitle.split(' · ')[1];
    };
    const ownDefault = t('agentInput.model.useCliSettings');
    const unknown = { agentTargetKey, selection: null, label: null };
    expect(shown(codex, unknown)).toBe(t('agentInput.agent.sameAsSession'));
    expect(shown(codex, unknown, { childSelection: 'agentDefault' })).toBe(ownDefault);
    expect(shown(claude, unknown)).toBe(ownDefault);
    // Another Agent takes a Provider's model from the Session, unless the Review starts its reviewers apart from it.
    const provider = { agentTargetKey, label: 'DeepSeek V4.1 Flash', selection: { agentTargetKey, modelId: 'deepseek/deepseek-v4.1-flash',
        providerConnectionId: ProviderConnectionIdSchema.parse('6a37defb-c9fd-46bd-8b59-5a341cf630a9') } };
    expect(shown(codex, provider)).toBe('DeepSeek V4.1 Flash');
    expect(shown(claude, provider)).toBe('DeepSeek V4.1 Flash');
    expect(shown(claude, { ...provider, rolesStartApart: true })).toBe(ownDefault);
    const native = { agentTargetKey, label: 'GPT-5.5', selection: { agentTargetKey, providerConnectionId: null, modelId: 'gpt-5.5' } };
    expect(shown(claude, native)).toBe(ownDefault);
    const team = { ...unknown, teamCredentialModel: TeamCredentialProviderModelSelectionV1Schema.parse({ kind: 'team_credential_provider_model',
        teamId: 'team', resourceId: 'resource', expectedResourceRevision: 0, deliveryMode: 'brokered', agentTargetKey, modelId: 'team-model' }) };
    expect(shown(codex, team)).toBe('team-model');
});

it('says the Machine sign-in is missing only while the reviewer starts on the engine’s own sign-in', () => {
    const [coderabbit, codex, runner] = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['coderabbit', 'codex'],
        executionRunsBackends: {}, reviewEngines: [
            { engineId: 'coderabbit', value: 'agent:happier.review.coderabbit/coderabbit', label: 'CodeRabbit', enabled: true,
                available: true, readiness: 'needsSignIn', capabilities: { structuredNarration: false } },
            { engineId: 'codex', value: 'agent:happier.agent.codex/codex', label: 'Codex', enabled: true,
                available: true, readiness: 'needsSignIn', capabilities: { structuredNarration: false } },
            { engineId: 'deepsec', value: 'agent:happier.review.deepsec/deepsec', label: 'DeepSec', enabled: true,
                available: true, readiness: 'needsSignIn', capabilities: { structuredNarration: false },
                runnerAgents: [{ agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                    providerProtocols: ['openai-responses'] }] },
        ] });
    const signIn = t('machineAgents.needsSignIn');
    const says = (reviewer: Parameters<typeof presentReviewLauncherReviewer>[0], choice: (typeof coderabbit), session?: ReviewLauncherInheritedModel) =>
        presentReviewLauncherReviewer(reviewer, 0, [ReviewReviewerSelectionV1Schema.parse(reviewer)], choice!, session).subtitle.startsWith(signIn);
    const codexAccount = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' } } });
    const rabbit = { kind: 'engine' as const, engineId: 'coderabbit' };
    expect(coderabbit!.disabled).toBe(false);
    expect(says(rabbit, coderabbit)).toBe(true);
    expect(says({ ...rabbit, connectedServices: null }, coderabbit)).toBe(true);
    expect(says({ ...rabbit, connectedServices: { v: 2, bindingsByServiceId: {
        'happier.review.coderabbit/coderabbit-account': { source: 'connected', selection: 'profile', profileId: 'work' } } } }, coderabbit)).toBe(false);
    // Another Agent's account on the Session is no sign-in for CodeRabbit.
    expect(says(rabbit, coderabbit, { selection: null, label: null, connectedServices: codexAccount })).toBe(true);

    const reviewer = { kind: 'engine' as const, engineId: 'codex' };
    const target = 'agent:happier.agent.codex/codex';
    const session = { selection: { agentTargetKey: target, providerConnectionId: null, modelId: 'gpt-5.5' }, label: 'GPT-5.5' };
    expect(presentReviewLauncherReviewer(reviewer, 0, [reviewer], codex!, session).subtitle).toBe(`${signIn} · GPT-5.5`);
    expect(says(reviewer, codex, { ...session, connectedServices: codexAccount })).toBe(false);
    // A Role that names an engine reviews on it; one that names none runs on the Session's, as a reviewer without a Role does.
    const engineRoles = new Map([['named', 'GPT-6 · High']]);
    for (const rolesStartApart of [false, true]) {
        const route = { ...session, connectedServices: codexAccount, engineRoles, rolesStartApart };
        const shown = (roleId?: string) => presentReviewLauncherReviewer({ ...reviewer, ...(roleId ? { roleId } : {}) }, 0, [reviewer], codex!, route).subtitle;
        expect(shown()).toBe('Codex · GPT-5.5');
        expect(shown('unnamed')).toBe('Codex · GPT-5.5');
        // Only a Review of several reviewers starts it apart from the Session's account.
        expect(shown('named')).toBe(`${rolesStartApart ? signIn : 'Codex'} · GPT-6 · High`);
    }
    // So a Role that names an engine offers no Agent that only the Session's account would have signed in.
    const role = { roleId: 'named', name: 'Named', purpose: '' };
    const apart = { ...session, connectedServices: codexAccount, engineRoles, rolesStartApart: true };
    expect(resolveReviewLauncherRoleChoice(role, [codex!], null, apart)).toBeNull();
    expect(resolveReviewLauncherRoleChoice({ ...role, roleId: 'unnamed' }, [codex!], null, apart)).toBe(codex);
    // The Agent's own default does not borrow the Session's account.
    expect(says({ ...reviewer, childSelection: 'agentDefault' }, codex,
        { ...session, connectedServices: codexAccount })).toBe(true);
    const provider = { ...session.selection, providerConnectionId: ProviderConnectionIdSchema.parse('6a37defb-c9fd-46bd-8b59-5a341cf630a9') };
    expect(says({ ...reviewer, modelSelection: provider }, codex, session)).toBe(false);
    expect(says(reviewer, codex, { ...session, selection: provider })).toBe(false);
    // Explicit native replaces the Session's Provider route.
    expect(says({ ...reviewer, connectedServices: null }, codex, { ...session, selection: provider })).toBe(true);
    expect(says({ kind: 'engine', engineId: 'deepsec' }, runner)).toBe(false);
});
