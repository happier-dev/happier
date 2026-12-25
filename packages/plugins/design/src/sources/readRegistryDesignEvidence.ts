import { isPluginActionApprovalRequestCreated, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { DesignEvidenceV1 } from './designEvidenceV1.js';
import { extractDesignEvidence } from './extractDesignEvidence.js';

/** A registry item is read by the person's own Account, so a page and an Agent's Action read it the same way, on any computer. */
export async function readRegistryDesignEvidence(
    read: (input: Readonly<{ kind: 'designSystem'; sourceId: string; itemId: string; version: string }>) => Promise<unknown>,
    source: Readonly<{ sourceId: string; itemId: string; version: string }>,
): Promise<DesignEvidenceV1> {
    const result = await read({ kind: 'designSystem', sourceId: source.sourceId, itemId: source.itemId, version: source.version });
    if (isPluginActionApprovalRequestCreated(result)) {
        throw new PluginError({ code: 'design_source_approval_required', message: 'Approve the requested source operation to continue.', details: result });
    }
    const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(result);
    if (item.payload.kind !== 'designSystem' || item.payload.state !== 'ready') {
        throw new PluginError({ code: 'design_evidence_unavailable', message: 'The pinned registry Design System is unavailable.' });
    }
    const { ref, designMarkdown, tokensCss } = item.payload;
    return extractDesignEvidence({ source: 'registry', locator: `${ref.repo}#${ref.path}`, revision: ref.commit,
        designMarkdown, tokensCss, license: item.summary.license });
}
