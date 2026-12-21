import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyAccountSettingsCompatibilityMigrations } from './parse/accountSettingsCompatibilityMigrations';
import {
    AttentionDeviceOverridesV1Schema,
    deriveAttentionDeviceOverridesV1FromLegacyLocalSettings,
} from './attentionDeviceOverridesV1';
import {
    parseWorkspaceLayout,
    serializeWorkspaceLayout,
} from '@/components/appShell/workspace/workspacePersistence';
import type { WorkspaceState } from '@/components/appShell/workspace/workspaceState';

describe('W89-P7 boot & hydration hot-path cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('W1: applyAccountSettingsCompatibilityMigrations avoids cloning and deep-comparing untouched settings on modern input', () => {
        let largePayloadAccesses = 0;
        const largeProfiles = Array.from({ length: 120 }, (_, i) => ({
            id: `profile-${i}`,
            name: `Profile ${i}`,
        }));
        const modernSettings: Record<string, unknown> = {
            schemaVersion: 8,
            preferredLanguage: 'en',
            serverSelectionActiveTargetKind: 'server',
            serverSelectionActiveTargetId: 'srv-1',
            sessionDefaultPermissionModeByTargetKey: {},
            newSessionDefaultPersistenceModeByTargetKeyV1: {},
            transcriptMessageTimestampDisplayMode: 'hover_web_hidden_mobile',
            featureToggles: {},
        };
        Object.defineProperty(modernSettings, 'largePayload', {
            enumerable: true,
            configurable: true,
            get() {
                largePayloadAccesses += 1;
                return largeProfiles;
            },
        });

        const input: Record<string, unknown> = {
            schemaVersion: 8,
            preferredLanguage: 'en',
            serverSelectionActiveTargetKind: 'server',
            serverSelectionActiveTargetId: 'srv-1',
            sessionDefaultPermissionModeByTargetKey: {},
            newSessionDefaultPersistenceModeByTargetKeyV1: {},
            transcriptMessageTimestampDisplayMode: 'hover_web_hidden_mobile',
            featureToggles: {},
        };

        const { settings: out } = applyAccountSettingsCompatibilityMigrations({
            input,
            settings: modernSettings,
            inputSchemaVersion: 8,
            supportedSchemaVersion: 8,
        });

        expect(out).toBe(modernSettings);
        // Must not clone or deep-compare untouched large properties when no migration modified settings.
        expect(largePayloadAccesses).toBe(0);
    });

    it('W2: deriveAttentionDeviceOverridesV1FromLegacyLocalSettings parses base once without double full-schema re-validation', () => {
        const parseSpy = vi.spyOn(AttentionDeviceOverridesV1Schema, 'parse');

        const derived = deriveAttentionDeviceOverridesV1FromLegacyLocalSettings({
            legacy: {
                localNotificationsEnabled: false,
                localNotificationsShowReady: false,
                activityBadgesEnabled: false,
                widgetsEnabled: false,
                localNotificationsForegroundBehavior: 'silent',
                activitySurfacePrivacyMode: 'title_only',
            },
            base: { v: 1 },
        });

        expect(derived.localNotifications.enabled).toBe(false);
        expect(derived.localNotifications.events.ready).toBe(false);
        expect(derived.badge.enabled).toBe(false);
        expect(derived.widgets.enabled).toBe(false);
        expect(derived.foregroundBehavior).toBe('silent');
        expect(derived.liveActivities.privacyMode).toBe('title_only');
        expect(parseSpy).toHaveBeenCalledTimes(1);
    });

    it('W3: parseWorkspaceLayout avoids O(N) Array.prototype.includes on mru and serializeWorkspaceLayout short-circuits clean layouts', () => {
        const tabCount = 400;
        const tabIds: string[] = [];
        const tabs: Record<string, WorkspaceState['tabs'][string]> = {};
        const fallbackTitlesByTabId: Record<string, string> = {};
        for (let i = 0; i < tabCount; i += 1) {
            const id = `tab-${i}`;
            tabIds.push(id);
            tabs[id] = {
                id,
                target: { kind: 'session', params: { id: `sess-${i}` } },
                pinned: false,
                preview: false,
            };
            fallbackTitlesByTabId[id] = `Session ${i}`;
        }
        const mru = [...tabIds].reverse();
        const layout: WorkspaceState = {
            v: 1,
            tabs,
            groups: {
                g1: {
                    id: 'g1',
                    tabIds,
                    activeTabId: tabIds[0]!,
                    mru,
                },
            },
            root: {
                id: 'g1',
                kind: 'leaf',
                leafKind: 'workspace-group',
                payload: { groupId: 'g1' },
            },
            focusedGroupId: 'g1',
            maximizedGroupId: null,
            fallbackTitlesByTabId,
            tabPairs: [],
            recentlyClosed: [],
        };

        const includesSpy = vi.spyOn(Array.prototype, 'includes');
        let parsed: ReturnType<typeof parseWorkspaceLayout> = null;
        let includesCalls = 0;
        try {
            parsed = parseWorkspaceLayout(layout);
            includesCalls = includesSpy.mock.calls.length;
        } finally {
            includesSpy.mockRestore();
        }
        expect(parsed).not.toBeNull();
        expect(parsed!.groups.g1?.tabIds.length).toBe(tabCount);
        expect(includesCalls).toBe(0);

        const fromEntriesSpy = vi.spyOn(Object, 'fromEntries');
        let serialized: ReturnType<typeof serializeWorkspaceLayout> | null = null;
        let fromEntriesCalls = 0;
        try {
            serialized = serializeWorkspaceLayout(parsed!);
            fromEntriesCalls = fromEntriesSpy.mock.calls.length;
        } finally {
            fromEntriesSpy.mockRestore();
        }
        expect(serialized).not.toBeNull();
        expect(serialized!.groups.g1?.tabIds.length).toBe(tabCount);
        expect(fromEntriesCalls).toBe(0);
    });
});
