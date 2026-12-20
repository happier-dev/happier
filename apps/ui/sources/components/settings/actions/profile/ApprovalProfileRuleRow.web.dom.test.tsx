// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { resolveProfiledActionsSettingsV1, type ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { buildActionSettingsEntry } from '../buildActionSettingsEntries';
import { ApprovalProfileRuleRow } from './ApprovalProfileRuleRow';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@hugeicons/react-native', () => ({ HugeiconsIcon: () => null }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('keeps the narrow rule’s Reset and Mode controls outside the navigation target', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const actionId = 'artifact.get';
    const account = normalizeActionsSettingsV1({ v: 1 });
    const profile: ApprovalProfileV1 = {
        id: 'p', name: 'External assistant', unlistedDefault: 'off', actions: { [actionId]: { enabled: true } },
    };
    const { settings } = resolveProfiledActionsSettingsV1(account, profile.id, {
        boundProfile: { profile, resolution: { status: 'available', requestedId: profile.id } },
    });
    const entry = buildActionSettingsEntry({
        actionId, settings,
        availability: {
            executionRunsEnabled: true, memorySearchEnabled: true, voiceEnabled: true,
            sessionHandoffEnabled: true, voiceShareDeviceInventory: true,
        },
    });
    if (!entry) throw new Error('Artifact read is missing from the Action catalog');
    const onOpen = vi.fn();
    const onReset = vi.fn();
    const onChoose = vi.fn();
    const control = (suffix = '') => {
        const element = host.querySelector<HTMLElement>(`[data-testid="settings-actions:action:${actionId}${suffix}"]`);
        if (!element) throw new Error(`Missing Action control ${suffix}`);
        return element;
    };
    try {
        await act(async () => root.render(<ApprovalProfileRuleRow entry={entry} narrowLayout reset={false} statusText={() => ''}
            context={{ account, profile, settings, scmRemoteConfirmPolicy: undefined, readOnly: false, onOpen, onReset, onChoose }} />));
        const navigation = control();
        const reset = control(':reset');
        const off = control(':mode:off');
        expect(navigation.contains(reset)).toBe(false);
        expect(navigation.contains(off)).toBe(false);
        await act(async () => reset.click());
        await act(async () => off.click());
        expect(onReset).toHaveBeenCalledWith(actionId);
        expect(onChoose).toHaveBeenCalledWith(actionId, expect.anything(), 'off');
        expect(onOpen).not.toHaveBeenCalled();
        await act(async () => navigation.click());
        expect(onOpen).toHaveBeenCalledWith(actionId);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
