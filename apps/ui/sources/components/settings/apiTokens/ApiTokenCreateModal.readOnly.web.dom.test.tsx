// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema, isApiTokenGrantActionAllowedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { AccountApiTokenSummaryV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installWebLayoutBridge } from '@/dev/testkit/render/measureWebLayout';
import { CustomModal } from '@/modal/components/CustomModal';
import { ApiTokenCreateModal } from './ApiTokenCreateModal';
import {
    apiTokenReadWireFixture,
    createApiTokenSettingsControllerHarness,
    disposeApiTokenSettingsControllerHarnesses,
} from './apiTokenSettingsControllerTestHarness';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, fontScale: 1, scale: 1 }));
vi.mock('react-native', async () => {
    const native = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return {
        ...native,
        Dimensions: { ...native.Dimensions, get: () => viewport },
        useWindowDimensions: () => viewport,
    };
});
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, memoizeItems: true }));

installWebLayoutBridge();
afterEach(disposeApiTokenSettingsControllerHarnesses);

it.each(['create', 'editAccess'] as const)('submits Read only directly after an inline Ask first rule in %s', async (mode) => {
    const grant = ApiTokenGrantV1Schema.parse({
        ...API_TOKEN_FULL_GRANT_V1,
        actions: { families: [], ids: ['session.stop'] },
    });
    const token = AccountApiTokenSummaryV1Schema.parse(apiTokenReadWireFixture({
        tokenId: '11111111-1111-4111-8111-111111111111',
        label: 'Limited key', displayPrefix: 'hap_v1_11111111',
        createdAt: '2026-08-20T12:00:00.000Z', lastUsedAt: null, expiresAt: null,
        hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
        grant, parentTokenId: null, activeChildCount: 0, embedConfig: null,
    }));
    const edit = mode === 'editAccess';
    const { controller, requests, readRow } = await createApiTokenSettingsControllerHarness({
        mode: 'plain', rows: edit ? [token] : [],
    });
    if (edit) {
        await controller.refresh();
        expect(controller.beginAccessEdit(token.tokenId)).toBe(true);
    } else {
        controller.setCreateDraft({ label: 'Limited key', access: 'limited', expiryPreset: '30d', grant });
    }

    const { storage } = await import('@/sync/domains/state/storageStore');
    const machineId = 'selected-computer';
    storage.getState().applyMachines([createMachineFixture({ id: machineId })]);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<CustomModal
            config={{ id: 'token-modal', type: 'custom', component: ApiTokenCreateModal, props: { controller, mode } }}
            onClose={() => {}}
            visible
        />));
        const element = (testID: string) => {
            const node = document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
            expect(node, testID).not.toBeNull();
            return node!;
        };
        const press = async (testID: string) => {
            const node = element(testID);
            await act(async () => node.click());
        };
        if (!edit) await press('settings-api-tokens-create-continue');
        await press('api-token-grant-targets');
        await press('api-token-grant-targets-scope-only');
        await press(`api-token-grant-machine:${machineId}`);
        await press('api-token-grant-picker-done');

        await press('api-token-grant-actions');
        await press('api-token-grant-actions-choice:open');
        await press('api-token-grant-actions-picker.filter:selected');
        await press('action-picker.mode:session.stop:ask_first');
        const state = controller.getState();
        expect((edit ? state.accessEdit?.grant : state.createDraft.grant)?.actionPolicy?.['session.stop'])
            .toEqual({ approvalRequiredSurfaces: ['api', 'mcp'] });
        await press('api-token-grant-picker-done');

        await press('api-token-grant-actions');
        await press('api-token-grant-actions-choice:readOnly');
        expect(element('api-token-grant-actions-choice:readOnly').getAttribute('aria-checked')).toBe('true');
        await press('api-token-grant-picker-done');

        const submit = edit ? 'settings-api-tokens-edit-save' : 'settings-api-tokens-create-submit';
        expect(element(submit).getAttribute('aria-disabled')).not.toBe('true');
        await press(submit);
        const writes = requests.filter(({ path }) => path === '/v1/auth/api-tokens/create' || path === '/v1/auth/api-tokens/update');
        expect(writes.map(({ path }) => path)).toEqual([`/v1/auth/api-tokens/${edit ? 'update' : 'create'}`]);
        const submitted = ApiTokenGrantV1Schema.parse(writes[0]?.body.grant);
        expect(submitted).toEqual({
            ...API_TOKEN_FULL_GRANT_V1,
            approvalProfile: { profileId: READ_ONLY_APPROVAL_PROFILE_ID },
            targets: { sessions: [], machines: [machineId] },
        });
        expect(readRow(String(writes[0]?.body.tokenId))?.grant).toEqual(submitted);
        expect(isApiTokenGrantActionAllowedV1(submitted, 'session.status.get')).toBe(true);
        expect(isApiTokenGrantActionAllowedV1(submitted, 'session.stop')).toBe(false);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        controller.retire();
    }
});
