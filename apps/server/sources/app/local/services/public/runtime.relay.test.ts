import type { LocalServicePreviewResourceV1 } from "@happier-dev/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLocalServicePublicRuntime } from "./runtime";
import type { LocalServicePublicRelayOrigin } from "./quickTunnel";

const preview: LocalServicePreviewResourceV1 = {
    previewId: "preview_1",
    sessionId: "session_1",
    machineId: "machine_1",
    owner: { kind: "session", id: "session_1" },
    target: { scheme: "http", host: "127.0.0.1", port: 3000 },
    initialPath: { pathname: "/", search: "" },
    display: { title: "next dev", addressLabel: "localhost:3000" },
    originMode: "host",
};

/** A Home with no public address: neither a public base URL nor an isolated-origin domain. */
function homeWithoutAddress(observers: Partial<Pick<Parameters<typeof createLocalServicePublicRuntime>[0],
    'recordAuditEvent' | 'onExposureChanged'>> = {}) {
    let index = 0;
    return createLocalServicePublicRuntime({
        publicBaseUrl: null, hostOriginBaseDomain: null, tokenSecret: 'fixture-key',
        policy: { enabled: true, allowedModes: ['secret_link', 'people'], maxTtlMs: 600_000,
            maxConcurrentExposures: 4, dnsTlsRequired: true, auditRequired: true, rateLimitProfileIds: ['default'] },
        generateExposureId: () => `share-${++index}`,
        allowTestDevAuditSink: true, recordAuditEvent: () => {}, checkRateLimit: () => true,
        resolvePreview: () => preview,
        ...observers,
    });
}

function relay(origin: string) {
    let endTunnel!: () => void;
    const state = { bound: [] as string[], closed: 0 };
    const value: LocalServicePublicRelayOrigin = {
        origin,
        bind: (exposureId) => { state.bound.push(exposureId); },
        close: () => { state.closed += 1; endTunnel(); },
        ended: new Promise<void>((resolve) => { endTunnel = resolve; }),
    };
    return { value, state, exit: () => endTunnel() };
}

const create = (runtime: ReturnType<typeof homeWithoutAddress>, mode: 'secret_link', tunnel?: LocalServicePublicRelayOrigin) =>
    runtime.createExposure({ preview, requestedMode: mode, requestedTtlMs: 600_000, actorId: 'owner',
        sessionAuthorized: true, dnsTlsValid: false, rateLimitProfileId: 'default', ...(tunnel ? { relay: tunnel } : {}) });

