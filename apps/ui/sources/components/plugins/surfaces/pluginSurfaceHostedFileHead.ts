import {
    PluginUiSetHeadRequestV1Schema,
    type PluginUiHostedFileHeadV1,
    type PluginUiHostedFileHeadPressV1,
} from '@happier-dev/protocol/plugins/ui';
import type { PluginSurfaceHostApiHandlers } from './createPluginSurfaceHostApi';

type HeadPublisher = (press: PluginUiHostedFileHeadPressV1) => void;

/**
 * One store connects the File page's header to its current physical viewer. Where the App draws no header
 * (`presses: false`, a kept file), the viewer keeps its own controls and only says what is pointed at.
 */
export function createPluginSurfaceHostedFileHead({ presses = true }: Readonly<{ presses?: boolean }> = {}) {
    let active: object | undefined;
    let head: PluginUiHostedFileHeadV1 | null = null;
    let publish: HeadPublisher | undefined;
    const listeners = new Set<() => void>();
    const setHead = (next: PluginUiHostedFileHeadV1 | null) => {
        if (head === next) return;
        head = next;
        for (const listener of listeners) listener();
    };
    return {
        read: () => head,
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        press: (press: PluginUiHostedFileHeadPressV1) => { if (head) publish?.(press); },
        bind(isCurrent: () => boolean, isInteractionCurrent: () => boolean) {
            const mount = {};
            let subscription: HeadPublisher | undefined;
            const clear = () => {
                if (active !== mount) return;
                active = undefined;
                publish = undefined;
                setHead(null);
            };
            const handlers = {
                setHead(request) {
                    if (!isCurrent()) return null;
                    const parsed = PluginUiSetHeadRequestV1Schema.safeParse(request.payload);
                    if (!parsed.success) return null;
                    active = mount;
                    publish = subscription;
                    setHead(parsed.data.head);
                    return null;
                },
                ...(presses ? { onHeadPress(_request, options) {
                    const carrier = options?.headPressSubscription;
                    if (!isCurrent() || !carrier) return null;
                    const deliver: HeadPublisher = press => { if (isInteractionCurrent()) carrier.publish(press); };
                    subscription = deliver;
                    if (active === mount) publish = deliver;
                    carrier.retain(() => {
                        if (subscription !== deliver) return;
                        subscription = undefined;
                        clear();
                    });
                    return null;
                } } satisfies Pick<PluginSurfaceHostApiHandlers, 'onHeadPress'> : {}),
            } satisfies Pick<PluginSurfaceHostApiHandlers, 'setHead' | 'onHeadPress'>;
            return { handlers, dispose: clear };
        },
    };
}

export type PluginSurfaceHostedFileHead = ReturnType<typeof createPluginSurfaceHostedFileHead>;
