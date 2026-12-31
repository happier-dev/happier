import { describe, expect, it } from 'vitest';

import type { CurrentDaemonOwner, DaemonOwnerEvaluation } from '@/daemon/ownership/evaluateCurrentDaemonOwner';
import { resolveDaemonServiceLaunchdLabel } from '@/daemon/service/plan';
import { resolveDaemonTakeoverDecision } from './resolveDaemonTakeoverDecision';

function buildOwner(overrides: Partial<CurrentDaemonOwner> = {}): CurrentDaemonOwner {
    return {
        status: 'running',
        source: 'state',
        state: {
            pid: 1,
            httpPort: 43111,
            startedAt: 1,
            startedWithCliVersion: '0.0.0-test',
            startedWithPublicReleaseChannel: 'preview',
            startupSource: 'background-service',
            serviceLabel: 'happier-daemon.preview',
        },
        currentCliVersion: '0.0.0-current',
        currentPublicReleaseChannel: 'preview',
        versionMatches: true,
        releaseChannelMatches: true,
        serviceManaged: true,
        startupSource: 'background-service',
        ...overrides,
    };
}

function buildEvaluation(kind: DaemonOwnerEvaluation['kind'], owner?: CurrentDaemonOwner): DaemonOwnerEvaluation {
    if (kind === 'none') {
        return { kind: 'none' };
    }
    if (!owner) {
        throw new Error('owner is required for non-none evaluations');
    }
    return { kind, owner };
}

describe('resolveDaemonTakeoverDecision', () => {
    it('allows startup when no daemon is running', () => {
        expect(resolveDaemonTakeoverDecision({
            ownership: buildEvaluation('none'),
            takeoverRequested: false,
            startupSource: 'manual',
        })).toEqual({ kind: 'ok' });
    });

    it('allows startup when the current owner is already compatible', () => {
        expect(resolveDaemonTakeoverDecision({
            ownership: buildEvaluation('compatible', buildOwner()),
            takeoverRequested: true,
            startupSource: 'manual',
        })).toEqual({ kind: 'ok' });
    });

    it('returns a manual-owner takeover when takeover is requested for a manual relay runtime', () => {
        expect(resolveDaemonTakeoverDecision({
            ownership: buildEvaluation('conflict', buildOwner({
                serviceManaged: false,
                startupSource: 'manual',
            })),
            takeoverRequested: true,
            startupSource: 'manual',
        })).toEqual({
            kind: 'manual-owner-takeover',
            owner: buildOwner({
                serviceManaged: false,
                startupSource: 'manual',
            }),
        });
    });

    it('allows replacing a stale manual relay runtime without an explicit takeover flag', () => {
        expect(resolveDaemonTakeoverDecision({
            ownership: buildEvaluation('conflict', buildOwner({
                serviceManaged: false,
                startupSource: 'manual',
                versionMatches: false,
            })),
            takeoverRequested: false,
            startupSource: 'manual',
        })).toEqual({
            kind: 'manual-owner-replace',
            owner: buildOwner({
                serviceManaged: false,
                startupSource: 'manual',
                versionMatches: false,
            }),
        });
    });

    it('keeps process-only owner conflicts closed without an explicit takeover flag', () => {
        expect(resolveDaemonTakeoverDecision({
            ownership: buildEvaluation('conflict', buildOwner({
                source: 'process',
                serviceManaged: null,
                startupSource: 'unknown',
                versionMatches: false,
                releaseChannelMatches: false,
            })),
            takeoverRequested: false,
            startupSource: 'manual',
        })).toEqual({
            kind: 'conflict',
            owner: buildOwner({
                source: 'process',
                serviceManaged: null,
                startupSource: 'unknown',
                versionMatches: false,
                releaseChannelMatches: false,
            }),
        });
    });

    it('keeps service-managed conflicts closed even when takeover is requested', () => {
        expect(resolveDaemonTakeoverDecision({
            ownership: buildEvaluation('conflict', buildOwner({
                serviceManaged: true,
                startupSource: 'background-service',
            })),
            takeoverRequested: true,
            startupSource: 'background-service',
        })).toEqual({
            kind: 'conflict',
            owner: buildOwner({
                serviceManaged: true,
                startupSource: 'background-service',
            }),
        });
    });

    it('keeps manual owner conflicts closed for background-service startup without explicit takeover', () => {
        expect(resolveDaemonTakeoverDecision({
            ownership: buildEvaluation('conflict', buildOwner({
                serviceManaged: false,
                startupSource: 'manual',
                versionMatches: false,
            })),
            takeoverRequested: false,
            startupSource: 'background-service',
        })).toEqual({
            kind: 'conflict',
            owner: buildOwner({
                serviceManaged: false,
                startupSource: 'manual',
                versionMatches: false,
            }),
        });
    });

    describe('a pinned background service and the default-following one on the same server', () => {
        const defaultFollowingOwner = buildOwner({
            state: { ...buildOwner().state, serviceLabel: resolveDaemonServiceLaunchdLabel('default', 'stable', 'default-following') },
        });

        it.each(['background-service', 'self-restart'] as const)(
            'takes the server over from the default-following daemon when the pinned service starts second (%s)',
            (startupSource) => {
                // Login starts both in any order; the pinned service is the server's owner (R10 D3),
                // so it wins deterministically even when the default one took the lock first.
                expect(resolveDaemonTakeoverDecision({
                    ownership: buildEvaluation('compatible', defaultFollowingOwner),
                    takeoverRequested: true,
                    startupSource,
                    serviceTargetMode: 'pinned',
                })).toEqual({ kind: 'default-following-owner-yield', owner: defaultFollowingOwner });
            },
        );

        it.each([
            { ring: 'alpha', label: 'com.happier.cli.daemon-alpha.default', decision: 'default-following-owner-yield' },
            { ring: 'alpha', label: 'com.happier.cli.daemon-alpha.office', decision: 'ok' },
            { ring: undefined, label: 'com.happier.cli.daemon.default', decision: 'default-following-owner-yield' },
        ] as const)('uses the incumbent release ring to classify $label ($ring)', ({ ring, label, decision }) => {
            const owner = buildOwner({
                state: { ...buildOwner().state, startedWithPublicReleaseChannel: ring, serviceLabel: label },
                currentPublicReleaseChannel: ring ?? 'stable',
            });
            expect(resolveDaemonTakeoverDecision({
                ownership: buildEvaluation('compatible', owner),
                takeoverRequested: true,
                startupSource: 'background-service',
                serviceTargetMode: 'pinned',
            }).kind).toBe(decision);
        });

        it('keeps a compatible owner for any other starter', () => {
            for (const params of [
                { startupSource: 'manual' as const, serviceTargetMode: 'pinned' as const },
                { startupSource: 'background-service' as const, serviceTargetMode: 'default-following' as const },
                { startupSource: 'background-service' as const, serviceTargetMode: null },
            ]) {
                expect(resolveDaemonTakeoverDecision({
                    ownership: buildEvaluation('compatible', defaultFollowingOwner),
                    takeoverRequested: true,
                    ...params,
                })).toEqual({ kind: 'ok' });
            }
        });

        it('never displaces another pinned service', () => {
            const pinnedOwner = buildOwner({
                state: { ...buildOwner().state, serviceLabel: resolveDaemonServiceLaunchdLabel('home', 'stable', 'pinned') },
                versionMatches: false,
            });
            expect(resolveDaemonTakeoverDecision({
                ownership: buildEvaluation('conflict', pinnedOwner),
                takeoverRequested: true,
                startupSource: 'background-service',
                serviceTargetMode: 'pinned',
            })).toEqual({ kind: 'conflict', owner: pinnedOwner });
        });
    });
});

