import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { ResultChecks, type VersionChecks } from './ResultChecks';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const items = [{ name: 'Opened on a computer', outcome: 'passed' as const }, { name: '2 links didn’t open yet', outcome: 'failed' as const }];

afterEach(standardCleanup);

describe('ResultChecks', () => {
    const show = async (by: VersionChecks['by']) => {
        const screen = await renderScreen(<ResultChecks checks={{ by, at: 1, items }} bodyVersion={1} serverId="home" readerAccountId="nora" />);
        return screen.getTextContent(screen.findByTestId('artifact:checks')!);
    };

    it('names the Agent only to somebody who can open its Session, the reader as such, and nobody else', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const session = createSessionFixture({ id: 'maker', serverId: 'home', metadata: { path: '/shop', host: 'dev', flavor: 'claude' } });
        const agent = { kind: 'agent', accountId: 'nora', sessionId: 'maker' } as const;
        expect(await show(agent)).toContain(t('sessionWork.cameBack.checks.onVersion', { n: 1 }));

        storage.getState().applySessions([session]);
        const named = await show(agent);
        expect(named).toContain(t('sessionWork.cameBack.checks.by', { name: 'Claude', n: 1 }));
        expect(named).toContain('Opened on a computer');
        expect(named).toContain('2 links didn’t open yet');

        expect(await show({ kind: 'person', accountId: 'nora' })).toContain(t('sessionWork.cameBack.checks.byYou', { n: 1 }));
        const other = await show({ kind: 'person', accountId: 'sam' });
        expect(other).toContain(t('sessionWork.cameBack.checks.onVersion', { n: 1 }));
        expect(other).not.toContain('sam');
    });

    it('is not there when nothing was checked', async () => {
        const screen = await renderScreen(<ResultChecks checks={undefined} bodyVersion={1} serverId="home" readerAccountId="nora" />);
        expect(screen.findByTestId('artifact:checks')).toBeNull();
    });
});
