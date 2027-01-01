import {
    HostedMountedRenderGuestMessageV1Schema,
    MountedRenderRequestV1Schema,
    MountedRenderResponseV1Schema,
    mountedRenderMethodV1,
    type HostedMountedRenderHostMessageV1,
    type MountedRenderAddressV1,
    type MountedRenderRequestV1,
    type MountedRenderResponseV1,
} from '@happier-dev/protocol/plugins/ui/mountedRenderV1';

export type MountedRenderReceiverBinding = Readonly<{
    address: MountedRenderAddressV1;
    signal: AbortSignal;
    /** Use the current Home's machine-scoped, encrypted client RPC socket. */
    register: (method: string, handler: (request: unknown, signal?: AbortSignal) => Promise<MountedRenderResponseV1>) => () => void;
    render: (request: MountedRenderRequestV1, signal: AbortSignal) => Promise<MountedRenderResponseV1>;
}>;

type Receiver = Parameters<MountedRenderReceiverBinding['register']>[1];
const localReceivers = new Map<string, Set<Receiver>>();

function registerLocalReceiver(method: string, handler: Receiver): () => void {
    const handlers = localReceivers.get(method) ?? new Set<Receiver>();
    localReceivers.set(method, handlers);
    handlers.add(handler);
    return () => {
        handlers.delete(handler);
        if (!handlers.size) localReceivers.delete(method);
    };
}

export async function renderLocallyMountedDesign(request: MountedRenderRequestV1, signal: AbortSignal): Promise<MountedRenderResponseV1> {
    const handler = localReceivers.get(mountedRenderMethodV1(request))?.values().next().value;
    return handler ? handler(request, signal) : { v: 1, status: 'unavailable', reason: 'mount_unavailable' };
}

const retired = { v: 1, status: 'unavailable', reason: 'stale_renderer' } as const;

/** The renderer registers only after it has loaded this exact admitted snapshot. */
export function registerMountedRenderReceiver(binding: MountedRenderReceiverBinding): () => void {
    if (binding.signal.aborted) return () => {};
    const method = mountedRenderMethodV1(binding.address);
    const unregister = binding.register(method, async (raw, requestSignal) => {
        const signal = requestSignal ? AbortSignal.any([binding.signal, requestSignal]) : binding.signal;
        if (signal.aborted) return retired;
        const request = MountedRenderRequestV1Schema.safeParse(raw);
        if (!request.success) return { v: 1, status: 'refused', reason: 'invalid_request' };
        if (request.data.requesterAccountId !== binding.address.requesterAccountId) {
            return { v: 1, status: 'refused', reason: 'requester_mismatch' };
        }
        if (mountedRenderMethodV1(request.data) !== method) return retired;
        const result = await binding.render(request.data, signal);
        if (signal.aborted) return retired;
        const parsed = MountedRenderResponseV1Schema.safeParse(result);
        if (!parsed.success) return { v: 1, status: 'unavailable', reason: 'capture_unavailable' };
        if (parsed.data.status !== 'rendered') return parsed.data;
        if (mountedRenderMethodV1(parsed.data) !== method
            || parsed.data.observation.kind !== request.data.operation.kind) return retired;
        return parsed.data;
    });
    const retire = () => {
        binding.signal.removeEventListener('abort', retire);
        unregister();
    };
    binding.signal.addEventListener('abort', retire, { once: true });
    return retire;
}

export type HostedMountedRenderScope = Readonly<{
    machineId?: string;
    accountId: string;
    serverId: string;
    onRetire(cancel: () => void): Readonly<{ dispose(): void }>;
    register: MountedRenderReceiverBinding['register'];
    watchArtifactAccess(artifactId: string, listener: (admitted: boolean) => void): () => void;
}>;

type RenderTarget = MountedRenderAddressV1['target'];

