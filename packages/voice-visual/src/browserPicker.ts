import type {
    VoiceVisualBrowserPickerInput,
    VoiceVisualFeatureModule,
    VoiceVisualMountedBrowserPicker,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

type Picker = NonNullable<ReturnType<VoiceVisualFeatureModule['readVoiceBrowserPicker']>>;

/** Owns the disclosure shown by this mount. The attempt owns the resulting share. */
export function mountVoiceBrowserPicker(
    feature: Pick<VoiceVisualFeatureModule, 'readVoiceBrowserPicker'>,
    input: VoiceVisualBrowserPickerInput,
    mountSignal: AbortSignal,
): VoiceVisualMountedBrowserPicker | null {
    if (mountSignal.aborted) return null;
    const picker = feature.readVoiceBrowserPicker(input);
    if (!picker) return null;

    let pending: ReturnType<Picker['disclose']> = null;
    const cancelDisclosure = () => { pending = null; };

    return {
        rows: picker.rows,
        cancelDisclosure,
        disclose(choice) {
            if (mountSignal.aborted) return null;
            const decision = picker.disclose(choice);
            pending = decision;
            if (!decision) return null;
            return {
                disclosure: decision.disclosure,
                share() {
                    if (mountSignal.aborted || pending !== decision) return false;
                    cancelDisclosure();
                    return decision.share();
                },
            };
        },
    };
}
