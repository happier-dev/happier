import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { buildSettingArtifacts } from '@happier-dev/protocol/settings/registry/buildSettingArtifacts';
import * as protocolAccountSettings from '@happier-dev/protocol/account/settings/accountSettings';
import * as sessionWorkflowHeadline from '@happier-dev/protocol/sessions/work/workflow/sessionWorkflowActivityHeadlineV1';
import * as sessionSharedMetadata from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { selectSavedSecretReferenceSettingsV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { settingsDefaults, settingsParse, SUPPORTED_SCHEMA_VERSION } from './settings';
import { projectSavedSecretReferenceSettings } from '@/sync/store/domains/settingsSavedSecretReferences';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Session } from '@/sync/domains/state/storageTypes';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('W22-B J1 cold-boot settings & sessionSnapshot cost contracts', () => {
    it('defers resolveParsedDefault in buildSettingArtifacts without eagerly touching lazy schemas', () => {
        let schemaTouched = 0;
        let defaultResolved = 0;
        const inner = z.boolean();
        const lazySchemaProxy = new Proxy(inner, {
            get(target, prop, receiver) {
                schemaTouched += 1;
                return Reflect.get(target, prop, receiver);
            },
        });
        const artifacts = buildSettingArtifacts({
            flagA: {
                schema: lazySchemaProxy,
                default: false,
                resolveParsedDefault: () => {
                    defaultResolved += 1;
                    return false;
                },
                description: 'Lazy default flag',
                storageScope: 'account',
            },
            flagB: {
                schema: lazySchemaProxy,
                default: true,
                resolveParsedDefault: () => {
                    defaultResolved += 1;
                    return true;
                },
                description: 'Unused lazy default flag',
                storageScope: 'account',
            },
        });

        expect(schemaTouched).toBe(0);
        expect(defaultResolved).toBe(0);
        expect(artifacts.defaults.flagA).toBe(false);
        expect(defaultResolved).toBe(1);
        // Memoized on repeat reads.
        expect(artifacts.defaults.flagA).toBe(false);
        expect(defaultResolved).toBe(1);
        expect(schemaTouched).toBe(0);
    });

    it('fast-paths clean persisted settings in settingsParse with 0 full accountSettingsParse calls and fails closed on malformed/migrating inputs', () => {
        const parseSpy = vi.spyOn(protocolAccountSettings, 'accountSettingsParse');
        try {
            // Clean persisted startup settings with canonical schemaVersion and a few scalar overrides.
            const cleanInput = {
                schemaVersion: SUPPORTED_SCHEMA_VERSION,
                analyticsOptOut: true,
                preferredLanguage: 'en',
                wrapChatCodeBlocks: true,
            };
            const fastParsed = settingsParse(cleanInput);
            expect(parseSpy).toHaveBeenCalledTimes(0);
            expect(fastParsed.analyticsOptOut).toBe(true);
            expect(fastParsed.preferredLanguage).toBe('en');
            expect(fastParsed.wrapChatCodeBlocks).toBe(true);
            expect(fastParsed.schemaVersion).toBe(SUPPORTED_SCHEMA_VERSION);

            // Exact parity with full protocol parse path (verified via unknown key probe that forces full parse).
            const fullParsed = settingsParse({ ...cleanInput, __parityProbe__: 1 }) as Record<string, unknown>;
            expect(parseSpy).toHaveBeenCalledTimes(1);
            const { __parityProbe__: _ignored, ...fullWithoutProbe } = fullParsed;
            expect(fastParsed).toEqual(fullWithoutProbe);

            // Fail-closed: malformed field value must fall back to full protocol recovery.
            parseSpy.mockClear();
            const malformed = settingsParse({
                schemaVersion: SUPPORTED_SCHEMA_VERSION,
                analyticsOptOut: 'not-a-boolean',
            });
            expect(parseSpy).toHaveBeenCalledTimes(1);
            expect(malformed.analyticsOptOut).toBe(false);

            // Fail-closed: older schemaVersion must fall back to full migration path.
            parseSpy.mockClear();
            settingsParse({
                schemaVersion: 1,
                analyticsOptOut: true,
            });
            expect(parseSpy.mock.calls.length).toBeGreaterThanOrEqual(1);

            // Startup saved-secret projection on settingsDefaults produces the exact default reference set.
            const refs = projectSavedSecretReferenceSettings(settingsDefaults);
            expect(refs).toEqual(selectSavedSecretReferenceSettingsV1({ ...settingsDefaults }));
        } finally {
            parseSpy.mockRestore();
        }
    });

    it('avoids JSON.stringify and undefined workflow-headline Zod parses in buildSessionListRenderableFromSession', () => {
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const workflowParseSpy = vi.spyOn(sessionWorkflowHeadline.SessionWorkflowActivityHeadlineV1Schema, 'safeParse');
        const sharedParseSpy = vi.spyOn(sessionSharedMetadata.SessionSharedMetadataV1Schema, 'safeParse');
        try {
            const metadata = {
                v: 1,
                path: '/repo/app',
                host: 'devbox',
                flavor: 'claude',
            };
            const baseSession = {
                id: 'sess-w22b-1',
                seq: 10,
                createdAt: 1000,
                updatedAt: 2000,
                active: true,
                activeAt: 2000,
                metadata,
                metadataLayoutVersion: 1,
                metadataVersion: 2,
                agentState: null,
                agentStateVersion: 1,
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
                encryptionMode: 'e2ee',
            } as unknown as Session;

            const first = buildSessionListRenderableFromSession(baseSession);
            const second = buildSessionListRenderableFromSession(baseSession, first);

            expect(stringifySpy).toHaveBeenCalledTimes(0);
            expect(workflowParseSpy).toHaveBeenCalledTimes(0);
            // Layout-1 shared metadata is parsed at most once for the same immutable metadata object.
            expect(sharedParseSpy.mock.calls.length).toBeLessThanOrEqual(1);
            expect(second.id).toBe('sess-w22b-1');
        } finally {
            stringifySpy.mockRestore();
            workflowParseSpy.mockRestore();
            sharedParseSpy.mockRestore();
        }
    });
});
