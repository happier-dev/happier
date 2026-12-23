import * as React from 'react';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { publishSavedHealthWatcherPin, type SavedHealthWatcherSource } from './publishSavedHealthWatcherPin';

type Attempt = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    source: SavedHealthWatcherSource;
    onPublished: () => void;
}>;

type PinWrite = Readonly<{ source: SavedHealthWatcherSource; code?: string }>;

function createPinWrites(lifetime: ServerAccountScopeLifetime) {
    const writes = new Map<string, PinWrite>();
    const listeners = new Map<string, Set<() => void>>();
    function set(triggerId: string, write: PinWrite | null) {
        if (write) writes.set(triggerId, write);
        else writes.delete(triggerId);
        for (const listener of listeners.get(triggerId) ?? []) listener();
    }
    return {
        read: (triggerId: string) => writes.get(triggerId) ?? null,
        subscribe(triggerId: string, listener: () => void) {
            const active = listeners.get(triggerId) ?? new Set();
            active.add(listener);
            listeners.set(triggerId, active);
            return () => {
                active.delete(listener);
                if (active.size === 0) listeners.delete(triggerId);
            };
        },
        async publish(triggerId: string, source: SavedHealthWatcherSource) {
            const previous = writes.get(triggerId);
            if (!lifetime.isCurrent() || (previous && !previous.code)) return false;
            const controller = new AbortController();
            const retirement = lifetime.onRetire(() => controller.abort());
            set(triggerId, { source });
            try {
                await publishSavedHealthWatcherPin(lifetime, source, controller.signal);
                set(triggerId, null);
                return lifetime.isCurrent() && !controller.signal.aborted;
            } catch (error) {
                if (lifetime.isCurrent() && !controller.signal.aborted) {
                    set(triggerId, { source, code: (error instanceof HappyError ? error.code : undefined) ?? 'request_failed' });
                } else set(triggerId, null);
                return false;
            } finally {
                retirement.dispose();
            }
        },
    };
}

const writesByAccount = new WeakMap<ServerAccountScopeLifetime, ReturnType<typeof createPinWrites>>();

function pinWrites(lifetime: ServerAccountScopeLifetime) {
    const account = readServerAccountScopeOwnerLifetime(lifetime);
    const writes = writesByAccount.get(account) ?? createPinWrites(account);
    writesByAccount.set(account, writes);
    return writes;
}

export function useSavedHealthWatcherPin(selection?: Readonly<{ lifetime: ServerAccountScopeLifetime; triggerId: string }>) {
    const [submitted, setSubmitted] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime; triggerId: string }> | null>(null);
    const selected = selection ?? submitted;
    const lifetime = selected?.lifetime;
    const triggerId = selected?.triggerId;
    const read = React.useCallback(() => lifetime?.isCurrent() && triggerId
        ? pinWrites(lifetime).read(triggerId) : null, [lifetime, triggerId]);
    const subscribe = React.useCallback((listener: () => void) => lifetime && triggerId
        ? pinWrites(lifetime).subscribe(triggerId, listener) : () => {}, [lifetime, triggerId]);
    const recovery = React.useSyncExternalStore(subscribe, read, read);
    const open = React.useRef(true);
    const onPublished = React.useRef<(() => void) | null>(null);
    React.useEffect(() => {
        open.current = true;
        return () => { open.current = false; onPublished.current = null; };
    }, []);
    const publish = useEventCallback(async (attempt: Attempt) => {
        const id = attempt.source.receipt.triggerId ?? attempt.source.triggerId;
        if (!id || !attempt.lifetime.isCurrent()) return;
        if (open.current) {
            onPublished.current = attempt.onPublished;
            setSubmitted({ lifetime: attempt.lifetime, triggerId: id });
        }
        if (await pinWrites(attempt.lifetime).publish(id, attempt.source) && open.current) {
            onPublished.current = null;
            attempt.onPublished();
        }
    });
    const retry = useEventCallback(async () => {
        if (!lifetime || !triggerId || !recovery?.code) return;
        if (await pinWrites(lifetime).publish(triggerId, recovery.source) && open.current) {
            const notify = onPublished.current;
            onPublished.current = null;
            notify?.();
        }
    });
    const dismiss = useEventCallback(() => {
        const notify = onPublished.current;
        onPublished.current = null;
        setSubmitted(null);
        notify?.();
    });
    const recoveryProps = recovery ? {
        code: recovery.code, onRetry: retry, onClose: onPublished.current ? dismiss : undefined,
    } : null;
    return { publish, recoveryProps };
}

export function SavedHealthWatcherPinRecovery(props: Readonly<{
    testID: string; code?: string; onRetry: () => void; onClose?: () => void;
}>) {
    return props.code ? <SurfaceStateCard testID={props.testID} size="line" kind="warning"
        title={t('projects.deployments.services.checkSavedResultsUnavailable')}
        diagnosticCode={props.code}
        action={{ label: t('common.retry'), onPress: props.onRetry }}
        secondaryAction={props.onClose ? { label: t('common.close'), onPress: props.onClose } : undefined} />
        : <SurfaceStateCard testID={props.testID} size="line" kind="loading"
            title={t('projects.deployments.services.checkSaving')} />;
}
