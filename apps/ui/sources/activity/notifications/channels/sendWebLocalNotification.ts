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
 * Subscribes to browser notification permission changes via the Permissions API when supported.
 * Falls back safely to a no-op cleanup where unsupported or rejected.
 */
export function subscribeBrowserNotificationPermissionChange(onChange: () => void): () => void {
    const permissions = (globalThis as {
        navigator?: {
            permissions?: {
                query?: (descriptor: PermissionDescriptor) => Promise<PermissionStatusLike>;
            };
        };
    }).navigator?.permissions;
    if (typeof permissions?.query !== 'function') {
        return () => {};
    }

    let disposed = false;
    let status: PermissionStatusLike | null = null;
    let attachedMode: 'eventListener' | 'onchange' | null = null;
    const listener = () => {
        if (!disposed) {
            onChange();
        }
    };

    void Promise.resolve(permissions.query({ name: 'notifications' as PermissionName }))
        .then((resolved) => {
            if (!resolved || disposed) {
                return;
            }
            status = resolved;
            if (typeof resolved.addEventListener === 'function') {
                resolved.addEventListener('change', listener);
                attachedMode = 'eventListener';
            } else if ('onchange' in resolved) {
                resolved.onchange = listener;
                attachedMode = 'onchange';
            }
        })
        .catch(() => {
            // Browsers that omit or reject the notifications descriptor simply rely on periodic re-checks.
        });

    return () => {
        disposed = true;
        if (!status) {
            return;
        }
        if (attachedMode === 'eventListener') {
            status.removeEventListener?.('change', listener);
        } else if (attachedMode === 'onchange' && status.onchange === listener) {
            status.onchange = null;
        }
        status = null;
        attachedMode = null;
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