function watchArtifactReceivers(input: HostedMountedRenderScope, artifactId: string, render: MountedRenderReceiverBinding['render']) {
    let desired = new Map<string, MountedRenderAddressV1>();
    let admitted = false;
    const receivers = new Map<string, AbortController>();
    function reconcile() {
        for (const [method, lifetime] of receivers) {
            if (admitted && desired.has(method)) continue;
            receivers.delete(method);
            lifetime.abort();
        }
        if (!admitted) return;
        for (const [method, address] of desired) {
            if (receivers.has(method)) continue;
            const lifetime = new AbortController();
            receivers.set(method, lifetime);
            registerMountedRenderReceiver({
                address, signal: lifetime.signal, render,
                register(method, handler) {
                    const local = registerLocalReceiver(method, handler);
                    const remote = input.register(method, handler);
                    return () => { local(); remote(); };
                },
            });
        }
    }
    const stop = input.watchArtifactAccess(artifactId, allowed => {
        admitted = allowed;
        reconcile();
    });
    return {
        update(targets: readonly RenderTarget[]) {
            desired = new Map(targets.map(target => {
                const address = { target, requesterAccountId: input.accountId };
                return [mountedRenderMethodV1(address), address];
            }));
            reconcile();
        },
        dispose() {
            stop();
            admitted = false;
            reconcile();
        },
    };
}

/** One elected renderer per physical hosted document, lent the incumbent bridge and RPC transports. */
export function createHostedMountedRenderBridge(input: Readonly<{
    serverId: string;
    scope?: HostedMountedRenderScope;
    isCurrent?: () => boolean;
    push(message: HostedMountedRenderHostMessageV1): void;
}>) {
    const accessWatches = new Map<string, ReturnType<typeof watchArtifactReceivers>>();
    const pending = new Map<string, (response: MountedRenderResponseV1) => void>();
    let sequence = 0;
    let disposed = false;
    let scope: HostedMountedRenderScope | undefined;
    let lifetime: Readonly<{ dispose(): void }> | undefined;
    let readyTargets: readonly RenderTarget[] = [];

    function render(request: MountedRenderRequestV1, signal: AbortSignal): Promise<MountedRenderResponseV1> {
        if (signal.aborted || input.isCurrent?.() === false) return Promise.resolve(retired);
        const requestId = String(++sequence);
        return new Promise(resolve => {
            function settle(response: MountedRenderResponseV1) {
                pending.delete(requestId);
                signal.removeEventListener('abort', abort);
                resolve(input.isCurrent?.() === false ? retired : response);
            }
            function abort() {
                settle(retired);
                if (!disposed) input.push({ kind: 'cancel', requestId });
            }
            pending.set(requestId, settle);
            signal.addEventListener('abort', abort, { once: true });
            input.push({ kind: 'capture', requestId, request });
        });
    }

    function retire() {
        for (const watch of accessWatches.values()) watch.dispose();
        accessWatches.clear();
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        readyTargets = [];
        retire();
        lifetime?.dispose();
        lifetime = undefined;
    }

    function reconcileTargets() {
        const currentScope = scope;
        if (!currentScope || disposed) return;
        const targetsByArtifact = new Map<string, RenderTarget[]>();
        for (const target of readyTargets) {
            const targets = targetsByArtifact.get(target.ref.artifactId);
            if (targets) targets.push(target);
            else targetsByArtifact.set(target.ref.artifactId, [target]);
        }
        for (const [artifactId, watch] of accessWatches) {
            if (targetsByArtifact.has(artifactId)) continue;
            accessWatches.delete(artifactId);
            watch.dispose();
        }
        for (const [artifactId, targets] of targetsByArtifact) {
            let watch = accessWatches.get(artifactId);
            if (!watch) {
                watch = watchArtifactReceivers(currentScope, artifactId, render);
                accessWatches.set(artifactId, watch);
            }
            watch.update(targets);
        }
    }

    function updateScope(next: HostedMountedRenderScope | undefined) {
        if (disposed || scope === next) return;
        lifetime?.dispose();
        lifetime = undefined;
        retire();
        scope = next;
        if (!scope) return;
        lifetime = scope.onRetire(dispose);
        if (disposed) {
            lifetime.dispose();
            lifetime = undefined;
            return;
        }
        reconcileTargets();
    }

    updateScope(input.scope);
    return {
        dispose,
        updateScope,
        handle(raw: unknown): boolean {
            if (disposed) return false;
            const parsed = HostedMountedRenderGuestMessageV1Schema.safeParse(raw);
            if (!parsed.success) return false;
            const message = parsed.data;
            switch (message.kind) {
                case 'ready': {
                    if (message.targets.some(target => target.ref.serverId !== input.serverId)) return false;
                    readyTargets = message.targets;
                    reconcileTargets();
                    return true;
                }
                case 'retired':
                    readyTargets = [];
                    retire();
                    return true;
                case 'result':
                    pending.get(message.requestId)?.(message.response);
                    return true;
            }
        },
    };
}
