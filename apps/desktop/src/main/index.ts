import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, safeStorage, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron';
import { join } from 'node:path';

import {
    BRIDGE_CHANNELS,
    type BridgeCallbackMessage,
    type BridgeInvokeRequest,
} from '../shared/bridge';
import { ElectronDesktopFiles } from './commands/desktopFiles';
import { HttpTransportState } from './commands/httpTransport';
import { resolveHsetupPath } from './commands/hsetupPath';
import { ElectronIrohTunnelService } from './commands/irohTunnel';
import { createCommandRegistry, describeNotImplemented, runCommand, type WindowMode } from './commands/registry';
import { ElectronSecureStorage } from './commands/secureStorage';
import { ElectronSystemTasks } from './commands/systemTasks';
import type { CommandArgs, CommandContext } from './commands/types';
import { DesktopEventBus } from './ipc/eventBus';
import { createLoginItemWriter } from './loginItem';
import { createMainWindow, presentMainWindow } from './mainWindow';
import { UI_WEB_BUNDLE_DIR } from './paths';
import { DesktopQuitLifecycle } from './quitLifecycle';
import { DesktopWindowChrome } from './windowChrome';
import {
    BUNDLE_ORIGIN,
    BUNDLE_SCHEME,
    BUNDLE_SCHEME_PRIVILEGES,
    createBundleResponder,
} from './renderer/bundleProtocol';
import { encodeRuntimeConfigArgument, readRuntimeConfigFromEnvironment } from './renderer/runtimeConfig';
import { assertRendererSender } from './renderer/security';

/** Dev serves the renderer from the Expo dev server; production serves the exported web bundle. */
const DEV_RENDERER_URL = 'http://localhost:8081';

function isDevMode(): boolean {
    return (process.env.HAPPIER_DESKTOP_MODE ?? '').trim().toLowerCase() === 'dev';
}

const rendererUrl = resolveRendererUrl();

const eventBus = new DesktopEventBus();
const httpTransport = new HttpTransportState();
const windowChrome = new DesktopWindowChrome({ userDataPath: () => app.getPath('userData') });

let mainWindow: BrowserWindow | null = null;
let windowMode: WindowMode = 'main';
let quitLifecycle: DesktopQuitLifecycle | null = null;

// Loaded only in the main process; the renderer/preload never touch the addon.
const irohTunnel = new ElectronIrohTunnelService({
    userDataPath: () => app.getPath('userData'),
});

const systemTasks = new ElectronSystemTasks({
    resolveHsetupPath: () => resolveHsetupPath({
        explicitPath: process.env.HAPPIER_HSETUP_PATH,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
        cacheDir: join(app.getPath('userData'), 'systemTasks'),
    }),
    emitEvent: (name, payload) => eventBus.emit(name, payload),
});

const desktopFiles = new ElectronDesktopFiles({
    pickFile: async ({ title, extensions }) => {
        const result = await dialog.showOpenDialog({
            title,
            properties: ['openFile'],
            filters: [{ name: 'Happier Personal Home backup', extensions: [...extensions] }],
        });
        return result.canceled ? null : result.filePaths[0] ?? null;
    },
    saveFile: async ({ title, defaultName, extensions }) => {
        const result = await dialog.showSaveDialog({
            title,
            defaultPath: defaultName,
            filters: [{ name: 'Happier Personal Home backup', extensions: [...extensions] }],
        });
        return result.canceled ? null : result.filePath ?? null;
    },
    openPath: (path) => shell.openPath(path),
    revealPath: (path) => shell.showItemInFolder(path),
});

const registry = createCommandRegistry({
    eventBus,
    httpTransport,
    getAppVersion: () => app.getVersion(),
    windowChrome,
    quitLifecycle: {
        finishShutdown: (outcome) => quitLifecycle?.finishShutdown(outcome),
        rendererListening: (eventName) => quitLifecycle?.rendererListening(eventName),
    },
    showMainWindow: () => {
        if (!mainWindow || mainWindow.isDestroyed()) return false;
        presentMainWindow(mainWindow);
        return true;
    },
    setWindowMode: (mode) => {
        windowMode = mode;
        console.log(`[window] mode ${windowMode}`);
    },
    autostart: createLoginItemWriter({
        api: app,
        platform: process.platform,
        isPackaged: app.isPackaged,
        development: isDevMode(),
    }),
    secureStorage: new ElectronSecureStorage({
        userDataPath: () => app.getPath('userData'),
        crypto: safeStorage,
    }),
    irohTunnel,
    systemTasks,
    desktopFiles,
});

