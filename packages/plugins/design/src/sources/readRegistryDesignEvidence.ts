import { isPluginActionApprovalRequestCreated, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, REGISTRY_ITEMS_READ_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, type RegistryItemPointerV1Schema } from '@happier-dev/plugin-sdk/resources';
import type { z } from 'zod/v4';
import type { DesignSystemV1 } from '../artifacts/designSystemV1.js';
import { openPinnedStoreDesignItem } from '../artifacts/publishedDesignContentV1.js';
import type { DesignEvidenceV1 } from './designEvidenceV1.js';
import { extractDesignEvidence } from './extractDesignEvidence.js';

type RegistryDesignPointer = z.infer<typeof RegistryItemPointerV1Schema>;
type ReadRegistryDesign = (input: Readonly<RegistryDesignPointer & { kind: 'designSystem' }>) => Promise<unknown>;
export type RegistryDesignImport =
    | Readonly<{ kind: 'evidence'; evidence: DesignEvidenceV1 }>
    | Readonly<{ kind: 'published'; source: RegistryDesignPointer; system: DesignSystemV1; license?: string }>;

/** A registry item is read by the person's own Account, so a page and an Agent's Action read it the same way, on any computer. */
export async function readRegistryDesign(read: ReadRegistryDesign, source: RegistryDesignPointer): Promise<RegistryDesignImport> {
    const result = await read({ kind: 'designSystem', ...source });
    if (isPluginActionApprovalRequestCreated(result)) {
        throw new PluginError({ code: 'design_source_approval_required', message: 'Approve the requested source operation to continue.', details: result });
    }
    const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[REGISTRY_ITEMS_READ_ACTION_ID_V1].parse(result);
    const { payload, summary: { license } } = item;
    if (payload.kind === 'designSystem' && payload.state === 'published') {
        const { content } = openPinnedStoreDesignItem(item, 'designSystem', source, { includeAssets: false });
        if (content.kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1) {
            return { kind: 'published', source, system: content, license };
        }
    }
    if (payload.kind === 'designSystem' && payload.state === 'ready') {
        const { ref, designMarkdown, tokensCss } = payload;
        return { kind: 'evidence', evidence: extractDesignEvidence({ source: 'registry', locator: `${ref.repo}#${ref.path}`,
            revision: ref.commit, designMarkdown, tokensCss, license }) };
    }
    throw new PluginError({ code: 'design_evidence_unavailable', message: 'The pinned registry Design System is unavailable.' });
}

export async function readRegistryDesignEvidence(read: ReadRegistryDesign, source: RegistryDesignPointer): Promise<DesignEvidenceV1> {
    const result = await readRegistryDesign(read, source);
    if (result.kind === 'evidence') return result.evidence;
    return extractDesignEvidence({ source: 'registry', locator: `${source.sourceId}#${source.itemId}`,
        revision: source.version, designMarkdown: result.system.designMarkdown,
        declaredTokenModes: result.system.tokenModes, license: result.license });
}
