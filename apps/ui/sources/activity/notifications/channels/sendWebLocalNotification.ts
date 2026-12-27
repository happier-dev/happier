type BrowserNotificationApi = {
    readonly permission: NotificationPermission;
    requestPermission(): Promise<NotificationPermission>;
    new (title: string, options?: NotificationOptions): Pick<Notification, 'close' | 'onclick'>;
};

function readBrowserNotificationApi(): BrowserNotificationApi | null {
    const api = (globalThis as { Notification?: unknown }).Notification;
    return typeof api === 'function' ? (api as BrowserNotificationApi) : null;
}

const permissionListeners = new Set<() => void>();

export function readWebLocalNotificationPermission(): NotificationPermission | undefined {
    return readBrowserNotificationApi()?.permission;
}

/**
 * Whether this browser can show Happier's notifications right now. Until it can, the browser has
 * no OS delivery channel and the notification runtime stays unmounted.
 */
export function isWebLocalNotificationPermissionGranted(): boolean {
    return readWebLocalNotificationPermission() === 'granted';
}

/** Publishes changes made through the browser or the in-app permission request. */
export function subscribeWebLocalNotificationPermission(listener: () => void): () => void {
    let permission = readWebLocalNotificationPermission();
    const publish = () => {
        const next = readWebLocalNotificationPermission();
        if (next === permission) return;
        permission = next;
        listener();
    };
    permissionListeners.add(publish);

    let active = true;
    let status: PermissionStatus | undefined;
    const permissions = globalThis.navigator?.permissions;
    if (permissions) {
        try {
            void permissions.query({ name: 'notifications' }).then(result => {
                if (!active) return;
                status = result;
                status.addEventListener('change', publish);
                publish();
            }, () => {
                // Some browsers expose Permissions but do not support the notifications descriptor.
            });
        } catch {
            // The in-app permission request can still publish.
        }
    }

    return () => {
        active = false;
        status?.removeEventListener('change', publish);
        permissionListeners.delete(publish);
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
    for (const listener of Array.from(permissionListeners)) {
        listener();
    }
}
