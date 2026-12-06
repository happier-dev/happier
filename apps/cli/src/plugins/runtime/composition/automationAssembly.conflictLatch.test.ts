import { AxiosHeaders, type AxiosResponse } from 'axios';
import credentialAxios from '@/api/client/credentialAxios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1,
    AutomationEventStoredDefinitionsReadResultV1Schema,
} from '@happier-dev/protocol/automations/event';
import type { PluginMachineMaterializationRefV1 } from '@happier-dev/protocol';
import * as publisherProof from '@/plugins/installations/publisherProof';
import { assembleAutomationRuntime } from './automationAssembly';

function httpResponse<T>(data: T): AxiosResponse<T> {
    return {
        data,
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(),
        config: { headers: new AxiosHeaders() },
    };
}

function make409(code: string) {
    const error = Object.assign(new Error(`Request failed with status code 409`), {
        isAxiosError: true,
        response: { status: 409, data: { error: code } },
    });
    return error;
}

afterEach(() => vi.restoreAllMocks());

describe('assembleAutomationRuntime caller conflict latching', () => {
    it('keeps caller_materialization_not_current parked across generic catalog invalidations and recovers on full invalidation', async () => {
        const pluginId = 'happier.machine.services';
        const caller: PluginMachineMaterializationRefV1 = {
            pluginId,
            machineId: 'machine-1',
            materializationId: `daemon-selected:${pluginId}`,
        };
        const controller = new AbortController();
        const credentials = {
            token: 'fixture.' + Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url') + '.sig',
            encryption: null,
        };
        let conflictActive = true;
        let readCount = 0;

        vi.spyOn(publisherProof, 'createDefaultPluginInstallationPublisherHeader').mockResolvedValue('publisher-proof');
        vi.spyOn(credentialAxios, 'post').mockImplementation(async (url) => {
            if (!String(url).endsWith(AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1)) {
                throw new Error(`Unexpected POST ${String(url)}`);
            }
            readCount += 1;
            if (conflictActive) throw make409('caller_materialization_not_current');
            return httpResponse(AutomationEventStoredDefinitionsReadResultV1Schema.parse({
                kind: 'page',
                revision: '3',
                nextCursor: null,
                eventDeclarationRelease: {
                    release: { pluginId, version: '1.0.0' },
                    archiveDigestSha256: `sha256:${'b'.repeat(64)}`,
                },
                definitions: [],
            }));
        });
        vi.spyOn(credentialAxios, 'get').mockImplementation(async (url) => {
            if (String(url).endsWith('/v1/account/encryption/currentness')) {
                return httpResponse({
                    mode: 'plain',
                    version: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: 1,
                    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
                });
            }
            throw new Error(`Unexpected GET ${String(url)}`);
        });

        const assembly = assembleAutomationRuntime({
            credentials,
            activationTargets: [{
                pluginId,
                manifest: {
                    id: pluginId,
                    version: '1.0.0',
                    contributes: {
                        events: [{
                            kind: 'event',
                            localId: 'machine-offline',
                            automation: {
                                eligible: true,
                                source: { supportedObservationTransports: ['checkpointedPull'] },
                            },
                        }],
                    },
                },
            } as never],
            activatedPluginIds: new Set([pluginId]),
            resolveCurrentMaterialization: (id) => (id === pluginId ? caller : null),
            readPluginOccurrenceId: (id) => (id === pluginId ? 'occ-1' : null),
            readPluginSourceCustody: (id) => (id === pluginId
                ? { kind: 'managed', immutableGenerationId: 'gen-1', installSource: 'archive' }
                : null),
            resolveConsumerLifecycle: () => ({ isCurrent: () => true, retirementSignal: controller.signal }),
            revalidateCallerMaterialization: async () => true,
            revalidateCallerOccurrence: async () => true,
        });

        // Initial eager startup read hits 409 caller_materialization_not_current (1 read).
        await assembly.refreshActivatedPlugin();
        expect(readCount).toBe(1);

        // Generic catalog invalidation (preserveCallerConflict: true) + refreshSourceDefinitions must produce 0 extra reads.
        assembly.invalidateSourceDefinitions(undefined, { preserveCallerConflict: true });
        await assembly.refreshSourceDefinitions();
        expect(readCount).toBe(1);

        // Reconnect / plugin-scoped invalidation clears the conflict latch and recovers cleanly.
        conflictActive = false;
        assembly.invalidateSourceDefinitions([pluginId]);
        await assembly.refreshSourceDefinitions([pluginId]);
        expect(readCount).toBe(2);
    });
});
