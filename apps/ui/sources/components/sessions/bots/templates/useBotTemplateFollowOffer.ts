import * as React from 'react';
import { BotTemplateArtifactHeaderV1StoredSchema, resolveBotTemplateArtifactReleaseSourceV2,
    type BotTemplateInstance, type BotTemplateRegistryReleaseSourceV2 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { readBotTemplateUpdateOfferV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { readBundledBotTemplate } from '@happier-dev/plugins-bot-templates/catalog';
import { useArtifactRows } from '@/sync/domains/state/storage';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { subscribeBotTemplateArtifactChanges } from './botTemplateArtifactChanges';
import type { readUiBotTemplateHeader } from '@/sync/ops/actions/botTemplateActionDeps';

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

type TemplateAddress = Readonly<{ serverId: string; artifactId: string }>;
type TemplateHeader = NonNullable<Awaited<ReturnType<typeof readUiBotTemplateHeader>>>;

/** Observe an addressed header without opening the template content. */
function useBotTemplateHeader(source: TemplateAddress | null, kind: 'draft' | 'released',
    pushed: TemplateHeader | null = null, headerVersion?: number): TemplateHeader | null | undefined {
    const fresh = kind === 'draft';
    const { binding } = useServerCredentialAccountScopeBinding(source?.serverId);
    const key = source ? JSON.stringify([source.serverId, source.artifactId, binding?.scope, binding?.revision]) : null;
    const [read, setRead] = React.useState<Readonly<{ key: string; result: TemplateHeader | null }> | null>(null);
    React.useEffect(() => {
        if (!source || key === null) {
            setRead(null);
            return;
        }
        if (pushed || !binding) return;
        let pending: AbortController | undefined;
        const refresh = () => {
            pending?.abort();
            const controller = new AbortController();
            pending = controller;
            const publish = (result: TemplateHeader | null | undefined) => {
                if (result !== undefined && !controller.signal.aborted && binding.isCurrent()) setRead({ key, result });
            };
            void import('@/sync/ops/actions/botTemplateActionDeps')
                .then(({ readUiBotTemplateHeader }) => readUiBotTemplateHeader({ ...source,
                    expectedAccountId: binding.scope.accountId, fresh }, controller.signal))
                .then(publish, () => {});
        };
        refresh();
        const unsubscribe = fresh ? subscribeBotTemplateArtifactChanges(binding, refresh, source.artifactId) : undefined;
        return () => { pending?.abort(); unsubscribe?.(); };
    }, [key, Boolean(pushed), headerVersion, binding, fresh]);
    if (pushed) return pushed;
    return binding?.isCurrent() && read?.key === key ? read.result : undefined;
}

export function useBotTemplateDraftIsGone(source: TemplateAddress | null): boolean {
    const result = useBotTemplateHeader(source, 'draft');
    return result !== undefined && result?.header.state !== 'draft';
}

/** The editor and the recipient's Info use the pushed release header, with an addressed read as fallback. */
export function useBotTemplateReleasedHeader(source: TemplateAddress | null): BotTemplateReleasedHeader | null {
    const ids = React.useMemo(() => source ? [source.artifactId] : [], [source?.artifactId]);
    const [row] = useArtifactRows(ids);
    const parsed = row?.sourceServerId && source && areServerProfileIdentifiersEquivalent(row.sourceServerId, source.serverId)
        ? BotTemplateArtifactHeaderV1StoredSchema.safeParse(row.rawHeader ?? row.header) : null;
    const pushed = parsed?.success && parsed.data.state === 'released'
        ? { header: parsed.data, author: row?.ownerDisplayName ?? null } : null;
    const result = useBotTemplateHeader(source, 'released', pushed, row?.headerVersion);
    if (!source || result?.header.state !== 'released') return null;
    const { header, author } = result;
    const effectiveSource = resolveBotTemplateArtifactReleaseSourceV2({ ...source, header });
    return { title: header.title, version: header.version, author,
        registrySource: effectiveSource.kind === 'registry' ? effectiveSource : null };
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
