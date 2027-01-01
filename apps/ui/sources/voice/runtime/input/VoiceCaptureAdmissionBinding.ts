import type { LocalVoiceCaptureOwner } from './LocalVoiceCaptureOwner';
import type {
    VoiceCaptureAdmissionController,
    VoiceCaptureAdmissionLease,
    VoiceCaptureProductOwner,
} from './VoiceCaptureAdmissionController';
import { VoiceCaptureBusyError } from './VoiceCaptureAdmissionController';

export { VoiceCaptureBusyError } from './VoiceCaptureAdmissionController';

type CaptureStopOptions = Readonly<{ preserveRecording?: boolean }>;

type CaptureOwner = Pick<
    LocalVoiceCaptureOwner,
    'startCapture' | 'stopCapture' | 'stopSession'
> & Readonly<{
    stopSession(sessionId?: string | null, options?: CaptureStopOptions): Promise<void>;
}>;

export type VoiceCaptureAdmissionBinding = CaptureOwner & Readonly<{
    releaseAdmission: (sessionId?: string | null) => void;
}>;

export function createVoiceCaptureAdmissionBinding<Start extends { sessionId: string }, Stop, Result>(input: Readonly<{
    admission: VoiceCaptureAdmissionController;
    captureOwner: Readonly<{
        startCapture(args: Start): Promise<void>;
        stopCapture(args: Stop): Promise<Result>;
        stopSession: CaptureOwner['stopSession'];
    }>;
    productOwner: VoiceCaptureProductOwner;
}>) {
    let active: Readonly<{
        sessionId: string;
        lease: VoiceCaptureAdmissionLease;
    }> | null = null;

    const releaseAdmission = (sessionId?: string | null): void => {
        const admission = active;
        if (!admission) return;
        if (sessionId && admission.sessionId !== sessionId) return;
        active = null;
        admission.lease.release();
    };

    return {
        releaseAdmission,
        startCapture: async (args: Start) => {
            if (active) {
                throw new VoiceCaptureBusyError(active.lease.owner);
            }
            const admission = input.admission.acquire(input.productOwner);
            if (admission.status === 'busy') {
                throw new VoiceCaptureBusyError(admission.activeOwner);
            }
            active = {
                sessionId: args.sessionId,
                lease: admission.lease,
            };
            try {
                await input.captureOwner.startCapture(args);
            } catch (error) {
                releaseAdmission(args.sessionId);
                throw error;
            }
        },
        stopCapture: (args: Stop) => input.captureOwner.stopCapture(args),
        stopSession: async (sessionId?: string | null, options?: CaptureStopOptions) => {
            try {
                await input.captureOwner.stopSession(sessionId, ...(options ? [options] : []));
            } finally {
                releaseAdmission(sessionId);
            }
        },
    };
}
