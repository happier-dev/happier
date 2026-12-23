type BrowserNotificationApi = {
    readonly permission: NotificationPermission;
    requestPermission(): Promise<NotificationPermission>;
    new (title: string, options?: NotificationOptions): Pick<Notification, 'close' | 'onclick'>;
};

function readBrowserNotificationApi(): BrowserNotificationApi | null {
    const api = (globalThis as { Notification?: unknown }).Notification;
    return typeof api === 'function' ? (api as BrowserNotificationApi) : null;
}

export function readBrowserNotificationPermission(): NotificationPermission | null {
    return readBrowserNotificationApi()?.permission ?? null;
}

type PermissionStatusLike = {
    addEventListener?: (type: 'change', listener: () => void) => void;
    removeEventListener?: (type: 'change', listener: () => void) => void;
    onchange?: (() => void) | null;
};

/**
 * Observes the same permission used when sending notifications. Browsers without
 * permission change events can recheck at their existing lifecycle boundaries.
 */
export function subscribeBrowserNotificationPermissionChange(
    onChange: () => void,
    options?: Readonly<{ onWatchingChanges?: () => void }>,
): () => void {
    const permissions = (globalThis as {
        navigator?: {
            permissions?: {
                query?: (descriptor: PermissionDescriptor) => Promise<PermissionStatusLike>;
            };
        };
    }).navigator?.permissions;
    if (typeof permissions?.query !== 'function') return () => {};

    let lastPermission = readBrowserNotificationPermission();
    let query: Promise<PermissionStatusLike>;
    try {
        query = permissions.query({ name: 'notifications' });
    } catch {
        // A browser can expose Permissions without supporting notifications queries.
        return () => {};
    }

    let disposed = false;
    let detach: (() => void) | null = null;
    const publishChange = () => {
        if (disposed) return;
        const permission = readBrowserNotificationPermission();
        if (permission === lastPermission) return;
        lastPermission = permission;
        onChange();
    };

    void query.then((status) => {
        if (!status || disposed) return;
        if (typeof status.addEventListener === 'function') {
            status.addEventListener('change', publishChange);
            detach = () => status.removeEventListener?.('change', publishChange);
        } else if ('onchange' in status) {
            status.onchange = publishChange;
            detach = () => {
                if (status.onchange === publishChange) status.onchange = null;
            };
        }
        if (!detach) return;
        options?.onWatchingChanges?.();
        // Permission might have changed while the query was pending.
        publishChange();
    }, () => {
        // Unsupported notification descriptors can also reject asynchronously.
    });

    return () => {
        disposed = true;
        detach?.();
        detach = null;
    };
}

/**
 * Shows a browser system notification. It never prompts: a background event is no moment to ask,
 * so permission comes from `requestWebLocalNotificationPermission` on explicit user intent.
 */
export async function sendWebLocalNotification(params: Readonly<{
    title: string;
    body: string;
    tag?: string;
    silent?: boolean;
    onClick?: () => void;
}>): Promise<boolean> {
    const BrowserNotification = readBrowserNotificationApi();
    if (BrowserNotification?.permission !== 'granted') {
        return false;
    }

    const notification = new BrowserNotification(params.title, {
        body: params.body,
        ...(params.tag ? { tag: params.tag } : {}),
        ...(params.silent ? { silent: true } : {}),
    });
    notification.onclick = () => {
        (globalThis as { focus?: () => void }).focus?.();
        notification.close();
        params.onClick?.();
    };
    return true;
}

/** Asks the browser for notification permission while it is undecided. Call it from a user gesture. */
export async function requestWebLocalNotificationPermission(): Promise<void> {
    const BrowserNotification = readBrowserNotificationApi();
    if (BrowserNotification?.permission !== 'default') {
        return;
    }
    await BrowserNotification.requestPermission();
}
