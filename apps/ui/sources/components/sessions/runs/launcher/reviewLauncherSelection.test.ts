import { describe, expect, it } from 'vitest';
import { ReviewStartInputSchema, type ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { applyExecutionRunChildSelection, selectReviewLauncherRunner, setExecutionRunOptionValue } from './executionRunChildChoice';
import { createReviewTryItStep, setReviewTesterSizes } from '@/components/reviews/start/reviewTryItDraft';
import { compileReviewLauncherInput, reviewLauncherNeedsTryItApp, reviewLauncherStartStepIndex, settleReviewLauncherTryItApp, readReviewLauncherCostConsents, updateReviewLauncherEngineConfiguration, updateReviewLauncherStepInput, updateReviewLauncherReviewerInput, appendReviewLauncherEngineMember, selectReviewLauncherEngines } from './reviewLauncherSelection';
import { resolveExecutionRunLauncherBackendChoices } from './resolveExecutionRunLauncherBackendChoices';

describe('review launcher submission', () => {
    it("accepts an engine's charges only when the person ticked them, and adds no answer of its own", () => {
        const choices = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['claude'], executionRunsBackends: {},
            reviewEngines: [{ engineId: 'claude', value: 'agent:happier.agent.claude/claude', label: 'Claude', enabled: true,
                capabilities: { structuredNarration: false }, costConsent: { optionKey: 'acceptCharge', title: 'Accept charge' } }] });
        for (const options of [undefined, { acceptCharge: false }, { acceptCharge: true }]) {
            const reviewers = [{ kind: 'engine', engineId: 'claude', ...(options ? { options } : {}) }];
            expect(readReviewLauncherCostConsents({ reviewers }, choices).map(cost => cost.accepted)).toEqual([options?.acceptCharge === true]);
            // What is saved for later without an answer leaves the question to the setting that rules when it runs.
            expect(compileReviewLauncherInput({ reviewers }, 'Inspect', null).reviewers).toEqual(reviewers);
        }
    });

    it("uses the new engine's Machine login while preserving other and explicitly selected reviewer routes", () => {
        const codex = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const claude = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
        const choices = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['codex', 'claude'], executionRunsBackends: {},
            reviewEngines: [
                { engineId: 'codex', value: 'agent:happier.agent.codex/codex', label: 'Codex', enabled: true, capabilities: { structuredNarration: false } },
                { engineId: 'claude', value: 'agent:happier.agent.claude/claude', label: 'Claude', enabled: true, capabilities: { structuredNarration: false } },
                { engineId: 'deepsec', label: 'DeepSec', enabled: true, capabilities: { structuredNarration: true }, runnerAgents: [
                    { agentTarget: codex, providerProtocols: ['openai-responses'] }, { agentTarget: claude, providerProtocols: ['anthropic'] },
                ] },
            ] });
        const member = { kind: 'engine', engineId: 'roborev', runnerAgentTarget: claude };
        const native = { kind: 'engine', engineId: 'deepsec', modelSelection: null, connectedServices: null };
        const explicit = { kind: 'engine', engineId: 'deepsec', runnerAgentTarget: codex };
        expect(selectReviewLauncherEngines({ reviewers: [member] }, ['roborev', 'deepsec'], choices).reviewers)
            .toEqual([member, native]);
        expect(selectReviewLauncherEngines({ reviewers: [explicit] }, ['deepsec'], choices).reviewers)
            .toEqual([explicit]);
        expect(selectReviewLauncherEngines({ reviewers: [] }, ['codex'], choices).reviewers)
            .toEqual([{ kind: 'engine', engineId: 'codex' }]);
    });

    it('keeps the model, sign-in and options when the selected runner is chosen again', () => {
        const runnerAgentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const selection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-5' };
        const configured = setExecutionRunOptionValue(
            applyExecutionRunChildSelection({ runnerAgentTarget }, selection), 'reasoning_effort', 'high',
        );
        const reselected = selectReviewLauncherRunner(configured, { ...runnerAgentTarget, identity: { ...runnerAgentTarget.identity } });
        expect(reselected).toEqual(configured);
        expect(selectReviewLauncherRunner(reselected, null)).toEqual({ modelSelection: null, connectedServices: null });
    });

    it('drops options that the new runner does not offer', () => {
        const codex = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const claude = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
        const input = { runnerAgentTarget: codex, options: { focus: 'storage', reasoning: 'high' } };
        expect(selectReviewLauncherRunner(input, claude, { fields: [
            { path: 'reasoning', title: 'Reasoning', widget: 'text',
                visibleWhen: { op: 'eq', path: 'reviewRunnerAgent', value: 'happier.agent.codex/codex' } },
        ] })).toEqual({ runnerAgentTarget: claude, options: { focus: 'storage' } });
    });

    it('changes the runner without carrying the previous Agent account or model into the next invocation', () => {
        const runnerAgentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const changed = selectReviewLauncherRunner({ roleId: 'reviewer', modelId: 'sonnet',
            connectedServices: { account: 'claude' }, modelSelection: { modelId: 'sonnet' },
            teamCredentialModel: { resourceId: 'claude-team' },
            teamCredentialSessionBindingConsent: { v: 1, sessionId: 'session-1', teamId: 'team-1',
                resourceId: 'claude-team', expectedResourceRevision: 1 } }, runnerAgentTarget);
        expect(changed).toEqual({ roleId: 'reviewer', runnerAgentTarget });
    });
    it('edits one repeated panel member without sharing its selected account with another member', () => {
        const runnerAgentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const member = { kind: 'engine', engineId: 'roborev', runnerAgentTarget, connectedServices: { v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'first' },
        } } };
        const input = appendReviewLauncherEngineMember({ reviewers: [member] }, 0);
        const modelSelection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-6.1-luna' };
        const changed = updateReviewLauncherReviewerInput(input, 1, previous =>
            applyExecutionRunChildSelection(previous, modelSelection));
        expect(changed.reviewers).toEqual([member, { ...member, modelSelection }]);
    });
    it('defaults a new panel member to the first member of that engine when added from another member', () => {
        const first = { kind: 'engine', engineId: 'roborev', connectedServices: { account: 'first' } };
        const otherEngine = { kind: 'engine', engineId: 'clawpatch', connectedServices: { account: 'other' } };
        const second = { ...first, connectedServices: { account: 'second' } };
        const input = { reviewers: [otherEngine, first, second] };
        expect(appendReviewLauncherEngineMember(input, 2).reviewers).toEqual([otherEngine, first, second, first]);
    });
    it('compiles the chosen reviewer exact native model and explicit native route through the start schema', () => {
        const reviewer = { kind: 'engine', engineId: 'claude' };
        const modelSelection = { agentTargetKey: 'agent:claude', providerConnectionId: null, modelId: 'sonnet' };
        const selected = applyExecutionRunChildSelection({ reviewers: [reviewer], steps: [
            { kind: 'review', reviewers: [reviewer], instructions: '' },
        ] }, modelSelection);
        const parsed = ReviewStartInputSchema.parse(compileReviewLauncherInput(selected, 'Inspect', null));
        expect(parsed.reviewers).toEqual([{ ...reviewer, modelSelection, connectedServices: null }]);
    });

    const transcriptReviewers = [
        { kind: 'session', session: { serverId: 'peer-home', sessionId: 'peer' }, includeSessionTranscript: true },
        { kind: 'model', launch: {
            executionTarget: { serverId: 'model-home', machineId: 'machine' },
            directory: { kind: 'path', path: '/work' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            permissionMode: 'read-only',
        }, includeSessionTranscript: true },
    ] satisfies ReviewReviewerSelectionV1[];

    it.each(transcriptReviewers)('submits selected transcript scope for a $kind-only roster', reviewer => {
        const sourceSession = { serverId: 'source-home', sessionId: 'source' };
        const parsed = ReviewStartInputSchema.parse(compileReviewLauncherInput({ reviewers: [reviewer] }, 'Inspect', sourceSession));
        expect(parsed.sourceSession).toEqual(sourceSession);
        expect(parsed.reviewers).toEqual([reviewer]);
    });

    it.each(transcriptReviewers)('omits unselected transcript scope for a $kind-only roster', reviewer => {
        const parsed = ReviewStartInputSchema.parse(compileReviewLauncherInput({
            reviewers: [{ ...reviewer, includeSessionTranscript: false }],
        }, 'Inspect', { serverId: 'source-home', sessionId: 'source' }));
        expect(parsed.sourceSession).toBeUndefined();
    });

    it.each(transcriptReviewers)('keeps detached selected transcript refusal for a $kind-only roster', reviewer => {
        const parsed = ReviewStartInputSchema.safeParse(compileReviewLauncherInput({ reviewers: [reviewer] }, 'Inspect', null));
        expect(parsed.success).toBe(false);
        if (!parsed.success) expect(parsed.error.issues).toEqual(expect.arrayContaining([
            expect.objectContaining({ code: 'custom', path: ['sourceSession'] }),
        ]));
    });

    it('edits the chosen later-step configuration while retaining repeated engines and the scalar first roster', () => {
        const first = { kind: 'engine', engineId: 'claude', modelId: 'first-model' };
        const input = { reviewers: [first], steps: [
            { kind: 'review', reviewers: [first], instructions: 'Security' },
            { kind: 'verify', reviewers: [{ kind: 'engine', engineId: 'claude', modelId: 'second-model' },
                { kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: true }], instructions: 'Check fixes' },
        ] };
        const updated = updateReviewLauncherStepInput(input, 1, step => updateReviewLauncherEngineConfiguration(step,
            previous => ({ ...previous, modelId: 'third-model', roleId: 'reviewer' })));
        const parsed = ReviewStartInputSchema.parse(compileReviewLauncherInput(updated, 'Inspect', null));
        expect(parsed.reviewers).toEqual([first]);
        expect(parsed.steps![1]!.reviewers).toEqual([
            { kind: 'engine', engineId: 'claude', modelId: 'third-model', roleId: 'reviewer' },
            { kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: true },
        ]);
        expect(parsed.steps!.map(step => step.instructions)).toEqual(['Security', 'Check fixes']);
    });
    it('submits authored steps with their own reviewers and focus through the canonical start schema', () => {
        const input = compileReviewLauncherInput({ reviewers: [], steps: [
            { kind: 'review', reviewers: [{ kind: 'engine', engineId: 'claude', includeSessionTranscript: true }], instructions: 'Security' },
            { kind: 'verify', reviewers: [{ kind: 'session', session: { serverId: 'home', sessionId: 'peer' } }], instructions: '' },
        ], then: 'fix' }, 'Inspect changes', { serverId: 'home', sessionId: 'source' });
        const parsed = ReviewStartInputSchema.parse(input);
        expect(parsed.reviewers).toEqual(parsed.steps![0]!.reviewers);
        expect(parsed.steps![0]!.instructions).toBe('Security');
        expect(parsed.steps![1]!.instructions).toBe('Inspect changes');
        expect(parsed.sourceSession).toEqual({ serverId: 'home', sessionId: 'source' });
        expect(parsed.then).toBe('fix');
    });
    it('keeps a step reviewer model edit when compiling the retained draft', () => {
        const reviewer = { kind: 'engine', engineId: 'claude' };
        const updated = updateReviewLauncherEngineConfiguration({ reviewers: [reviewer], steps: [
            { kind: 'review', reviewers: [reviewer], instructions: '' },
        ] }, previous => ({ ...previous, modelId: 'chosen-model' }));
        expect(compileReviewLauncherInput(updated, 'Inspect', null).reviewers).toEqual([
            { ...reviewer, modelId: 'chosen-model' },
        ]);
    });
    it('retains the direct one-step path and does not invent transcript scope for detached starts', () => {
        const parsed = ReviewStartInputSchema.parse(compileReviewLauncherInput({ reviewers: [{ kind: 'engine', engineId: 'claude' }], outputs: [] }, 'Inspect', null));
        expect(parsed.steps).toBeUndefined();
        expect(parsed.sourceSession).toBeUndefined();
    });
    const tester = (sessionId: string) => ({ kind: 'session' as const, session: { serverId: 'home', sessionId } });
    const review = { kind: 'review' as const, reviewers: [{ kind: 'engine' as const, engineId: 'claude' }], instructions: '' };
    it('starts testers with the app the sheet showed and the sizes each one was given', () => {
        const tried = setReviewTesterSizes({ ...createReviewTryItStep(), reviewers: [tester('a'), tester('b')] }, 1, ['phone']);
        const input = { reviewers: review.reviewers, steps: [review, tried] };
        expect(reviewLauncherNeedsTryItApp(input, null)).toBe(true);
        const parsed = ReviewStartInputSchema.parse(compileReviewLauncherInput(
            settleReviewLauncherTryItApp(input, 'http://localhost:5173/'), 'Inspect', null));
        expect(parsed.steps).toMatchObject([{ kind: 'review' }, { kind: 'try', instructions: 'Inspect',
            reviewers: [{ targetIds: ['laptop'] }, { targetIds: ['phone'] }],
            tryIt: { app: { url: 'http://localhost:5173/' }, targets: [
                { targetId: 'phone', viewport: { width: 412, height: 839 } }, { targetId: 'laptop', viewport: { width: 1280, height: 800 } }] } }]);
    });
    it('leaves out a Try it step nobody tries, and keeps the later step’s place', () => {
        const input = { reviewers: review.reviewers, steps: [review, createReviewTryItStep(), { ...review, kind: 'verify' }] };
        expect(reviewLauncherNeedsTryItApp(input, null)).toBe(false);
        expect(ReviewStartInputSchema.parse(compileReviewLauncherInput(input, 'Inspect', null)).steps?.map(step => step.kind)).toEqual(['review', 'verify']);
        expect(reviewLauncherStartStepIndex(input, 2)).toBe(1);
        expect(ReviewStartInputSchema.parse(compileReviewLauncherInput({ steps: input.steps.slice(0, 2) }, 'Inspect', null)).steps).toBeUndefined();
    });
    it('runs QA as Try it alone, without what its sheet does not ask', () => {
        const tried = setReviewTesterSizes({ ...createReviewTryItStep(), reviewers: [tester('a'), tester('b')], instructions: 'Rename a filter' }, 0, ['phone', 'tablet']);
        const parsed = ReviewStartInputSchema.parse(compileReviewLauncherInput(settleReviewLauncherTryItApp(
            { steps: [tried], then: 'fix', outputs: ['walkthrough'] }, 'http://localhost:5173/'), 'Inspect', null));
        expect(parsed).toMatchObject({ instructions: 'Rename a filter', reviewers: [tester('a'), tester('b')], steps: [{ kind: 'try' }] });
        expect(parsed.then).toBeUndefined();
        expect(parsed.outputs).toBeUndefined();
    });
});
