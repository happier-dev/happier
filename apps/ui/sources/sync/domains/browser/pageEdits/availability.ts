import type { BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';

import { isManagedBrowserView } from '../control/commands';
import { resolveBrowserViewPageTarget } from '../shell/address';
import type { PageEditorAvailability, PageEditorBrowserView } from './types';

export function readPageEditorAvailability(
    view: PageEditorBrowserView | null,
    environmentId: string | null,
): PageEditorAvailability {
    if (view?.adapterKind === 'userBrowserExtension') return { kind: 'connectedChrome' };
    if (!view || view.engineKind !== 'streamedSurface' || !isManagedBrowserView(view)
        || view.target.kind === 'simulatorPreview' || view.target.kind === 'hostedPluginWeb') {
        return { kind: 'unsupportedTarget' };
    }
    return environmentId ? { kind: 'ready', environmentId } : { kind: 'noEnvironment' };
}

export function reopenConnectedPageInManagedBrowser<Result>(
    view: PageEditorBrowserView | null,
    open: (target: BrowserViewTargetV1, options: { platform: PageEditorBrowserView['platform']; engineOverride: 'managed' }) => Result,
): Result | null {
    if (!view || readPageEditorAvailability(view, null).kind !== 'connectedChrome') return null;
    const target = resolveBrowserViewPageTarget(view);
    return target ? open(target, { platform: view.platform, engineOverride: 'managed' }) : null;
}
