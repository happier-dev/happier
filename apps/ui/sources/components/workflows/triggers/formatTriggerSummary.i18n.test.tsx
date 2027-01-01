import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

import { preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';

import {
    formatTriggerSummary,
    readSessionAttentionKindFilter,
} from './formatTriggerSummary';
import type { SessionLifecycleWhen } from './sessionTriggerForm';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { SessionLifecycleFilterFields } = await import('./SessionLifecycleFilterFields');

afterEach(() => {
    standardCleanup();
    setPreferredLanguageFromSettings(null);
});

describe('formatTriggerSummary attention labels', () => {
    it('uses the active German copy for editor and summary labels while preserving the in-filter selection', async () => {
        await preloadTranslationsForSettings('de');
        setPreferredLanguageFromSettings('de');

        const filter = {
            v: 1 as const,
            all: [{ field: '/attentionKind', op: 'in' as const, values: ['decision', 'blocked'] }],
        };
        expect(readSessionAttentionKindFilter(filter)).toEqual({ kind: 'kinds', kinds: ['decision', 'blocked'] });


        let current: SessionLifecycleWhen = { kind: 'needsYou', filter };
        function Harness() {
            const [when, setWhen] = React.useState<SessionLifecycleWhen>(current);
            current = when;
            return <SessionLifecycleFilterFields when={when} onChange={setWhen} />;
        }
        const screen = await renderScreen(<Harness />);
        const visibleLabels = screen.getTextContent();
        expect(visibleLabels).toContain('Alle');
        expect(visibleLabels).toContain('Stellt eine Frage');
        expect(visibleLabels).toContain('Bittet um Berechtigung');
        expect(visibleLabels).toContain('Ist blockiert');
        expect(screen.findHostByTestId('session-lifecycle-attention-kind-any')?.props['aria-pressed']).toBe(false);
        expect(screen.findHostByTestId('session-lifecycle-attention-kind-decision')?.props['aria-pressed']).toBe(true);
        expect(screen.findHostByTestId('session-lifecycle-attention-kind-approval')?.props['aria-pressed']).toBe(false);
        expect(screen.findHostByTestId('session-lifecycle-attention-kind-blocked')?.props['aria-pressed']).toBe(true);
        expect(current.filter).toEqual(filter);

        const summary = formatTriggerSummary({
            kind: 'sessionLifecycle',
            events: ['userActionRequired'],
            filter,
        });
        expect(summary).toBe('Wenn die Session dich braucht · Stellt eine Frage oder Ist blockiert');
    });

    it.each([
        ['en', '0 9 * * 1#1', 'Every first Monday at '], ['en', '0 9 * * 7L', 'Every last Sunday at '],
        ['de', '0 9 * * 5L', 'Jeden letzten Freitag im Monat um '], ['pt', '0 9 * * 6#1', 'Todo primeiro sábado do mês às '],
        ['pt', '0 9 * * 1L', 'Toda última segunda-feira do mês às '], ['ru', '0 9 * * 0#1', 'Каждый месяц: первое воскресенье, '],
        ['pl', '0 9 * * 3L', 'Co miesiąc: ostatnia środa, o '], ['ja', '0 9 * * 1#1', '毎月第1月曜日 '],
    ])('says a monthly weekday in %s for %s', async (language, scheduleExpr, words) => {
        await preloadTranslationsForSettings(language);
        setPreferredLanguageFromSettings(language);
        expect(formatTriggerSummary({ kind: 'schedule', schedule: { kind: 'cron', scheduleExpr, everyMs: null, timezone: null } })).toContain(words);
    });

    it('says in words that it follows a deploy whose outcome is unknown', () => {
        const trigger = { kind: 'action' as const, phase: 'after' as const, actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1],
            filter: { v: 1 as const, all: [{ field: '/outcome', op: 'eq' as const, value: 'outcome_unknown' }] } };
        expect(formatTriggerSummary(trigger)).toBe('After a deploy ends without a known outcome');
        expect(formatTriggerSummary({ ...trigger, subject: { kind: 'environment', serverId: 'home', environmentId: 'env' } },
            { subjectTitle: () => 'Production' })).toBe('After a deploy in Production ends without a known outcome');
    });
});
