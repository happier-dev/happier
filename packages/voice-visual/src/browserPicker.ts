import type {
    VoiceVisualBrowserActionDispatch,
    VoiceVisualBrowserCall,
    VoiceVisualBrowserPickerInput,
    VoiceVisualFeatureModule,
    VoiceVisualRefusal,
    VoiceVisualMountedBrowserPicker,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

type Picker = NonNullable<ReturnType<VoiceVisualFeatureModule['readVoiceBrowserPicker']>>;
type TurnBrowserCall = Omit<VoiceVisualBrowserCall, 'selection'>;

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
    mountSignal.addEventListener('abort', cancelDisclosure, { once: true });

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
                    if (pending !== decision) return false;
                    cancelDisclosure();
                    return decision.share();
                },
            };
        },
    };
}

/** Bind once at turn entry. The existing Action adapter owns authority and cancellation. */
export function bindVoiceBrowserActions<Result extends { ok: boolean }>(
    feature: Pick<VoiceVisualFeatureModule, 'readVoiceVisualSelection' | 'executeBrowserAction'>,
    attemptId: string,
    execute: VoiceVisualBrowserActionDispatch<Result>,
): (call: TurnBrowserCall) => Promise<Result | VoiceVisualRefusal> {
    const selection = feature.readVoiceVisualSelection(attemptId);
    return call =>
        feature.executeBrowserAction({ ...call, selection }, execute);
}
