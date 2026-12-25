import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUPPORTER_CODE_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { buildUiActionDispatchRequestV1, parseClientActionDispatchResult } from '@happier-dev/protocol/actions/clientDispatchV1';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { ModalProvider, type CustomModalChromeConfig } from '@/modal';
import { createUiClientActionReverseHandler } from '@/sync/ops/actions/clientActionReverseDispatch';
import { refreshAccountPlan, resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';

import { t } from '@/text';

import { PasteSupporterCodeModal } from './PasteSupporterCodeModal';
import { supporterCodeApplyError } from './supporterCodeApplyCopy';

const CODE = 'ab12'.repeat(8);
const facts = { number: 9, kind: 'supporter_once', grantedAt: 1, recurringActive: false, revokedAt: null };
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe('PasteSupporterCodeModal', () => {
    const homes = createHomeGovernanceHarness();
    const originalPlatform = Platform.OS;
    const accountId = 'supporter-import-account';
    let disposeAccount: (() => void) | undefined;
    let serverId: string;
    let lookups: string[] = [];
    let stored: unknown[] = [];
    let billingReference: 'account' | 'supporter_code';

    beforeEach(async () => {
        Platform.OS = 'web';
        resetAccountPlanResourceForTests();
        installHomeGovernanceBoundaries(homes);
        serverId = await homes.addHome({
            name: 'Self-hosted', serverUrl: 'https://self-hosted.example.test', accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        disposeAccount = binding.dispose;
        const cloudId = await homes.addHome({ name: 'Cloud lookup', serverUrl: 'https://api.happier.dev', accountId: null, active: false });
        billingReference = 'supporter_code';
        homes.answer(serverId, 'GET /v1/account/plan', { select: () => ({ body: {
            plan: null,
            limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null, pinnedSessions: null, artifactStorageBytes: null },
            usage: { pinnedSessions: 0, artifactStorageBytes: null },
            supporter: { active: false, since: null, number: null, recurringSince: null },
            supporterRing: false,
            offers: { baseLimits: null, graceDays: 0, plans: [], teams: null, supporter: null, portalUrl: null, billingReference },
        } }) });
        lookups = [];
        stored = [];
        homes.answer(cloudId, 'POST /v1/supporter/lookup', { select: input => {
            const { code } = input as { code: string };
            lookups.push(code);
            return code === CODE ? { body: facts } : { body: { error: 'not_found' }, status: 404 };
        } });
        homes.answer(serverId, 'GET /v1/account/supporter', { body: { record: null } });
        homes.answer(serverId, 'PUT /v1/account/supporter', { select: input => {
            stored.push(input);
            return { body: { record: { ...facts, code: CODE } } };
        } });
        await refreshAccountPlan();
    });
    afterEach(async () => {
        Platform.OS = originalPlatform;
        disposeAccount?.();
        disposeAccount = undefined;
        await homes.reset();
    });

    it('receives a code-free Agent request and accepts payment proof only after a person presses Apply', async () => {
        const actionId = SUPPORTER_CODE_APPLY_ACTION_ID_V1;
        const receiver = createUiClientActionReverseHandler({ serverId, accountId, isCurrent: () => true });
        const signal = new AbortController().signal;
        const deliveries: unknown[] = [];
        const actions = createActionExecutor({ clientActionExecute: async ({ input, context }) => {
            const request = buildUiActionDispatchRequestV1({ actionId, input, context });
            deliveries.push(request.input);
            const response = await receiver(request, { signal });
            return parseClientActionDispatchResult(actionId, response)
                ?? { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
        } } satisfies Partial<ActionExecutorDeps> as ActionExecutorDeps);
        const context = { surface: 'agent', authority: 'account_automation', serverId, runtimeAccountId: accountId } as const;
        const screen = await renderScreen(<ModalProvider><React.Fragment /></ModalProvider>);
        await expect(actions.execute(actionId, { code: CODE }, context)).resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        expect(deliveries).toEqual([]);
        expect(lookups).toEqual([]);

        await act(async () => {
            await expect(actions.execute(actionId, {}, context)).resolves.toMatchObject({ ok: true, result: { opened: true } });
        });
        expect(deliveries).toEqual([{}]);
        expect(lookups).toEqual([]);
        expect(stored).toEqual([]);
        const field = screen.root.find((node) => node.props.testID === 'paste-supporter-code-input' && typeof node.props.onChangeText === 'function');
        await act(async () => { field.props.onChangeText(CODE); });
        await act(async () => {
            await screen.pressByTestIdAsync('paste-supporter-code-apply');
            await vi.waitFor(() => expect(stored).toEqual([{ code: CODE, facts }]));
        });
        expect(lookups).toEqual([CODE]);
    });

    it.each([
        ['a Home that bills the Account', 'web', 'account'],
        ['a phone', 'ios', 'supporter_code'],
    ] as const)('refuses a code on %s with the reason, before reading it', async (_place, os, reference) => {
        Platform.OS = os;
        // The device keeps the Account's credential in the platform's own store, so a phone holds it there too.
        await TokenStorage.setCredentialsForServerUrlWithRollback(
            'https://self-hosted.example.test', { serverId },
            { token: createAccountTokenForTests(accountId, { currentAccount: true }) },
        );
        billingReference = reference;
        resetAccountPlanResourceForTests();
        const receiver = createUiClientActionReverseHandler({ serverId, accountId, isCurrent: () => true });
        const request = buildUiActionDispatchRequestV1({
            actionId: SUPPORTER_CODE_APPLY_ACTION_ID_V1, input: {},
            context: { surface: 'agent', authority: 'account_automation', serverId, runtimeAccountId: accountId },
        });
        const response = await receiver(request, { signal: new AbortController().signal });
        expect(parseClientActionDispatchResult(SUPPORTER_CODE_APPLY_ACTION_ID_V1, response))
            .toMatchObject({ ok: false, errorCode: 'supporter_code_unsupported' });
        expect(supporterCodeApplyError('supporter_code_unsupported')).toBe(t('planSurface.codeUnsupported'));
        expect(lookups).toEqual([]);
        expect(stored).toEqual([]);
    });

    it('applies a pasted code and closes, and says why a wrong one cannot apply without leaving the field', async () => {
        const onClose = vi.fn();
        let chrome: CustomModalChromeConfig | null = null;
        const screen = await renderScreen(<PasteSupporterCodeModal onClose={onClose} setChrome={(next) => { chrome = next; }} />);
        const field = () => screen.root.find((node) => node.props.testID === 'paste-supporter-code-input' && typeof node.props.onChangeText === 'function');
        // The footer's Apply lives in the card chrome the modal host draws.
        const pressApply = async () => {
            const footer = await renderScreen(<>{(chrome as { footer?: React.ReactNode } | null)?.footer}</>);
            await footer.pressByTestIdAsync('paste-supporter-code-apply');
            await flush();
        };

        await act(async () => { field().props.onChangeText('not a code'); });
        await pressApply();
        expect(field().props.error).toBeTruthy();
        expect(lookups).toEqual([]);
        expect(onClose).not.toHaveBeenCalled();

        const unknownCode = 'cd34'.repeat(8);
        await act(async () => { field().props.onChangeText(unknownCode); });
        await pressApply();
        expect(field().props.error).toBeTruthy();
        expect(lookups).toEqual([unknownCode]);
        expect(stored).toEqual([]);
        expect(onClose).not.toHaveBeenCalled();

        await act(async () => { field().props.onChangeText(CODE); });
        await pressApply();
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(stored).toEqual([{ code: CODE, facts }]);
    });
});
