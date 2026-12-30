import { expect, it, vi } from 'vitest';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';

import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import {
    createSessionLifecycleTrigger,
    sessionLifecycleTestServerId,
} from '../../../../server/sources/app/automations/automationSessionLifecycleAdmission.testkit';
import { decodeAutomationRunCause } from '../../../../server/sources/app/automations/automationRunCauseCodec';
import { db } from '../../../../server/sources/storage/db';
import { openSession } from './host';
import { withOpenCodeEngine } from './opencode';

it('admits matching needs-you Workflows for a question in a provider-started OpenCode Turn', () =>
    withOpenCodeEngine(async engine => {
        vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', sessionLifecycleTestServerId);
        const home = await createProtectedFirstInputHomeHarness();
        try {
            const fixture = await home.createSession('Open the deployment project', {
                enqueueViaAccountHttp: true,
                metadata: { path: engine.cwd, flavor: 'opencode' },
            });
            try {
                const conversation = await openSession(engine, null, undefined, undefined, fixture);
                try {
                    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
                    const readLatestTurn = async () => (await fixture.client.readSessionTurnsProjection())?.turns.at(-1);
                    const previousTurn = await vi.waitFor(async () => {
                        const turn = await readLatestTurn();
                        expect(turn).toMatchObject({ status: 'in_progress' });
                        return turn;
                    });
                    const source = await db.session.findUniqueOrThrow({
                        where: { id: fixture.sessionId },
                        select: { id: true, accountId: true, projectKey: true, runtimeMachineTarget: true, latestTurnId: true },
                    });
                    const seed = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === 'triage-session-questions')?.triggerSeed;
                    if (seed?.kind !== 'sessionLifecycle' || !source.latestTurnId) throw new Error('Expected the Triage trigger and a source Turn');
                    const fixtureParams = {
                        accountId: fixture.accountId, sessionId: fixture.sessionId, sourceSession: source,
                        suffix: fixture.sessionId, turnId: source.latestTurnId, workflow: true,
                        events: [...seed.events], policy: seed.policy,
                    };
                    const generic = await createSessionLifecycleTrigger(fixtureParams);
                    const triage = await createSessionLifecycleTrigger({ ...fixtureParams, filter: seed.filter });
                    await engine.vendor.startNativePromptAfterTurn('Ask me where to deploy');
                    void engine.vendor.askQuestions([{
                        header: 'Environment', question: 'Where should we deploy?',
                        options: [{ label: 'Preview', description: 'For the team' }, { label: 'Production', description: 'For everyone' }],
                    }]);
                    await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
                    const nativeTurnId = await vi.waitFor(async () => {
                        const turn = await readLatestTurn();
                        expect(turn).toMatchObject({ status: 'in_progress' });
                        expect(turn!.turnId).not.toBe(previousTurn?.turnId);
                        return turn!.turnId;
                    });
                    const [[requestId, request]] = Object.entries(conversation.pendingAsks);
                    expect(request).toMatchObject({ kind: 'user_action', turnId: nativeTurnId });
                    expect(await db.session.findUniqueOrThrow({ where: { id: fixture.sessionId },
                        select: { latestTurnId: true, pendingUserActionRequestCount: true },
                    })).toEqual({ latestTurnId: nativeTurnId, pendingUserActionRequestCount: 1 });
                    await vi.waitFor(async () => {
                        const runs = await db.automationRun.findMany({ where: { triggerId: { in: [generic.id, triage.id] } } });
                        expect(runs.map(run => run.triggerId).sort()).toEqual([generic.id, triage.id].sort());
                        for (const run of runs) {
                            expect(decodeAutomationRunCause(run)).toMatchObject({
                                triggerKind: 'sessionLifecycle',
                                evidence: { event: 'userActionRequired', requestId, requestKind: 'user_action', sourceTurnId: nativeTurnId },
                            });
                        }
                    });
                } finally {
                    await conversation.dispose();
                }
            } finally {
                await fixture.close();
            }
        } finally {
            await home.close();
            vi.unstubAllEnvs();
        }
    }), 60_000);
