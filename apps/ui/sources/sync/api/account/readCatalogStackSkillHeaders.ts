import { readHomeStackSkillHeadersV1 } from '@happier-dev/protocol/prompts/library/skills/convertStackSkillEntriesV1';
import type { PromptArtifactRefV1 } from '@happier-dev/protocol/prompts/library/promptArtifactRefsV1';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { PromptLibraryAccountContext } from './apiPromptLibraryCatalog';

export function readCatalogStackSkillHeaders(context: PromptLibraryAccountContext, refs: readonly PromptArtifactRefV1[], signal?: AbortSignal) {
    return readHomeStackSkillHeadersV1(refs, serverId => areServerProfileIdentifiersEquivalent(serverId, context.serverId), async ids => {
        context.assertCurrent();
        const results = await context.readArtifactHeaders(ids, { signal });
        context.assertCurrent();
        return results.map(result => result.status === 'rejected' ? result : {
            status: 'fulfilled',
            value: result.value ? { header: result.value.rawHeader ?? null } : null,
        });
    });
}
