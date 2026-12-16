import type { RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';

import { t } from '@/text';

/** A pack's one item type as its kind ("Sticker pack", "Emoji pack"), the word the Store and the picker share. */
export function assetPackKindWord(itemType: RegistryAssetPackPayloadV1['itemType']): string {
    switch (itemType) {
        case 'sticker': return t('agentInput.expressions.packSticker');
        case 'emoji': return t('agentInput.expressions.packEmoji');
        case 'icon': return t('agentInput.expressions.packIcon');
        case 'illustration': return t('agentInput.expressions.packIllustration');
        case 'photo': return t('agentInput.expressions.packPhoto');
    }
}
