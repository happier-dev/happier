// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createVisitorChange, createVisitorDrafts, createVisitorTest, createVisitorVersion, createVisitorVersionActions, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import type { DeploymentVersionView } from './deploymentVersionViews';
import type { TestMakingFacts } from './TestMaking';
import type { TestNextStep } from './useTestNextStep';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);

const { t } = await import('@/text');
const { DeploymentDraftView } = await import('./DeploymentDraftView');
const { DeploymentFlagView } = await import('./DeploymentFlagView');

afterEach(() => { standardCleanup(); router.resetParams(); });

const nobody = { us: false, people: [], groups: [], share: 0 };
const receipt = createDeploymentReceiptHeaderV1({ id: 'release-1' });
const failed = { receipt: createDeploymentReceiptHeaderV1({ id: 'release-2', state: 'failed' }), reason: { code: 'deployment_failed', phase: 'build' } } as const;
const online = { kind: 'deployed', receipt, commitSha: 'a'.repeat(40), comparedCommitSha: 'a'.repeat(40), comparedCommitKind: 'merge', relation: 'exact' } as const;
const session = { kind: 'session', id: 'session-1', title: 'Build it', open: () => {} } as const;
const release = { kind: 'release', id: receipt.id, title: '2.15.0', open: () => {} } as const;
const making = (nextStep: TestNextStep, links: TestMakingFacts['links'] = [session]): TestMakingFacts => ({ links, nextStep });

const draftPage = (facts: TestMakingFacts, onSeeOnline?: (versionId: string) => void) => renderScreen(
    <DeploymentDraftView making={facts} draft={createVisitorDrafts()[1]!} actions={createVisitorVersionActions()} onBack={() => {}} onOpenApproval={() => {}} {...(onSeeOnline ? { onSeeOnline } : {})} />);
const flagPage = (facts: TestMakingFacts, version: Partial<DeploymentVersionView> = {}) => {
    const shown = createVisitorVersion({ audience: nobody, ...version });
    return renderScreen(<DeploymentFlagView change={createVisitorChange({ environments: [shown] })} environmentId={shown.environmentId} making={facts} nowMs={VISITOR_VERSIONS_NOW} actions={createVisitorVersionActions()}
        onTryWithVisitors={() => {}} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />);
};

describe('a built change after its merge', () => {
    it.each([
        ['not_deployed', 'nextNotOnline', (press: () => void) => ({ kind: 'not_deployed', openDeployment: press })],
        ['running', 'nextGoingOnline', (press: () => void) => ({ kind: 'running', receipt, openReceipt: press })],
        ['failed', 'nextFailed', (press: () => void) => ({ kind: 'failed', ...failed, openReceipt: press })],
        ['cannot_compare', 'nextMerged', (press: () => void) => ({ kind: 'cannot_compare', receipt, openReceipt: press })],
        ['approval_request_created', 'nextOnlineAsks', (press: () => void) => ({ kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'scm.pullRequest.get', openApproval: press })],
    ] as const)('says %s and opens what comes next, while it is made and as a flag', async (_, words, step) => {
        for (const page of [draftPage, flagPage]) {
            const press = vi.fn();
            const screen = await page(making(step(press) as TestNextStep));
            expect(screen.getTextContent()).toContain(t(`visitorVersions.${words}`));
            await screen.pressByTestIdAsync('visitor-next');
            expect(press).toHaveBeenCalledTimes(1);
            await screen.unmount();
        }
    });

    it('starts the test from a flag that is online, once on the page, and opens its release', async () => {
        const start = vi.fn(), openReceipt = vi.fn();
        const screen = await flagPage(making({ ...online, start, openReceipt }));
        expect(screen.getTextContent(screen.findByTestId('visitor-next.deployed')!)).toBe(t('visitorVersions.nextOnline'));
        await screen.pressByTestIdAsync('visitor-next');
        expect(start).toHaveBeenCalledTimes(1);
        await screen.pressByTestIdAsync('visitor-links.release');
        expect(openReceipt).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('visitor-flag.menu')).toBeNull();
    });

    it.each([
        ['some visitors get it', { audience: { ...nobody, share: 10 } }],
        ['a test runs', { test: createVisitorTest('running', createVisitorVersion({}).choices) }],
    ])('neither starts nor speaks of everybody when %s', async (_, version) => {
        const screen = await flagPage(making({ ...online, start: () => {}, openReceipt: () => {} }), version);
        expect(screen.findByTestId('visitor-next')).toBeNull();
        expect(screen.findByTestId('visitor-next.deployed')).toBeNull();
        expect(screen.findByTestId('visitor-links.release')).not.toBeNull();
    });

    it('names the release a draft is online with, and shows one version to this person only where the page can', async () => {
        const see = vi.fn();
        const shown = await draftPage(making({ ...online, openReceipt: () => {} }, [session, release]), see);
        expect(shown.getTextContent()).toContain(t('visitorVersions.nextOnlineRelease', { title: '2.15.0' }));
        expect(shown.findByTestId('visitor-next')).toBeNull();
        expect(shown.findByTestId('visitor-test.steps')?.props.accessibilityValue).toMatchObject({ text: t('visitorVersions.stepHidden') });
        expect(shown.findByTestId('visitor-draft.see.original')).toBeNull();
        await shown.pressByTestIdAsync('visitor-draft.see.a');
        expect(see).toHaveBeenCalledWith('a');
        await shown.unmount();

        const later = await draftPage(making({ ...online, relation: 'later', receipt: { ...receipt, id: 'release-3' }, openReceipt: () => {} }, [session, release]));
        expect(later.getTextContent()).toContain(t('visitorVersions.nextOnline'));
        expect(later.getTextContent()).not.toContain('2.15.0');
        expect(later.findByTestId('visitor-draft.see.a')).toBeNull();
    });

    it('stays online when a newer release fails, and says why that one failed', async () => {
        for (const page of [draftPage, flagPage]) {
            const screen = await page(making({ ...online, newerFailure: failed, openReceipt: () => {} }));
            expect(screen.getTextContent()).toContain(t('visitorVersions.nextOnline'));
            const newer = screen.getTextContent(screen.findByTestId('visitor-next.newerFailure')!);
            expect(newer).toContain(t('visitorVersions.nextNewerFailed'));
            expect(newer).toContain(t('projects.deployments.failureBuild'));
            await screen.unmount();
        }
    });

    it.each([
        ['the Home refuses', { ok: false, error: 'deployment_access_denied' } as const],
        ['the repository host refuses', { success: false, errorCode: 'REMOTE_AUTH_REQUIRED', error: 'no credentials' } as const],
        ['the answer is unreadable', { ok: false, error: 'invalid_response' } as const],
    ])('says so, gives the cause and asks again when %s', async (_, result) => {
        const retry = vi.fn();
        const screen = await draftPage(making({ kind: 'deploymentRefused', result, retry }));
        const words = screen.getTextContent(screen.findByTestId('visitor-next.refused')!);
        expect(words.replace(t('visitorVersions.nextOnlineNotRead'), '').replace(t('common.retry'), '').trim()).not.toBe('');
        expect(words).not.toContain(result.error);
        await screen.pressByTestIdAsync('visitor-next.retry');
        expect(retry).toHaveBeenCalledTimes(1);
    });
});
