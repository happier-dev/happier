import { useMemo, type ComponentProps } from 'react';
import { parseLocator } from '@happier-dev/protocol/browser/automation/locators';
import { BrowserDiagnosticsElementPickerResultV1AnswerSchema, type BrowserDiagnosticsElementPickerResultV1 } from '@happier-dev/protocol/browser/diagnostics/v1';

import type { BrowserContextCapabilities } from '@happier-dev/protocol/features/payload/capabilities/browserCapabilities';

import type { BrowserShell } from '@/components/browser/BrowserShell';
import type { useBrowserStreamedChrome } from '@/components/browser/streamed/BrowserStreamedSurfaceScope';
import { useFeatureDetails } from '@/hooks/server/useFeatureDetails';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { randomUUID } from '@/platform/randomUUID';
import { PAGE_EDITOR_PREVIEW_BUNDLE } from '@/sync/domains/browser/pageEdits/previewBundle.generated';
import type { BrowserControlViewState } from '@/sync/domains/browser/control';
import { isManagedBrowserView } from '@/sync/domains/browser/control/commands';
import { browserPickerPointInCss, browserPickerRectInImage } from '@/sync/domains/browser/context/elementPickerAnnotationBridge';
import { createManagedChromiumBrowserAnnotationCaptureProvider } from '@/sync/domains/browser/context/managedChromiumAnnotationProvider';
import type { PageEditorPartKind, PageEditorPartReference, PageEditorPick } from '@/sync/domains/browser/pageEdits/types';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import type { PageEditorHostInput } from './usePageEditorHost';

type BrowserShellProps = ComponentProps<typeof BrowserShell>;

export type PageEditorRuntimeInput = Readonly<{
    view: BrowserControlViewState | null;
    lifetime: PageEditorHostInput['lifetime'];
    browserDiagnostics: BrowserShellProps['browserDiagnostics'];
    browserContext: BrowserShellProps['browserContext'];
    viewport: NonNullable<ReturnType<typeof useBrowserStreamedChrome>>['viewport'] | null;
    compact?: boolean;
}>;

export type PageEditorRuntime = Pick<PageEditorHostInput, 'diagnostics' | 'record' | 'publishedRules'>
    & Required<Pick<PageEditorHostInput, 'deviceShown'>>;

const inactiveRuntime: PageEditorRuntime = { deviceShown: 'computers' };
const unavailable: PageEditorPick = { kind: 'unavailable' };

function partKind(tag: string): PageEditorPartKind {
    switch (tag) {
        case 'button': return 'button';
        case 'a':
        case 'link': return 'link';
        case 'img':
        case 'image': return 'image';
        case 'form': return 'form';
        case 'heading':
        case 'h1':
        case 'h2':
        case 'h3':
        case 'h4':
        case 'h5':
        case 'h6': return 'heading';
        case 'paragraph':
        case 'span':
        case 'p': return 'text';
        default: return 'box';
    }
}

function siblingReference(
    sibling: BrowserDiagnosticsElementPickerResultV1['previous'],
): PageEditorPartReference | null {
    if (!sibling) return null;
    const { selectorPath, tag, role, accessibleName } = sibling;
    return {
        kind: partKind(role || tag), tag, partName: accessibleName ?? null,
        target: { kind: 'selector', selector: selectorPath, matchCount: 1 },
    };
}

