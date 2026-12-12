import { happierVoicePersonaIdSchema, happierVoicePersonas, type HappierVoicePersonaId } from '@happier-dev/protocol/voice/hostedVoice';
import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/hostedConversation';
import clara from '@/assets/sounds/voice-personas/clara.wav';
import nora from '@/assets/sounds/voice-personas/nora.wav';
import milo from '@/assets/sounds/voice-personas/milo.wav';
import lina from '@/assets/sounds/voice-personas/lina.wav';
import hugo from '@/assets/sounds/voice-personas/hugo.wav';
import type { SettingOperationResult } from '@/components/settings/catalog/settingDeclarations';
import { playRealtimeCatalogPreview } from './panels/realtime/catalogPreview';

const samples = { clara, nora, milo, lina, hugo } satisfies Record<HappierVoicePersonaId, number>;

export function playHostedPersonaPreview(voiceId: string, lifetime: Readonly<{
    signal?: AbortSignal;
    isCurrent(): boolean;
}>): Promise<SettingOperationResult> {
    const persona = happierVoicePersonaIdSchema.safeParse(voiceId);
    if (!persona.success) return Promise.resolve({ status: 'unavailable', reason: 'voice_not_found' });
    const id = persona.data;
    return playRealtimeCatalogPreview({
        ...lifetime,
        providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID,
        row: { id, name: happierVoicePersonas[id].displayName },
        source: samples[id],
    });
}
