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
    machineId: string;
    accountId: string;
    serverId: string;
    onRetire(cancel: () => void): Readonly<{ dispose(): void }>;
    register: MountedRenderReceiverBinding['register'];
    watchArtifactAccess(artifactId: string, listener: (admitted: boolean) => void): () => void;
}>;

/** One elected renderer per physical hosted document, lent the incumbent bridge and RPC transports. */
export function createHostedMountedRenderBridge(input: HostedMountedRenderScope & Readonly<{
    isCurrent?: () => boolean;
    push(message: HostedMountedRenderHostMessageV1): void;
}>) {
    const accessWatches: Array<() => void> = [];
    const pending = new Map<string, (response: MountedRenderResponseV1) => void>();
    let sequence = 0;
    let disposed = false;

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
        for (const stop of accessWatches.splice(0)) stop();
    }

    function dispose() {
        disposed = true;
        retire();
    }

    const lifetime = input.onRetire(dispose);
    return {
        dispose() {
            lifetime.dispose();
            dispose();
        },
        handle(raw: unknown): boolean {
            if (disposed) return false;
            const parsed = HostedMountedRenderGuestMessageV1Schema.safeParse(raw);
            if (!parsed.success) return false;
            const message = parsed.data;
            switch (message.kind) {
                case 'ready': {
                    if (message.targets.some(target => target.ref.serverId !== input.serverId)) return false;
                    retire();
                    const targetsByArtifact = new Map<string, typeof message.targets>();
                    for (const target of message.targets) {
                        const targets = targetsByArtifact.get(target.ref.artifactId);
                        if (targets) targets.push(target);
                        else targetsByArtifact.set(target.ref.artifactId, [target]);
                    }
                    for (const [artifactId, targets] of targetsByArtifact) {
                        let receivers: AbortController | undefined;
                        const stop = input.watchArtifactAccess(artifactId, admitted => {
                            if (!admitted) {
                                receivers?.abort();
                                receivers = undefined;
                            } else if (!receivers) {
                                receivers = new AbortController();
                                for (const target of targets) {
                                    registerMountedRenderReceiver({
                                        address: { requesterAccountId: input.accountId, target },
                                        signal: receivers.signal,
                                        register: input.register,
                                        render,
                                    });
                                }
                            }
                        });
                        accessWatches.push(() => {
                            stop();
                            receivers?.abort();
                        });
                    }
                    return true;
                }
                case 'retired':
                    retire();
                    return true;
                case 'result':
                    pending.get(message.requestId)?.(message.response);
                    return true;
            }
        },
    };
}
