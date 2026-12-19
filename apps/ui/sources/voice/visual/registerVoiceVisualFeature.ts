import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

import type {
    DesktopOverlayInvoke,
    VoiceVisualFeatureHost,
    VoiceVisualFeatureModule,
    VoiceVisualFormStep,
    VoiceVisualGuidanceResult,
    VoiceVisualGuidanceSource,
    VoiceVisualOverlayPresentation,
    VoiceVisualWorkflowHost,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { executeVoiceToolSequence } from '../tools/executeVoiceToolSequence';

export type {
    VoiceVisualAccess,
    VoiceVisualBrowserCall,
    VoiceVisualBrowserPickerInput,
    VoiceVisualFeatureModule,
    VoiceVisualSelection,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

type RegisteredVoiceVisualFeature = Omit<VoiceVisualFeatureModule,
    'executeOrderedWorkflow' | 'showDesktopGuidance' | 'acknowledgeDesktopGuidancePaint'
> & Readonly<{
    executeOrderedWorkflow<Call, Result>(
        steps: readonly VoiceVisualFormStep<Call>[], signal: AbortSignal,
        ports: Omit<VoiceVisualWorkflowHost<Call, Result>, 'executeSequence'>,
    ): Promise<Result[]>;
    showDesktopGuidance(source: VoiceVisualGuidanceSource, presentation: VoiceVisualOverlayPresentation): Promise<VoiceVisualGuidanceResult>;
    acknowledgeDesktopGuidancePaint(): Promise<void>;
}>;

export type VoiceVisualFeatureRegistration =
    | RegisteredVoiceVisualFeature
    | Readonly<{
        available: false;
        reason: 'voice_visual_not_available';
        message: 'Voice visual assistance is not available in this build.';
    }>;

type VoiceVisualAttemptHost = Pick<VoiceVisualFeatureHost, 'attemptId' | 'signal' | 'readAccountScope'>;

const invokeOverlay: DesktopOverlayInvoke = async (command, input) => {
    const { invokeDesktopHost } = await import('@/utils/platform/desktopHost');
    await invokeDesktopHost<void>(command, input);
};

export async function registerVoiceVisualFeature(attempt: VoiceVisualAttemptHost): Promise<VoiceVisualFeatureRegistration> {
    let feature: { createVoiceVisualFeature(host: VoiceVisualFeatureHost): VoiceVisualFeatureModule };
    try {
        // TypeScript allows the source to be absent. Metro sees the literal after stripping types
        // and can omit the unresolved dependency because the import is inside a try block.
        feature = await import('../../../../../packages/voice-visual/src/index.ts' as string);
    } catch {
        return {
            available: false,
            reason: 'voice_visual_not_available',
            message: 'Voice visual assistance is not available in this build.',
        };
    }

    const [{ ACTION_ID_FAMILIES_V1 }, { BrowserAutomationActionKindV1Schema }] = await Promise.all([
        import('@happier-dev/protocol/actions/actionIds'),
        import('@happier-dev/protocol/browser/automation/v1'),
    ]);
    const registered = feature.createVoiceVisualFeature({
        ...attempt,
        accountScopesEqual: areServerAccountScopesEqual,
        mergeSignals: mergeAbortSignals,
        readBrowserAction(actionId) {
            const id = ACTION_ID_FAMILIES_V1.browser_automation.find(candidate => candidate === actionId);
            if (!id) return null;
            const kind = BrowserAutomationActionKindV1Schema.safeParse(id.split('.').at(-1));
            return kind.success ? { id, kind: kind.data } : null;
        },
    });
    return {
        ...registered,
        async executeOrderedWorkflow(steps, signal, ports) {
            const lifetime = mergeAbortSignals([attempt.signal, signal]);
            try {
                return await registered.executeOrderedWorkflow(steps, lifetime.signal, {
                    ...ports,
                    executeSequence: executeVoiceToolSequence,
                });
            } finally {
                lifetime.dispose();
            }
        },
        showDesktopGuidance: (source, presentation) => registered.showDesktopGuidance(invokeOverlay, source, presentation),
        acknowledgeDesktopGuidancePaint: () => registered.acknowledgeDesktopGuidancePaint(invokeOverlay),
    };
}