function buildCommandContext(event: IpcMainInvokeEvent): CommandContext {
    const window = BrowserWindow.fromWebContents(event.sender);
    return {
        window: window && !window.isDestroyed() ? window : null,
        sender: event.sender,
        emitEvent: (name, payload) => eventBus.emit(name, payload),
        sendCallback: (callbackId, payload) => {
            if (event.sender.isDestroyed()) return;
            const message: BridgeCallbackMessage = { callbackId, payload, once: false };
            event.sender.send(BRIDGE_CHANNELS.callback, message);
        },
    };
}

export type BridgeInvokeResult =
    | Readonly<{ ok: true; value: unknown }>
    | Readonly<{ ok: false; message: string }>;

ipcMain.handle(BRIDGE_CHANNELS.invoke, async (event, request: BridgeInvokeRequest): Promise<BridgeInvokeResult> => {
    assertRendererSender(event, mainWindow, rendererUrl);
    const command = String(request?.command ?? '');
    const args: CommandArgs = request?.args ?? {};
    try {
        const outcome = await runCommand(registry, command, args, buildCommandContext(event));
        if (outcome.kind === 'not-implemented') {
            return { ok: false, message: describeNotImplemented(outcome) };
        }
        return { ok: true, value: outcome.value };
    } catch (error) {
        // Electron prefixes thrown handler errors. Preload restores the original command message.
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
});

function resolveRendererUrl(): string {
    return isDevMode() ? DEV_RENDERER_URL : `${BUNDLE_ORIGIN}/`;
}

async function openMainWindow(url = rendererUrl): Promise<void> {
    const runtimeConfig = readRuntimeConfigFromEnvironment();
    if (runtimeConfig !== null) {
        console.log(`[boot] runtime config ${JSON.stringify(runtimeConfig)}`);
    }
    const window = createMainWindow({
        eventBus,
        windowChrome,
        rendererUrl,
        preloadArguments: runtimeConfig === null ? [] : [encodeRuntimeConfigArgument(runtimeConfig)],
    });
    mainWindow = window;
    quitLifecycle?.attachWindow(window);

    window.on('closed', () => {
        if (mainWindow === window) {
            mainWindow = null;
        }
    });

    // The window is created hidden, exactly like the Tauri target; the renderer asks for it once
    // it is ready, and this is the fallback for the case where it never gets that far.
    window.once('ready-to-show', () => {
        presentMainWindow(window);
    });

    window.webContents.on('render-process-gone', (_event, details) => {
        console.error('[renderer] render process gone', details);
    });

    await window.loadURL(url);
}

async function reloadWithoutCustomCss(): Promise<void> {
    const { withThemeCssRecovery } = await import('@happier-dev/protocol/themeCssLaunch');
    const href = withThemeCssRecovery(rendererUrl, true);
    if (mainWindow && !mainWindow.isDestroyed()) {
        await mainWindow.loadURL(href);
    } else {
        await openMainWindow(href);
    }
}

function installApplicationMenu(): void {
    const menu: MenuItemConstructorOptions[] = [
        ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
        { role: 'fileMenu' },
        { role: 'editMenu' },
        { label: 'View', submenu: [
            { role: 'reload' }, { role: 'forceReload' },
            { id: 'reload-without-custom-css', label: 'Reload without custom CSS', click: async () => {
                await reloadWithoutCustomCss().catch(error => console.error('[window] CSS recovery reload failed', error));
            } },
            { role: 'toggleDevTools' }, { type: 'separator' },
            { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
            { role: 'togglefullscreen' },
        ] },
        { role: 'windowMenu' },
        { role: 'help' },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
}

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            presentMainWindow(mainWindow);
        }
    });

    quitLifecycle = new DesktopQuitLifecycle({
        app,
        eventBus,
        releaseHttpRequests: senderId => httpTransport.releaseSender(senderId),
        ensureMainWindow: async () => {
            await app.whenReady();
            if (!mainWindow || mainWindow.isDestroyed()) await openMainWindow();
        },
        showMainWindow: () => {
            if (mainWindow && !mainWindow.isDestroyed()) presentMainWindow(mainWindow);
        },
        shutdownForProcessExit: () => irohTunnel.shutdownForProcessExit(),
    });

    app.on('activate', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            presentMainWindow(mainWindow);
            return;
        }
        void openMainWindow();
    });

    protocol.registerSchemesAsPrivileged([
        { scheme: BUNDLE_SCHEME, privileges: { ...BUNDLE_SCHEME_PRIVILEGES } },
    ]);

    void app.whenReady().then(async () => {
        console.log(`[boot] dev=${isDevMode()}, bundle ${UI_WEB_BUNDLE_DIR}`);
        const respond = createBundleResponder(UI_WEB_BUNDLE_DIR);
        protocol.handle(BUNDLE_SCHEME, (request) => respond(request.url));
        installApplicationMenu();
        await openMainWindow();
    });
}
