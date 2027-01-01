import * as React from 'react';

import type { PromptArtifactRefV1 } from '@happier-dev/protocol/prompts/library/promptArtifactRefsV1';

import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScope, useArtifacts, useArtifactsLoaded } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { promptStackDocumentChoices } from './promptStackDocumentChoices';

const INSTRUCTION_KINDS: readonly string[] = Object.freeze(['prompt_doc.v2']);
const CONTEXT_KINDS: readonly string[] = Object.freeze(['memory_doc.v1', 'prompt_doc.v2']);
const NO_KINDS: readonly string[] = Object.freeze([]);

/**
 * The active Account's prompts and memory documents to choose from. Being `enabled` is the demand: it reuses Sync's
 * selected inventory, with its recovery and cancellation, and until `loaded` no rows are not evidence of an empty library.
 */
export function usePromptStackDocuments(props: Readonly<{
    enabled: boolean;
    serverId: string;
    attachedRefs: readonly PromptArtifactRefV1[];
    /** Instructions is a PromptDoc-only selection, not general Context. */
    purpose?: 'context' | 'instructions';
}>) {
    const { enabled, serverId, attachedRefs, purpose } = props;
    const artifacts = useArtifacts(enabled ? 'promptLibrary' : 'none');
    const scope = useActiveServerAccountScope(serverId);
    const lifetime = React.useMemo(() => captureActiveServerAccountScopeLifetime(), [scope?.serverId, scope?.accountId]);
    const admitted = enabled && Boolean(scope && lifetime?.isCurrent());
    const kinds = purpose === 'instructions' ? INSTRUCTION_KINDS : CONTEXT_KINDS;
    const loaded = useArtifactsLoaded(kinds);
    const inventory = useArtifactInventoryRead(admitted && !loaded, admitted ? kinds : NO_KINDS);
    const choices = React.useMemo(() => !scope || !lifetime?.isCurrent() ? [] : promptStackDocumentChoices({
        artifacts, attachedRefs, purpose, serverId: scope.serverId, untitled: t('promptLibrary.untitledPrompt'),
    }), [artifacts, attachedRefs, purpose, scope, lifetime]);
    return { choices, loaded, admitted, unavailable: !admitted || inventory.failed, retry: inventory.retry, lifetime };
}
