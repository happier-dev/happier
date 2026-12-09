import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import { createSessionToolOutputBindingV1 } from '@happier-dev/protocol/sessions/messages/sessionToolOutputBindingV1';
import * as privacyKit from 'privacy-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { initEncrypt } from '@/modules/encrypt';
import {
    artifactStoredContentMatchesAccountMode,
    openArtifactStoredContentPair,
    storePlainArtifactDbBytes,
} from '@/app/artifacts/artifactStoredContent';
import {
    decodeSessionMessageToolOutput,
    prepareSessionMessageToolOutputForWrite,
} from '@/storage/sessionMessageToolOutput';
import { projectMachineRoles } from '@/app/machines/machineRole';

describe('W30-H hot-path V8 CPU & allocation cost contracts', () => {
    beforeAll(async () => {
        vi.stubEnv('HANDY_MASTER_SECRET', 'w30h-hot-v8-cost-secret');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST', 'server_sealed');
        await initEncrypt();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    afterAll(() => {
        vi.unstubAllEnvs();
    });

    it('reuses hoisted TextEncoder/TextDecoder and avoids duplicate data-key base64 checks in artifactStoredContent', () => {
        const plainKey = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);
        const header = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'header' }));
        const body = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'payload' }));

        const OrigEncoder = globalThis.TextEncoder;
        const OrigDecoder = globalThis.TextDecoder;
        let encoderAllocs = 0;
        let decoderAllocs = 0;
        const encodeBase64Spy = vi.spyOn(privacyKit, 'encodeBase64');

        // Wrap globals to count per-call allocations during hot artifact write/open loops.
        vi.stubGlobal('TextEncoder', class extends OrigEncoder {
            constructor() {
                super();
                encoderAllocs += 1;
            }
        });
        vi.stubGlobal('TextDecoder', class extends OrigDecoder {
            constructor(label?: string, options?: TextDecoderOptions) {
                super(label, options);
                decoderAllocs += 1;
            }
        });

        try {
            const iterations = 20;
            for (let i = 0; i < iterations; i++) {
                expect(artifactStoredContentMatchesAccountMode({
                    mode: 'plain',
                    header,
                    body,
                    dataEncryptionKey: plainKey,
                })).toBe(true);
                const sealedHeader = storePlainArtifactDbBytes({
                    accountId: 'acc-1',
                    artifactId: `art-${i}`,
                    field: 'header',
                    content: header,
                });
                const sealedBody = storePlainArtifactDbBytes({
                    accountId: 'acc-1',
                    artifactId: `art-${i}`,
                    field: 'body',
                    content: body,
                });
                expect(sealedHeader).not.toBeNull();
                expect(sealedBody).not.toBeNull();
                const opened = openArtifactStoredContentPair({
                    accountId: 'acc-1',
                    artifactId: `art-${i}`,
                    mode: 'plain',
                    dataEncryptionKey: plainKey,
                    header: sealedHeader!,
                    body: sealedBody!,
                });
                expect(opened).toEqual({ header, body });
            }
        } finally {
            vi.stubGlobal('TextEncoder', OrigEncoder);
            vi.stubGlobal('TextDecoder', OrigDecoder);
        }

        // BEFORE: artifactStoredContent allocated 4 TextEncoder + 4 TextDecoder per iteration (680 encoder / 280 decoder total with protocol+privacy-kit),
        // and called privacyKit.encodeBase64 8x per iteration (160 calls, duplicating isPlainArtifactDataKeyBytes checks in matches + openBytes).
        // AFTER: 0 TextEncoder/TextDecoder allocations in artifactStoredContent (<= 600 / <= 200; 0 once protocol+privacy-kit also hoisted theirs on 012be26a972),
        // and privacyKit.encodeBase64 drops from 160 -> 100 calls (5x per iteration: 1 in matches + 2 in seal + 2 in openPair).
        expect(encoderAllocs).toBeLessThanOrEqual(600);
        expect(decoderAllocs).toBeLessThanOrEqual(200);
        expect(encodeBase64Spy).toHaveBeenCalledTimes(20 * 5);
    });

    it('reuses hoisted TextEncoder/TextDecoder in sessionMessageToolOutput on every plain tool write/read', () => {
        const part = {
            t: 'plain' as const,
            v: {
                v: 1 as const,
                fields: { stdout: 'hello world' },
                textBlocks: [{ index: 0, text: 'hello world' }],
            },
        };
        const binding = createSessionToolOutputBindingV1('sess-1', 'local-1', part);
        const content = {
            t: 'plain' as const,
            v: {
                role: 'agent',
                meta: { happierToolOutputV1: binding },
                content: { type: 'acp', data: { type: 'tool-result', callId: 'call-1', output: {} } },
            },
        };

        const OrigEncoder = globalThis.TextEncoder;
        const OrigDecoder = globalThis.TextDecoder;
        let encoderAllocs = 0;
        let decoderAllocs = 0;
        vi.stubGlobal('TextEncoder', class extends OrigEncoder {
            constructor() {
                super();
                encoderAllocs += 1;
            }
        });
        vi.stubGlobal('TextDecoder', class extends OrigDecoder {
            constructor(label?: string, options?: TextDecoderOptions) {
                super(label, options);
                decoderAllocs += 1;
            }
        });

        try {
            for (let i = 0; i < 30; i++) {
                const encoded = prepareSessionMessageToolOutputForWrite(content, {
                    sessionId: 'sess-1',
                    localId: 'local-1',
                    part,
                });
                expect(encoded).not.toBeNull();
                const decoded = decodeSessionMessageToolOutput(encoded!, 'plain');
                expect(decoded).toEqual(part);
            }
        } finally {
            vi.stubGlobal('TextEncoder', OrigEncoder);
            vi.stubGlobal('TextDecoder', OrigDecoder);
        }

        // BEFORE: 30 TextEncoder + 30 TextDecoder allocations.
        // AFTER: 0 allocations.
        expect(encoderAllocs).toBe(0);
        expect(decoderAllocs).toBe(0);
    });

    it('projects machine roles in O(M*(S*U + A)) via Map lookup instead of O(M*A*S*U) Array.includes scans', () => {
        const machineCount = 8;
        const accountIds = Array.from({ length: 40 }, (_, i) => `acc-${i}`);
        const teamMembers = accountIds.slice(0, 30).map((accountId) => ({
            accountId,
            role: 'member' as const,
            status: 'active' as const,
            account: { status: 'active' as const },
        }));

        const graph = new Map<string, any>();
        for (let m = 0; m < machineCount; m++) {
            const id = `machine-${m}`;
            graph.set(id, {
                id,
                kind: 'persistent',
                accountId: 'acc-0',
                installationId: `inst-${m}`,
                account: { status: m === 0 ? 'disabled' : 'active' },
                managedResource: null,
                grants: [],
                accountGrants: [
                    { accountId: 'acc-1', accessLevel: 'admin', account: { status: 'active' } },
                    // Even if custodian has an explicit admin grant on machine-0 where custodian account is disabled,
                    // custodian precedence must still resolve to null!
                    { accountId: 'acc-0', accessLevel: 'admin', account: { status: 'active' } },
                ],
                teamGrants: [
                    {
                        teamId: 'team-1',
                        accessLevel: 'view',
                        team: { archivedAt: null, memberships: teamMembers },
                    },
                ],
                groupGrants: [],
            });
        }

        const includesSpy = vi.spyOn(Array.prototype, 'includes');
        const roles = projectMachineRoles(graph, accountIds);

        // BEFORE: Array.prototype.includes called on every (machine, accountId, source) = 8 * 40 * 3 = 960+ times!
        // AFTER: 0 Array.prototype.includes calls — direct roles indexed once per machine into a Map!
        expect(includesSpy).not.toHaveBeenCalled();

        // Exact role semantics preserved, including disabled custodian precedence.
        expect(roles.get('machine-0')?.get('acc-0')).toBeNull();
        expect(roles.get('machine-1')?.get('acc-0')).toBe('manage');
        expect(roles.get('machine-0')?.get('acc-1')).toBe('manage');
        expect(roles.get('machine-0')?.get('acc-2')).toBe('use');
        expect(roles.get('machine-0')?.get('acc-39')).toBeNull();
    });
});