export function usePageEditorRuntime({ view, lifetime, browserDiagnostics, browserContext, viewport, compact }: PageEditorRuntimeInput): PageEditorRuntime {
    const managed = isManagedBrowserView(view);
    const { browserSessionId, viewId, navigationGeneration, currentUrl } = view ?? {};
    const executeForDocument = browserDiagnostics?.executeForManagedDocument;
    const captureMachineId = browserDiagnostics?.daemonSnapshot?.machineId;
    const captureServerId = browserDiagnostics?.daemonSnapshot?.serverId;
    const captureProvider = browserContext?.managedAnnotationCaptureProvider ? browserContext.annotationCaptureProvider : null;
    const contextScope = browserContext?.accountScope;
    const contextEnabled = browserContext?.enabled !== false && !!browserContext;
    const homeContextCapabilities = useFeatureDetails<BrowserContextCapabilities | undefined>({
        featureId: 'browser.context', scope: { scopeKind: 'spawn', serverId: managed ? lifetime?.scope.serverId : null },
        fallback: undefined, select: features => features.capabilities.browser?.context,
    });
    const contextAllowed = contextEnabled && (!contextScope || !!lifetime && areServerAccountScopesEqual(lifetime.scope, contextScope));
    const captureAllowed = !browserContext || contextAllowed;
    const contextCapabilities = contextAllowed ? browserContext?.contextCapabilities ?? homeContextCapabilities : homeContextCapabilities;
    const scale = viewport?.deviceScaleFactor;
    const readView = useEventCallback(() => view);

    return useMemo(() => {
        if (!managed || !browserSessionId || !viewId || navigationGeneration === undefined || !currentUrl
            || !lifetime || !executeForDocument) return inactiveRuntime;
        const document = { browserSessionId, viewId, navigationGeneration, currentUrl };
        const requestScope = { browserSessionId, viewId, navigationGeneration };
        const execute = async (...args: Parameters<FrontDoorActionExecute>): ReturnType<FrontDoorActionExecute> => {
            if (!lifetime.isCurrent()) return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
            const { accountId, serverId } = lifetime.scope;
            return executeForDocument({ document, accountId, serverId }, ...args);
        };
        const readDocument = () => {
            const current = readView();
            return lifetime.isCurrent() && current?.browserSessionId === browserSessionId
                && current.viewId === viewId && current.navigationGeneration === navigationGeneration
                && current.currentUrl === currentUrl ? current : null;
        };
        const diagnostics: NonNullable<PageEditorRuntime['diagnostics']> = {
            preview: { execute, loaderSource: PAGE_EDITOR_PREVIEW_BUNDLE, imageScale: scale ?? null, keepSelectionVisibleOnResize: compact,
                async capture() {
                    const current = readDocument();
                    if (!current || !captureAllowed) return null;
                    const retired = new AbortController();
                    const retirement = lifetime.onRetire(() => retired.abort());
                    try {
                        const { serverId } = lifetime.scope;
                        let provider = captureProvider;
                        if (!provider && captureMachineId && captureServerId && areServerProfileIdentifiersEquivalent(captureServerId, serverId)) {
                            provider = createManagedChromiumBrowserAnnotationCaptureProvider({
                                machineId: captureMachineId, serverId, signal: retired.signal,
                                machineHappyHomeDir: resolveServerScopedMachine(storage.getState(), serverId, captureMachineId)?.metadata?.happyHomeDir,
                            });
                        }
                        if (!provider?.available) return null;
                        const result = await provider.captureViewport({ ...requestScope, adapterKind: current.adapterKind,
                            browserTarget: current.target, currentUrl, capturedAtMs: Date.now() });
                        return readDocument() && result.status === 'captured' ? result.source.uri : null;
                    } finally {
                        retirement.dispose();
                    }
                },
            },
            picker: {
                async pick(point) {
                    if (!scale || !('x' in point) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return unavailable;
                    const pickerRequestId = randomUUID();
                    const response = await execute('browser.diagnostics.elementPicker.start', {
                        ...requestScope, v: 1, pickerRequestId, tier: 'cdp', action: 'start',
                        point: browserPickerPointInCss(point, scale), diagnosticsInteractionEnabled: true, includeSiblings: true,
                    });
                    if (!response.ok) return unavailable;
                    const parsed = BrowserDiagnosticsElementPickerResultV1AnswerSchema.safeParse(response.result);
                    if (!parsed.success) return unavailable;
                    const result = parsed.data;
                    if (result.pickerRequestId !== pickerRequestId || result.viewId !== viewId
                        || result.navigationGeneration !== navigationGeneration || result.tier !== 'cdp') return unavailable;
                    if (result.status !== 'selected' || !result.selectorPath || !result.rect) return unavailable;
                    const locator = parseLocator(result.selectorPath);
                    if (locator.strategy === 'read-only') return unavailable;
                    const tag = result.tag ?? '';
                    const role = result.role ?? (locator.strategy === 'role' ? locator.role : '');
                    return { kind: 'picked', part: {
                        kind: partKind(role || tag), tag, partName: result.accessibleName ?? null, words: null,
                        target: { kind: 'selector', selector: result.selectorPath, matchCount: 1 }, matchCount: 1,
                        rect: browserPickerRectInImage(result.rect, scale), styles: {}, pageColors: [], parents: [],
                        previous: siblingReference(result.previous), next: siblingReference(result.next),
                        fallback: null, linkAddress: null, imageAddress: null, sameParts: 1,
                    } };
                },
            },
            // Project pages need no Session annotation model. The Machine Action decides capture for this document.
            readBrowserContext: () => {
                const current = readDocument();
                if (!current) return null;
                return { view: current, browserContextEnabled: true, contextCapabilities,
                    capturePage: (signal: AbortSignal) => execute('browser.context.capturePage', requestScope, { signal }) };
            },
        };
        return { deviceShown: 'computers', diagnostics };
    }, [compact, managed, browserSessionId, viewId, navigationGeneration, currentUrl, lifetime, executeForDocument,
        scale, contextCapabilities, captureAllowed, captureProvider, captureMachineId, captureServerId, readView]);
}
