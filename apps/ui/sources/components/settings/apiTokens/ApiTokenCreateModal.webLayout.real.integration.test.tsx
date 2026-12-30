// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { AccountApiTokenSummaryV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { CustomModal } from '@/modal/components/CustomModal';
import { t } from '@/text';
import { ApiTokenCreateModal } from './ApiTokenCreateModal';
import {
    apiTokenReadWireFixture,
    createApiTokenSettingsControllerHarness,
    disposeApiTokenSettingsControllerHarnesses,
} from './apiTokenSettingsControllerTestHarness';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
    // The native animation SDK is a boundary, but its host views must retain
    // real RNW layout instead of the renderer testkit's symbolic element names.
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();
// jsdom has no element scrollBy; the real Legend runtime scrolls the Action list with it (a platform gap, not app logic).
Object.defineProperty(HTMLElement.prototype, 'scrollBy', { configurable: true, value(this: HTMLElement, options: ScrollToOptions) {
    this.scrollLeft += options.left ?? 0;
    this.scrollTop += options.top ?? 0;
    this.dispatchEvent(new Event('scroll'));
} });

describe('API token modal browser layout', () => {
    afterEach(disposeApiTokenSettingsControllerHarnesses);
    it('saves the remaining Session target after removing a missing one', async () => {
        const grant = ApiTokenGrantV1Schema.parse({
            ...API_TOKEN_FULL_GRANT_V1,
            targets: { sessions: ['deleted-session', 'other-session'], machines: [] },
        });
        const token = AccountApiTokenSummaryV1Schema.parse(apiTokenReadWireFixture({
            tokenId: '11111111-1111-4111-8111-111111111111',
            label: 'Limited key', displayPrefix: 'hap_v1_11111111',
            createdAt: '2026-08-20T12:00:00.000Z', lastUsedAt: null, expiresAt: null,
            hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            grant, parentTokenId: null, activeChildCount: 0, embedConfig: null,
        }));
        const { controller, readRow } = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [token] });
        await controller.refresh();
        expect(controller.beginAccessEdit(token.tokenId)).toBe(true);
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        try {
            await act(async () => root.render(<CustomModal
                config={{ id: 'token-modal', type: 'custom', component: ApiTokenCreateModal, props: { controller, mode: 'editAccess' } }}
                onClose={() => {}}
                visible
            />));
            const press = async (testID: string) => {
                const element = document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
                expect(element, testID).not.toBeNull();
                await act(async () => element!.click());
            };
            await press('api-token-grant-targets');
            const missing = document.querySelector('[data-testid="api-token-grant-session:deleted-session"]');
            expect(missing?.textContent).toContain(t('settings.session'));
            await press('api-token-grant-session:deleted-session');
            await press('api-token-grant-picker-done');
            await press('settings-api-tokens-edit-save');
            expect(readRow(token.tokenId)?.grant).toEqual({ ...grant, targets: { sessions: ['other-session'], machines: [] } });
        } finally {
            await act(async () => root.unmount());
            host.remove();
            controller.retire();
        }
    });

    it('saves the full grant after clearing and undoing stored Off and Ask first rules', async () => {
        const grant = ApiTokenGrantV1Schema.parse({
            ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: ['artifact.list', 'session.list', 'scm.worktree.remove'] },
            actionPolicy: {
                'artifact.list': { enabled: false },
                'session.list': { disabledSurfaces: ['api'] },
                'scm.worktree.remove': { approvalRequiredSurfaces: ['mcp'] },
            },
        });
        const token = AccountApiTokenSummaryV1Schema.parse(apiTokenReadWireFixture({
            tokenId: '11111111-1111-4111-8111-111111111111',
            label: 'Limited key', displayPrefix: 'hap_v1_11111111',
            createdAt: '2026-08-20T12:00:00.000Z', lastUsedAt: null, expiresAt: null,
            hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            grant, parentTokenId: null, activeChildCount: 0, embedConfig: null,
        }));
        const { controller, readRow } = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [token] });
        await controller.refresh();
        expect(controller.beginAccessEdit(token.tokenId)).toBe(true);
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        try {
            await act(async () => root.render(<CustomModal
                config={{ id: 'token-modal', type: 'custom', component: ApiTokenCreateModal, props: { controller, mode: 'editAccess' } }}
                onClose={() => {}}
                visible
            />));
            const press = async (testID: string) => {
                const element = document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
                expect(element, testID).not.toBeNull();
                await act(async () => element!.click());
            };
            // Make an independent edit so Save still writes after Undo restores the prior selection.
            const approve = document.querySelector<HTMLElement>('[data-testid="api-token-grant-approve-switch"]');
            expect(approve).not.toBeNull();
            await act(async () => approve!.click());
            const beforeClear = { ...grant, approve: !grant.approve };
            expect(controller.getState().accessEdit?.grant).toEqual(beforeClear);
            await press('api-token-grant-actions');
            await press('api-token-grant-actions-choice:custom');
            const picker = 'api-token-grant-actions-picker';
            await press(`${picker}.filter:selected`);
            await press(`${picker}.summary.select-results`);
            expect(controller.getState().accessEdit?.grant.actions?.ids).toEqual([]);
            await press(`${picker}.summary.undo`);
            await press('api-token-grant-picker-done');
            await press('settings-api-tokens-edit-save');
            expect(readRow(token.tokenId)?.grant).toEqual(beforeClear);
        } finally {
            await act(async () => root.unmount());
            host.remove();
            controller.retire();
        }
    });

    it.each([
        { width: 390, height: 844, mode: 'create' as const },
        { width: 1440, height: 1000, mode: 'create' as const },
        { width: 390, height: 844, mode: 'editAccess' as const },
        { width: 1440, height: 1000, mode: 'editAccess' as const },
    ])('keeps $mode actions visible and its form within a $width-pixel viewport', async (viewport) => {
        // The browser viewport is a platform boundary. Let real RNW Dimensions
        // observe its DOM inputs and resize event rather than replacing its logic.
        const viewportProperties = [
            { target: document.documentElement, key: 'clientWidth', value: viewport.width },
            { target: document.documentElement, key: 'clientHeight', value: viewport.height },
            { target: window.screen, key: 'width', value: viewport.width },
            { target: window.screen, key: 'height', value: viewport.height },
        ];
        const previousDescriptors = viewportProperties.map(({ target, key }) => Object.getOwnPropertyDescriptor(target, key));
        for (const { target, key, value } of viewportProperties) Object.defineProperty(target, key, { configurable: true, value });
        window.dispatchEvent(new Event('resize'));
        // Private labels are read envelopes (263571943a8), and opening them uses
        // the real Account scope through the shared controller harness.
        const token = AccountApiTokenSummaryV1Schema.parse(apiTokenReadWireFixture({
            tokenId: '11111111-1111-4111-8111-111111111111',
            label: 'Leads dashboard', displayPrefix: 'hap_v1_11111111',
            createdAt: '2026-08-20T12:00:00.000Z', lastUsedAt: null, expiresAt: null,
            hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 2, embedConfig: null,
        }));
        const { controller } = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [token] });
        controller.setCreateDraft({ label: 'Leads dashboard', access: 'limited', expiryPreset: '30d' });
        if (viewport.mode === 'editAccess') {
            await controller.refresh();
            expect(controller.beginAccessEdit(token.tokenId)).toBe(true);
        }
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        try {
            await act(async () => root.render(<CustomModal
                config={{ id: 'token-modal', type: 'custom', component: ApiTokenCreateModal, props: { controller, mode: viewport.mode } }}
                onClose={() => {}}
                visible
            />));
            const layout = await measureWebLayout(document.body, { viewport });
            const edit = viewport.mode === 'editAccess';
            const card = layout.rect(edit ? 'settings-api-tokens-edit-modal' : 'settings-api-tokens-create-modal');
            const footer = layout.rect('modal-card-footer');
            const action = layout.rect(edit ? 'settings-api-tokens-edit-save' : 'settings-api-tokens-create-submit');
            expect(card.left).toBeGreaterThanOrEqual(0);
            expect(card.right).toBeLessThanOrEqual(viewport.width);
            expect(card.bottom).toBeLessThanOrEqual(viewport.height);
            expect(footer.bottom).toBeLessThanOrEqual(viewport.height);
            expect(footer.bottom).toBeLessThanOrEqual(card.bottom);
            expect(action.height).toBeGreaterThan(0);
            expect(action.top).toBeGreaterThanOrEqual(footer.top);
            expect(action.bottom).toBeLessThanOrEqual(footer.bottom);
            if (viewport.width === 390) {
                // Both phone tasks use the canonical edge-to-edge sheet and retain their field width.
                expect(card.left).toBe(0);
                expect(card.width).toBe(viewport.width);
                expect(layout.rect(edit ? 'settings-api-tokens-edit-editor' : 'settings-api-tokens-create-label').right).toBeLessThanOrEqual(card.right);
            } else {
                expect(card.left).toBeGreaterThan(0);
                expect(card.right).toBeLessThan(viewport.width);
            }

            const press = async (testID: string) => {
                const element = document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
                expect(element, testID).not.toBeNull();
                await act(async () => element!.click());
            };
            await press('api-token-grant-actions');
            await press('api-token-grant-actions-choice:custom');

            const picker = 'api-token-grant-actions-picker';
            const options = { viewport, settle: (replay: () => Promise<void>) => act(replay) };
            const open = await measureWebLayout(document.body, options);
            const cardId = edit ? 'settings-api-tokens-edit-modal' : 'settings-api-tokens-create-modal';
            const rows = open.rect(`${picker}.list:bodyVirtualizedList`);
            const summary = open.rect(`${picker}.summary`);
            const done = open.rect('api-token-grant-picker-done');
            // Editing keeps one height; the create sheet's list step takes its own.
            if (edit) expect(open.rect(cardId).height).toBeCloseTo(card.height, 0);
            expect(rows.height).toBeGreaterThan(0);
            expect(rows.bottom).toBeCloseTo(summary.top, 0);
            const belowSummary = open.rect('modal-card-footer').top - summary.bottom;
            // The create sheet's footer brings its own air above the buttons.
            if (edit) expect(belowSummary).toBeCloseTo(24, 0);
            else expect(belowSummary).toBeGreaterThanOrEqual(-0.5);
            expect(done.bottom).toBeLessThanOrEqual(open.rect(cardId).bottom);

            const search = document.querySelector<HTMLInputElement>(`[data-testid="${picker}.search"]`)!;
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'zzzzzzzzzz');
                search.dispatchEvent(new Event('input', { bubbles: true }));
            });
            const noMatches = t('actionPicker.noMatches');
            const empty = await measureWebLayout(document.body, { ...options, texts: [noMatches] });
            expect(empty.textRects(noMatches)[0]?.left).toBeCloseTo(rows.left, 0);
        } finally {
            await act(async () => root.unmount());
            host.remove();
            controller.retire();
            viewportProperties.forEach(({ target, key }, index) => {
                const descriptor = previousDescriptors[index];
                if (descriptor) Object.defineProperty(target, key, descriptor);
                else Reflect.deleteProperty(target, key);
            });
            window.dispatchEvent(new Event('resize'));
        }
    });
});
