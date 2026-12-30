import { describe, expect, it } from 'vitest';
import {
    DAEMON_PROJECTION_SECTION_FRAME_BYTES,
    DAEMON_PROJECTION_SECTION_STALE_CODE,
    PluginProjectionV2Schema,
    buildDeferredDaemonProjectionSections,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { readDeferredProjection } from './machineProjectionSections';

describe('W55-D deferred Machine projection frame packing cost contract', () => {
    it('eliminates omitted-peer tail RPC waves under realistic nested-JSON plugin bodies and async latency', async () => {
        // Realistic bundled-shape mix: nested JSON schemas & descriptions (heavy \" escaping in carrier chunks)
        // across small (1-2 KiB) and large (14-26 KiB) plugin bodies, matching live QA openrouter-mounted-live.jsonl:274.
        const pluginCount = 24;
        const plugins = Array.from({ length: pluginCount }, (_, index) => `qa.live-${index}`);
        const projection = PluginProjectionV2Schema.parse({
            v: 2,
            generation: 11,
            installedPackagesById: Object.fromEntries(plugins.map(id => [id, {
                id,
                displayName: `Plugin "${id}"`,
                enabled: true,
                occurrenceId: `${id}:11`,
                source: { kind: 'local', locator: `/plugins/${id}` },
            }])),
            actionsById: Object.fromEntries(plugins.flatMap((pluginId, pluginIndex) => {
                // Mix of heavy plugins (index % 3 === 0 -> ~18-24 KiB each) and light plugins (~1.5 KiB each).
                const actionCount = pluginIndex % 3 === 0 ? 10 : 1;
                return Array.from({ length: actionCount }, (_, actionIndex) => {
                    const id = `op-${actionIndex}`;
                    const desc = JSON.stringify({
                        summary: `Execute "${pluginId}/${id}" with "quoted" args`,
                        schema: {
                            type: 'object',
                            properties: {
                                target: { type: 'string', title: 'Target "ID"' },
                                mode: { enum: ['fast', 'exact'] },
                            },
                        },
                        notes: 'Use "strict" JSON values with \\escaped\\ paths '.repeat(pluginIndex % 3 === 0 ? 18 : 4),
                    });
                    return [`${pluginId}/${id}`, {
                        id,
                        pluginId,
                        occurrenceId: `${pluginId}:11`,
                        title: `Action "${id}"`,
                        description: desc,
                        scopes: ['global'],
                        surfaces: ['ui'],
                        placementBindings: [],
                        execution: { target: 'daemon' },
                        dangerLevel: 'safe',
                        available: true,
                    }];
                });
            })),
        });

        const built = buildDeferredDaemonProjectionSections(
            { protocolVersion: 1, projectionDigest: 'c'.repeat(64), projection },
            { bindingOverlay: true },
        );
        const indexDigestSet = new Set([
            ...Object.values(built.manifest.sections),
            ...Object.values(built.manifest.bindingSections ?? {}),
        ]);

        let callOrdinal = 0;
        let bodyCalls = 0;
        let omittedPeerCount = 0;
        let bodyWave = 0;
        let inFlightBodyCalls = 0;

        const result = await readDeferredProjection({
            manifest: built.manifest,
            sections: ['installedPackagesById', 'actionsById'],
            held: new Map(),
            read: async (digest, offset, includeDigests) => {
                const isBodyCall = !indexDigestSet.has(digest);
                const ordinal = ++callOrdinal;
                if (isBodyCall) {
                    bodyCalls += 1;
                    if (inFlightBodyCalls === 0) bodyWave += 1;
                    inFlightBodyCalls += 1;
                }
                // Staggered realistic network RTT (20-56ms) so parallel carriers settle at distinct ticks.
                const latencyMs = 20 + (ordinal % 5) * 9;
                await new Promise(resolve => setTimeout(resolve, latencyMs));
                const reply = built.read(digest, offset, includeDigests);
                if (isBodyCall) {
                    inFlightBodyCalls -= 1;
                    if (offset === 0 && includeDigests.length > 0) {
                        const extras = reply && 'bodies' in reply && Array.isArray(reply.bodies) ? reply.bodies : [];
                        const returned = new Set(extras.map((extra: Readonly<{ digest: string }>) => extra.digest));
                        for (const named of includeDigests) {
                            if (!returned.has(named)) omittedPeerCount += 1;
                        }
                    }
                }
                return reply;
            },
        });

        expect(result.projection.actionsById).toEqual(projection.actionsById);
        expect(result.projection.installedPackagesById).toEqual(projection.installedPackagesById);
        // Cost contract: zero omitted peers -> single parallel body wave, no staggered tail RPC waterfall.
        expect({ omittedPeerCount, bodyWave, bodyCalls, frameBytes: DAEMON_PROJECTION_SECTION_FRAME_BYTES }).toMatchObject({
            omittedPeerCount: 0,
            bodyWave: 1,
        });
    });

    it.each([['plain text', 'x'], ['text whose bytes outnumber its characters', 'ü']])(
        'reads a large plugin page side by side instead of frame after frame: %s', async (_name, letter) => {
        const html = letter.repeat(4_300_000 / new TextEncoder().encode(letter).length);
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { 'qa.page': { id: 'qa.page', displayName: 'Page', enabled: true, occurrenceId: 'qa.page:1',
                source: { kind: 'local', locator: '/plugins/page' } } },
            actionsById: { 'qa.page/open': { id: 'open', pluginId: 'qa.page', occurrenceId: 'qa.page:1', title: 'Open', description: html,
                scopes: ['global'], surfaces: ['ui'], placementBindings: [], execution: { target: 'daemon' },
                dangerLevel: 'safe', available: true } },
        });
        const built = buildDeferredDaemonProjectionSections({ protocolVersion: 1, projectionDigest: 'c'.repeat(64), projection });
        // Frames that wait for each other, whatever the delay of one frame is.
        let clock = 0;
        const round = new Map<number, Promise<void>>();
        const result = await readDeferredProjection({ manifest: built.manifest, sections: ['installedPackagesById', 'actionsById'], held: new Map(),
            read: async (digest, offset, includeDigests) => {
                const mine = clock + 1;
                await (round.get(mine) ?? round.set(mine, new Promise<void>(resolve => setTimeout(() => { clock = mine; resolve(); }, 5))).get(mine));
                return built.read(digest, offset, includeDigests)
                    ?? { success: false, errorCode: DAEMON_PROJECTION_SECTION_STALE_CODE };
            } });
        expect(JSON.stringify(result).includes(html)).toBe(true);
        expect(clock).toBeLessThan(30);
    });
});
