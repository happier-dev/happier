import * as React from 'react';
import { getBuiltinWorkflowCatalogV1, parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { getWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { affectsSelectedWorkflowDefinition, useWorkflowPluginSource } from '../library/workflowLibraryReads';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { usePreferredLanguage } from '@/text';
import { localizeWorkflowBuiltinDefinition } from './workflowBuiltinInputPresentation';
import { formatWorkflowDefinitionLibraryTitle } from './workflowProblemPresentation';

/**
 * A Run's admitted definition as its page shows it: the steps of a built-in under their translated names. A new start keeps the admitted one.
 * An Agent hands over the starter's own steps instead of its address; there only what still reads as shipped is translated.
 */
export function useWorkflowRunShownDefinition(definition: WorkflowDefinitionV1 | null, catalogRef: string | null): WorkflowDefinitionV1 | null {
    const origin = catalogRef ?? definition?.starterOrigin;
    const builtin = origin === undefined ? undefined : getBuiltinWorkflowCatalogV1().find((item) => item.id === origin);
    const builtinId = builtin?.id;
    const shipped = catalogRef === null ? builtin?.definition : undefined;
    const language = usePreferredLanguage(builtinId !== undefined);
    return React.useMemo(() => definition === null || builtinId === undefined ? definition
        : localizeWorkflowBuiltinDefinition(builtinId, definition, language, shipped), [builtinId, definition, language, shipped]);
}

/** Accessible definition content, shared by child bindings and trigger inputs. Saved/shared
 * references always use Get: list metadata is not content-disclosure authority. */
export function useWorkflowReferenceDefinition(ref: string | null, libraryEnabled = true, accountLifetime?: ServerAccountScopeLifetime | null): Readonly<{
    definition: WorkflowDefinitionV1 | null;
    /** Saved/plugin identity from this exact read; built-in titles belong to the catalog. */
    title: string | null;
    status: 'idle' | 'loading' | 'failed' | 'ready';
    retry: () => void;
}> {
    accountLifetime = useWorkflowAccountLifetime(accountLifetime);
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = accountLifetime === undefined ? activeLifetime : accountLifetime;
    const scope = lifetime?.scope ?? null;
    const scopeKey = scope ? serverAccountScopeKeySuffix(scope) : null;
    const reference = parseWorkflowDefinitionRefV1(ref);
    const builtinRef = reference?.kind === 'builtin' ? ref : null;
    const language = usePreferredLanguage(builtinRef !== null);
    const builtinDefinition = React.useMemo(() => {
        if (builtinRef === null) return null;
        const entry = getBuiltinWorkflowCatalogV1().find((item) => item.id === builtinRef);
        return entry ? localizeWorkflowBuiltinDefinition(entry.id, entry.definition, language) : null;
    }, [builtinRef, language]);
    const plugin = useWorkflowPluginSource(reference?.kind === 'plugin' ? ref : null, libraryEnabled, accountLifetime);
    const artifactId = reference?.kind === 'artifact' ? reference.artifactId : null;
    const [attempt, setAttempt] = React.useState(0);
    const [read, setRead] = React.useState<Readonly<{
        ref: string; scopeKey: string; definition: WorkflowDefinitionV1 | null; title: string | null; failed: boolean;
        lifetime: ActiveServerAccountScopeLifetime;
    }> | null>(null);
    const retry = React.useCallback(() => setAttempt((current) => current + 1), []);
    React.useEffect(() => {
        if (!libraryEnabled || artifactId === null || !lifetime?.isCurrent()) return;
        return subscribeHomeAccountChange(event => {
            if (affectsSelectedWorkflowDefinition(event, lifetime, artifactId)) retry();
        });
    }, [artifactId, libraryEnabled, lifetime, retry]);
    React.useEffect(() => {
        if (!libraryEnabled || artifactId === null || scopeKey === null || lifetime === null) return;
        const controller = new AbortController();
        setRead(null);
        void getWorkflowDefinition({ definitionId: artifactId, signal: controller.signal,
            ...(accountLifetime === undefined ? {} : { accountLifetime }) }).then((result) => {
            if (!controller.signal.aborted && lifetime?.isCurrent()) {
                setRead({ ref: artifactId, scopeKey, definition: result.definition, title: formatWorkflowDefinitionLibraryTitle(result), failed: false, lifetime });
            }
        }).catch(() => {
            if (!controller.signal.aborted && lifetime?.isCurrent()) {
                setRead({ ref: artifactId, scopeKey, definition: null, title: null, failed: true, lifetime });
            }
        });
        return () => controller.abort();
    }, [artifactId, attempt, libraryEnabled, lifetime, scopeKey, accountLifetime]);
    if (ref === null) return { definition: null, title: null, status: 'idle', retry };
    if (reference?.kind === 'builtin') {
        return { definition: builtinDefinition, title: null, status: builtinDefinition === null ? 'failed' : 'ready', retry };
    }
    if (!libraryEnabled || scopeKey === null) return { definition: null, title: null, status: 'failed', retry };
    if (reference?.kind === 'plugin') {
        return { definition: plugin.source?.definition ?? null, title: plugin.source?.title ?? null,
            status: plugin.status === 'ready' ? 'ready' : plugin.status === 'loading' ? 'loading' : 'failed', retry: plugin.retry };
    }
    if (reference === null) return { definition: null, title: null, status: 'failed', retry };
    const current = read?.ref === artifactId && read.scopeKey === scopeKey && read.lifetime.isCurrent() ? read : null;
    return { definition: current?.definition ?? null, title: current?.title ?? null,
        status: current === null ? 'loading' : current.failed ? 'failed' : 'ready', retry };
}
