import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen } from '@/dev/testkit';
import { createVisitorChange, createVisitorVersion } from '@/dev/testkit/fixtures/visitorVersionsFixtures';
import { buildDeploymentEnvironmentHref } from '@/components/projects/deployments/deploymentNavigation';
import type { DeploymentVersionActions, DeploymentVersionEffectResult } from '@/components/projects/deployments/versions/deploymentVersionViews';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ExperimentVisitorRecord } from '@/sync/domains/workflows/experimentVisitorRecord';
import { t } from '@/text';

import { EXPERIMENT_VISITOR_WORDS } from './experimentCopy';
import { ExperimentNow } from './ExperimentNow';
import type { ExperimentView } from './experimentView';
import { readExperimentVisitorView } from './experimentVisitorRun';
import { useExperimentGoBack, withServedVersion } from './useExperimentGoBack';

const routes = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routes.push } }).module);
const site = vi.hoisted(() => ({ served: 'calm' as string, asked: [] as unknown[], turnedOff: [] as unknown[], answer: null as null | (() => Promise<unknown>) }));
// What the site serves and what it does with a change come from its Home.
vi.mock('@/components/projects/deployments/versions/useDeploymentVersions', () => ({
    useDeploymentChanges: (lifetime: unknown, scope: { projectSourceId: string | null }) => {
        site.asked.push(lifetime === null ? null : scope.projectSourceId);
        const row = createVisitorVersion({ environmentId: 'site', revision: 7, mainGoal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 604_800_000, step: { event: 'signup' } } });
        const shop = { ...row, serving: { ...row.serving, originalVersionId: 'original', test: null, rules: [{ id: 'ordinary', kind: 'everyone' as const, off: false, versionId: site.served }] } };
        return { items: lifetime === null ? [] : [createVisitorChange({ key: 'signup', environments: [{ ...shop, environmentId: 'other' }, shop] })] };
    },
    useDeploymentVersionActions: () => ({ turnOff: (input: unknown) => { site.turnedOff.push(input); return site.answer!(); } }) as Partial<DeploymentVersionActions>,
}));

const lifetime = { scope: { serverId: 'home', accountId: 'me' }, isCurrent: () => true } as ServerAccountScopeLifetime;
const VIEW: ExperimentView = {
    title: 'More sign-ups', measure: { lowerIsBetter: false, target: 10, targetIncluded: true, aim: null, format: String, formatBare: String, formatSpelled: String, formatChange: () => '', formatTarget: String },
    before: { value: 3, readings: [] }, tries: [], current: null, bestId: null, maxTries: null, reached: false, paused: false, end: 'reached', confirmed: null,
};
const record: ExperimentVisitorRecord = {
    versions: [{ id: 'original', name: 'original', value: { kind: 'branch', name: 'original' } }, { id: 'calm', name: 'Calm', value: { kind: 'branch', name: 'calm' } }],
    rounds: [{ round: 1, bestVersionId: 'original', shown: ['calm'], split: { serverId: 'home', environmentId: 'site', key: 'signup', testId: 'test', round: 1, allocationRevision: 1 } }],
    place: 'Shop, live', projectSourceId: 'shop-project', keep: { by: 'results', versionId: 'calm', state: 'confirmed' },
};

function Page(props: Readonly<{ visitors: ExperimentVisitorRecord; end: ExperimentView['end']; canChange?: boolean; onTryAgain?: () => void }>) {
    const { goBack, servesOriginal } = useExperimentGoBack({ runId: 'run', visitors: props.visitors, ended: props.end !== null, accountLifetime: lifetime, canChange: props.canChange ?? true });
    return <ExperimentNow view={withServedVersion(readExperimentVisitorView({ ...VIEW, end: props.end }, props.visitors, EXPERIMENT_VISITOR_WORDS), servesOriginal)!} goBack={goBack} onTryAgain={props.onTryAgain} />;
}
const BUTTON = 'experiment-visitor-bring-back';