function manualOwner(currentPublicReleaseChannel: CurrentDaemonOwner['currentPublicReleaseChannel'],
    version: string, channel: CurrentDaemonOwner['state']['startedWithPublicReleaseChannel']): CurrentDaemonOwner {
    return buildOwner({
        state: { ...buildOwner().state, startedWithCliVersion: version,
            startedWithPublicReleaseChannel: channel, startupSource: 'manual', serviceLabel: undefined },
        currentCliVersion: '0.3.0',
        currentPublicReleaseChannel,
        serviceManaged: false,
        startupSource: 'manual',
        versionMatches: false,
        releaseChannelMatches: channel === currentPublicReleaseChannel,
    });
}

it('reserves implicit replacement of released 0.2 for stable at every entry point', () => {
    for (const intent of [undefined, 'session-autostart', 'daemon-restart'] as const) {
        for (const ring of ['alpha', 'dev', 'preview', 'stable'] as const) {
            const owner = manualOwner(ring, '0.2.29', 'stable');
            const args = { ownership: buildEvaluation('conflict', owner), startupSource: 'manual', intent } as const;
            expect.soft(resolveDaemonTakeoverDecision({ ...args, takeoverRequested: false }).kind)
                .toBe(ring === 'stable' ? 'manual-owner-replace' : 'conflict');
            expect(resolveDaemonTakeoverDecision({ ...args, takeoverRequested: true }).kind).toBe('manual-owner-takeover');
        }
    }
});

it('lets alpha replace its older alpha daemon on restart and self update', () => {
    const ownership = buildEvaluation('conflict', manualOwner('alpha', '0.3.0-alpha.1', 'alpha'));
    for (const startupSource of ['manual', 'self-restart'] as const) {
        expect.soft(resolveDaemonTakeoverDecision({
            ownership, startupSource, takeoverRequested: false, intent: 'daemon-restart',
        }).kind).toBe('manual-owner-replace');
    }
});

it('lets a source stack restart its own service while leaving released stable services alone', () => {
    const args = { startupSource: 'self-restart', takeoverRequested: false, intent: 'daemon-restart' } as const;
    expect.soft(resolveDaemonTakeoverDecision({
        ...args, ownership: buildEvaluation('conflict', manualOwner('dev', '0.3.0-dev.1', 'dev')),
    }).kind).toBe('manual-owner-replace');
    for (const version of ['0.2.29', '0.3.0'] as const) {
        expect.soft(resolveDaemonTakeoverDecision({
            ...args, ownership: buildEvaluation('conflict', manualOwner('dev', version, 'stable')),
        }).kind).toBe('conflict');
    }
});
