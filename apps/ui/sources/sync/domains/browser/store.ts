import type {
    BrowserCommandV1,
    BrowserDaemonViewV1,
    BrowserPlatformV1,
    BrowserTargetPolicyDecisionV1,
    BrowserViewTargetV1,
} from "@happier-dev/protocol";

import type { DesktopWebViewNativeAvailability } from "./adapters/desktopWebView";
import type { BrowserOpenEngineOverride } from './adapters/selection';
import type { BrowserViewState } from "./types";
import { createBrowserControlState } from "./control/reducer";
import { dispatchBrowserControlCommand } from "./control/commands";

export const DEFAULT_BROWSER_SESSION_ID = "browser_session_default";

/** The daemon discovery owns the exact capture source; every viewer opens that source. */
export function resolveBrowserDaemonStreamTarget(view: BrowserDaemonViewV1): BrowserViewTargetV1 | null {
    if (!view.captureSource || view.captureSource.sourceId !== view.sourceId || view.captureSource.sourceKind !== 'browser') return null;
    return { kind: 'streamedBrowser', targetId: view.sourceId, streamId: view.sourceId,
        daemonView: { browserSessionId: view.browserSessionId, viewId: view.viewId },
        ...(view.target.display ? { display: view.target.display } : {}) };
}

/** Daemon view identity survives presentation scopes and in-place retargeting. */
export function resolveBrowserViewIdentityForTarget(
    target: BrowserViewTargetV1,
    presentation: Readonly<{ browserSessionId?: string; viewId?: string }> = {},
): Readonly<{ browserSessionId: string; viewId: string }> {
    if (target.kind === 'streamedBrowser' && target.daemonView) return target.daemonView;
    return {
        browserSessionId: presentation.browserSessionId ?? DEFAULT_BROWSER_SESSION_ID,
        viewId: presentation.viewId ?? `browser_view:${target.targetId}`,
    };
}

/**
 * Canonical `viewId` for a browser target's content/view record. Exposed so the open-routing
 * owner (and any caller) agrees on the same identity as {@link openBrowserTarget} without
 * duplicating identity construction. Ordering authority stays in `control/**`.
 */
export function resolveBrowserViewIdForTarget(target: BrowserViewTargetV1): string {
    return resolveBrowserViewIdentityForTarget(target).viewId;
}

function resolveInitialCurrentUrl(target: BrowserViewTargetV1): string | undefined {
    return target.kind === "externalUrl" ? target.url : undefined;
}

export function createBrowserViewState(): BrowserViewState {
    return createBrowserControlState();
}

export function openBrowserTarget(
    state: BrowserViewState,
    target: BrowserViewTargetV1,
    options: Readonly<{
        browserSessionId?: string;
        viewId?: string;
        platform: BrowserPlatformV1;
        currentUrl?: string;
        currentUrlExpiresAt?: number;
        targetPolicyDecision?: BrowserTargetPolicyDecisionV1 | null;
        desktopWebViewAvailability?: DesktopWebViewNativeAvailability | null;
        nativeViewCaptureHandlerRegistered?: boolean;
        engineOverride?: BrowserOpenEngineOverride;
    }>,
): BrowserViewState {
    const identity = resolveBrowserViewIdentityForTarget(target, options);
    const command = {
        kind: "openView",
        commandId: `browser_command:${identity.viewId}:open`,
        ...identity,
        target,
        platform: options.platform,
        ...(options.engineOverride ? { engineOverride: options.engineOverride } : {}),
        currentUrl: options.currentUrl ?? resolveInitialCurrentUrl(target),
        currentUrlExpiresAt: options.currentUrlExpiresAt,
        focus: true,
    } satisfies BrowserCommandV1;
    return dispatchBrowserControlCommand(state, command, {
        targetPolicyDecision: options.targetPolicyDecision,
        desktopWebViewAvailability: options.desktopWebViewAvailability,
        nativeViewCaptureHandlerRegistered: options.nativeViewCaptureHandlerRegistered,
    }).state;
}