describe("a share relayed through the Home's quick tunnel", () => {
    afterEach(() => { vi.useRealTimers(); });

    it('lasts the chosen time from the moment its tunnel is open, and then closes open connections', () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        const runtime = homeWithoutAddress();
        const input = { preview, requestedMode: 'secret_link' as const, requestedTtlMs: 600_000, actorId: 'owner',
            sessionAuthorized: true, dnsTlsValid: false, rateLimitProfileId: 'default' };
        const admitted = runtime.admitExposure(input);
        if (!admitted.ok) throw new Error(admitted.reasonCode);
        vi.advanceTimersByTime(20_000);
        const tunnel = relay('https://slow.trycloudflare.com');
        const created = runtime.createExposure({ ...input, admission: admitted.admission, relay: tunnel.value });
        if (!created.ok) throw new Error(created.reasonCode);
        expect(created.exposure).toMatchObject({ issuedAt: 1_020_000, expiresAt: 1_620_000 });
        let closed = 0;
        runtime.retainConnection(created.exposure.exposureId, () => { closed += 1; });
        vi.advanceTimersByTime(599_999);
        expect([closed, tunnel.state.closed]).toEqual([0, 0]);
        vi.advanceTimersByTime(1);
        expect([closed, tunnel.state.closed]).toEqual([1, 1]);
    });

    it('refuses without an address and, with a relay, links the share on its tunnel host bound to that share only', () => {
        const runtime = homeWithoutAddress();
        expect(create(runtime, 'secret_link')).toEqual({ ok: false, reasonCode: 'invalid_public_base_url' });

        const tunnel = relay('https://quiet-river.trycloudflare.com');
        const created = create(runtime, 'secret_link', tunnel.value);
        if (!created.ok) throw new Error(created.reasonCode);
        const url = new URL(created.exposure.publicUrl);
        expect(url.origin).toBe('https://quiet-river.trycloudflare.com');
        // The tunnel host serves only this share, so the link is its root: no Home route prefix.
        expect(url.pathname).toBe('/');
        expect(url.searchParams.get('publicToken')).toBeTruthy();
        expect(tunnel.state.bound).toEqual([created.exposure.exposureId]);
        expect(runtime.resolveExposureByHost('quiet-river.trycloudflare.com')?.exposureId).toBe(created.exposure.exposureId);
    });

    it('ends the tunnel when the share is revoked or its preview ends, and only then', () => {
        const runtime = homeWithoutAddress();
        const first = relay('https://first.trycloudflare.com');
        const second = relay('https://second.trycloudflare.com');
        const a = create(runtime, 'secret_link', first.value);
        const b = create(runtime, 'secret_link', second.value);
        if (!a.ok || !b.ok) throw new Error('create failed');

        runtime.revokeExposure(a.exposure.exposureId, { actorId: 'owner' });
        expect(first.state.closed).toBe(1);
        // Its tunnel settling afterwards finds the share already gone (checked in the exit test below).
        expect(second.state.closed).toBe(0);

        runtime.retirePreview(preview.previewId);
        expect(second.state.closed).toBe(1);
        expect(runtime.getSnapshot({ machineId: preview.machineId }).exposures).toEqual([]);
    });

    it('retires the share when its tunnel ends by itself', async () => {
        const audits: Array<{ exposureId: string; action: string; reasonCode?: string }> = [];
        const changes: string[] = [];
        const runtime = homeWithoutAddress({ recordAuditEvent: (event) => { audits.push(event); },
            onExposureChanged: (event) => { changes.push(event.change.exposureId); } });
        const tunnel = relay('https://gone.trycloudflare.com');
        const created = create(runtime, 'secret_link', tunnel.value);
        if (!created.ok) throw new Error(created.reasonCode);
        tunnel.exit();
        await tunnel.value.ended;
        await Promise.resolve();
        expect(runtime.resolveExposure(created.exposure.exposureId)).toBeNull();
        expect(runtime.resolveExposureByHost('gone.trycloudflare.com')).toBeNull();
        expect(runtime.validateAccess({ exposureId: created.exposure.exposureId, rawToken: null, clientKey: 'v' }))
            .toEqual({ ok: false, reasonCode: 'exposure_not_found' });
        // Retired once, as stopped by its connector, and announced once.
        expect(audits.filter((event) => event.exposureId === created.exposure.exposureId).map((event) => [event.action, event.reasonCode]))
            .toEqual([['create', undefined], ['revoke', 'connector_exited']]);
        expect(changes).toEqual([created.exposure.exposureId, created.exposure.exposureId]);
    });

    it('audits a revoked share once even when its tunnel then exits', async () => {
        const audits: Array<{ exposureId: string; action: string }> = [];
        const runtime = homeWithoutAddress({ recordAuditEvent: (event) => { audits.push(event); } });
        const tunnel = relay('https://revoked.trycloudflare.com');
        const created = create(runtime, 'secret_link', tunnel.value);
        if (!created.ok) throw new Error(created.reasonCode);
        runtime.revokeExposure(created.exposure.exposureId, { actorId: 'owner' });
        tunnel.exit();
        await tunnel.value.ended;
        await Promise.resolve();
        expect(audits.map((event) => event.action)).toEqual(['create', 'revoke']);
    });

    it('ends the tunnel of a share the Home refuses', () => {
        const runtime = homeWithoutAddress();
        const tunnel = relay('https://refused.trycloudflare.com');
        const refused = runtime.createExposure({ preview, requestedMode: 'people', requestedTtlMs: 600_000, actorId: 'owner',
            sessionAuthorized: false, dnsTlsValid: false, rateLimitProfileId: 'default', relay: tunnel.value });
        expect(refused).toEqual({ ok: false, reasonCode: 'session_not_authorized' });
        expect(tunnel.state.closed).toBe(1);
        expect(tunnel.state.bound).toEqual([]);
    });
});