describe('going back after an experiment kept a version', () => {
    beforeEach(() => { site.served = 'calm'; site.asked = []; site.turnedOff = []; site.answer = async () => ({ status: 'done' } satisfies DeploymentVersionEffectResult); });

    it('brings the old version back where the experiment ran, and says so only once the site serves it', async () => {
        let done = () => {};
        site.answer = () => new Promise((resolve) => { done = () => { site.served = 'original'; resolve({ status: 'done' } satisfies DeploymentVersionEffectResult); }; });
        const screen = await renderScreen(<Page visitors={record} end="reached" />);
        expect(screen.getTextContent()).toContain(t('experimentVisitors.kept.everybodyLine'));
        await screen.pressByTestIdAsync(BUTTON);
        expect(site.turnedOff).toEqual([{ environmentId: 'site', key: 'signup', expectedRevision: 7 }]);
        expect(screen.getTextContent()).toContain(t('experimentVisitors.kept.goingBack'));
        expect(screen.getTextContent()).not.toContain(t('experimentVisitors.kept.goneBack'));
        await act(async () => { done(); });
        expect(screen.getTextContent()).toContain(t('experimentVisitors.kept.goneBack'));
        expect(screen.getTextContent()).not.toContain(t('experimentVisitors.kept.everybody'));
        expect(screen.findByTestId(BUTTON)).toBeNull();
    });

    it('keeps the version and says why where the site refuses, and waits where somebody has to approve it', async () => {
        site.answer = async () => ({ status: 'refused', reason: 'noRight', code: 'deployment_access_denied', failure: { ok: false, error: 'x', errorCode: 'x' } } as DeploymentVersionEffectResult);
        const refused = await renderScreen(<Page visitors={record} end="reached" />);
        await refused.pressByTestIdAsync(BUTTON);
        expect(refused.getTextContent()).toContain(t('visitorVersions.noRight', { environment: 'Shop, live' }));
        expect(refused.getTextContent()).toContain(t('experimentVisitors.kept.everybody'));
        expect(refused.findByTestId(BUTTON)).not.toBeNull();
        site.answer = async () => ({ status: 'approval', approvalId: 'approval' } as DeploymentVersionEffectResult);
        await refused.pressByTestIdAsync(BUTTON);
        expect(refused.getTextContent()).toContain(t('visitorVersions.asksFirst'));
        expect(refused.findByTestId('visitor-versions.effect.approval')).not.toBeNull();
        expect(refused.findByTestId(BUTTON)).toBeNull();
    });

    it('offers it to nobody else, and not where the site shows another version by now', async () => {
        expect((await renderScreen(<Page visitors={record} end="reached" canChange={false} />)).findByTestId(BUTTON)).toBeNull();
        site.served = 'later';
        expect((await renderScreen(<Page visitors={record} end="reached" />)).findByTestId(BUTTON)).toBeNull();
    });

    it('knows the kept version only while the site still serves it and the person may change it', async () => {
        const offer = async (canChange = true) => (await renderHook(() => useExperimentGoBack({ runId: 'run', visitors: record, ended: true, accountLifetime: lifetime, canChange }))).getCurrent().version;
        expect(await offer()).toMatchObject({ environmentId: 'site', revision: 7 });
        expect(await offer(false)).toBeUndefined();
        for (const served of ['later', 'original']) {
            site.served = served;
            expect(await offer(), served).toBeUndefined();
        }
    });

    it('reads what a stopped experiment left at its site, and asks nothing while one runs', async () => {
        site.served = 'original';
        const { keep: _, ...stopped } = record;
        const screen = await renderScreen(<Page visitors={stopped} end="stopped" />);
        expect(screen.getTextContent()).toContain(t('experiments.endStopped'));
        expect(screen.getTextContent()).toContain(t('experimentVisitors.back.done'));
        site.asked = [];
        await renderScreen(<Page visitors={record} end={null} />);
        expect(new Set(site.asked)).toEqual(new Set([null]));
    });

    it('leads to the site itself where nobody confirmed what visitors see, and nowhere without a place or the right', async () => {
        const { keep: _, projectSourceId, place, ...rest } = record;
        const unconfirmed = { ...rest, restore: { state: 'unconfirmed' as const } };
        const screen = await renderScreen(<Page visitors={{ ...unconfirmed, place, projectSourceId }} end="stopped" onTryAgain={() => {}} />);
        await screen.pressByTestIdAsync('experiment-visitor-look');
        expect(routes.push.mock.calls.map(([href]) => href)).toEqual([buildDeploymentEnvironmentHref({ serverId: 'home', projectSourceId: 'shop-project', environmentId: 'site' })]);
        const known = { ...unconfirmed, place, projectSourceId };
        for (const [visitors, onTryAgain] of [[{ ...unconfirmed, place }, () => {}], [{ ...unconfirmed, projectSourceId }, () => {}], [{ ...known, rounds: [{ round: 1 }] }, () => {}], [known, undefined]] as const) {
            const bare = await renderScreen(<Page visitors={visitors} end="stopped" onTryAgain={onTryAgain} />);
            expect(bare.getTextContent()).toContain(t('experimentVisitors.back.unknown'));
            expect(bare.findByTestId('experiment-visitor-look')).toBeNull();
        }
    });
});
