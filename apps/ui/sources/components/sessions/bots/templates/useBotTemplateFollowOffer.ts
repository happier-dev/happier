import * as React from 'react';
import { BotTemplateArtifactHeaderV1StoredSchema, resolveBotTemplateArtifactReleaseSourceV2,
    type BotTemplateInstance, type BotTemplateRegistryReleaseSourceV2 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { readBotTemplateUpdateOfferV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { readBundledBotTemplate } from '@happier-dev/plugins-bot-templates/catalog';
import { useArtifactRows } from '@/sync/domains/state/storage';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

export type BotTemplateFollowOffer = Readonly<{
    offer: ReturnType<typeof readBotTemplateUpdateOfferV1>;
    name: string | null;
    /** The template author's display name, when the Artifact row carries it. */
    author: string | null;
    version: string;
}>;

export type BotTemplateReleasedHeader = Readonly<{
    title: string;
    version: string;
    author: string | null;
    /** Store lineage directs existing Info controls to the same Community update owner. */
    registrySource: BotTemplateRegistryReleaseSourceV2 | null;
}>;

function projectReleasedHeader(source: Readonly<{ serverId: string; artifactId: string }>, header: unknown, author: string | null): BotTemplateReleasedHeader | null {
    const parsed = BotTemplateArtifactHeaderV1StoredSchema.safeParse(header);
    if (!parsed.success || parsed.data.state !== 'released') return null;
    const effectiveSource = resolveBotTemplateArtifactReleaseSourceV2({ ...source, header: parsed.data });
    return { title: parsed.data.title, version: parsed.data.version, author,
        registrySource: effectiveSource.kind === 'registry' ? effectiveSource : null };
}

/**
 * A released template's header: the exact pushed row when this Home has it, else one header read. The author's editor
 * (its draft's release) and a recipient's Info (the template it follows) both read it here. Never the release content.
 */
export function useBotTemplateReleasedHeader(source: Readonly<{ serverId: string; artifactId: string }> | null): BotTemplateReleasedHeader | null {
    const ids = React.useMemo(() => source ? [source.artifactId] : [], [source?.artifactId]);
    const [row] = useArtifactRows(ids);
    const { binding } = useServerCredentialAccountScopeBinding(source?.serverId);
    const pushed = row?.sourceServerId && source && areServerProfileIdentifiersEquivalent(row.sourceServerId, source.serverId)
        ? BotTemplateArtifactHeaderV1StoredSchema.safeParse(row.rawHeader ?? row.header) : null;
    const header = source && pushed?.success ? projectReleasedHeader(source, pushed.data, row?.ownerDisplayName ?? null) : null;
    const key = JSON.stringify([source?.serverId, source?.artifactId, binding?.scope, binding?.revision]);
    const [read, setRead] = React.useState<Readonly<{ key: string; header: BotTemplateReleasedHeader | null }> | null>(null);
    React.useEffect(() => {
        if (!source || header || !binding) return;
        const controller = new AbortController();
        void import('@/sync/ops/actions/botTemplateActionDeps')
            .then(({ readUiBotTemplateReleaseHeader }) => readUiBotTemplateReleaseHeader({ ...source,
                expectedAccountId: binding.scope.accountId }, controller.signal))
            .then(result => { if (!controller.signal.aborted && binding.isCurrent()) setRead({ key, header: result }); },
                () => { if (!controller.signal.aborted && binding.isCurrent()) setRead({ key, header: null }); });
        return () => controller.abort();
    }, [key, Boolean(header), row?.headerVersion, binding]);
    return header ?? (binding?.isCurrent() && read?.key === key ? read.header : null);
}

/** Info follows exact pushed headers; its opening fallback never reads release content or the retained base. */
export function useBotTemplateFollowState(instance: BotTemplateInstance): Readonly<{
    offer: BotTemplateFollowOffer | null;
    registrySource: BotTemplateRegistryReleaseSourceV2 | null;
}> {
    const source = instance.source.kind === 'artifact' && instance.follow ? instance.source : null;
    const released = useBotTemplateReleasedHeader(source);
    const bundled = instance.source.kind === 'plugin' ? readBundledBotTemplate(instance.source, 'update')?.release : null;
    if (bundled) return { offer: { offer: readBotTemplateUpdateOfferV1(instance, bundled.version),
        name: bundled.content.identity.name, author: t('botTemplates.fromHappier'), version: bundled.version }, registrySource: null };
    return { offer: released ? { offer: readBotTemplateUpdateOfferV1(instance, released.version), name: released.title,
        author: released.author, version: released.version } : null, registrySource: released?.registrySource ?? null };
}
