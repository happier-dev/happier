import { vi } from 'vitest';

export async function loadExpoWebAudioRecorder() {
    const expo = Object.getOwnPropertyDescriptor(globalThis, 'expo');
    // Load the installed class that Metro uses on web. Only the Expo event bridge is stubbed.
    Object.defineProperty(globalThis, 'expo', {
        configurable: true,
        value: { ...globalThis.expo, SharedObject: class { emit() {} } },
    });
    try {
        // Outside expo-audio's published entry points: a literal here would type-check the library's own source.
        const source: string = '../../../../../../node_modules/expo-audio/src/AudioRecorder.web';
        return (await import(/* @vite-ignore */ source)).AudioRecorderWeb;
    } finally {
        if (expo) Object.defineProperty(globalThis, 'expo', expo);
        else Reflect.deleteProperty(globalThis, 'expo');
    }
}

export function createBrowserAudioRecorderStream(): MediaStream {
    const track = Object.assign(new EventTarget(), { stop: vi.fn() });
    return { getTracks: () => [track] } as unknown as MediaStream;
}

export function createBrowserAudioRecorderMediaDevices(
    getUserMedia = async () => createBrowserAudioRecorderStream(),
) {
    return Object.assign(new EventTarget(), { getUserMedia, enumerateDevices: async () => [] });
}

export function installBrowserAudioRecorderBoundary(options: Readonly<{
    onPrepare?: () => void;
    onStart?: () => void;
    onStop?: () => void;
    stopsWhenTracksEnd?: boolean;
    uri?: string;
}> = {}) {
    class BrowserAudioRecorder extends EventTarget {
        static isTypeSupported = () => true;
        readonly mimeType = 'audio/webm';
        state: RecordingState = 'inactive';

        constructor(readonly stream: MediaStream) {
            super();
            options.onPrepare?.();
            if (options.stopsWhenTracksEnd === false) return;
            for (const track of stream.getTracks()) {
                track.addEventListener('ended', () => {
                    if (this.state !== 'inactive' && stream.getTracks().every(track => track.readyState === 'ended')) {
                        this.finish();
                    }
                }, { once: true });
            }
        }

        start() {
            this.state = 'recording';
            options.onStart?.();
        }

        pause() { this.state = 'paused'; }
        resume() { this.state = 'recording'; }

        stop() {
            if (this.state === 'inactive') return;
            options.onStop?.();
            this.finish();
        }

        private finish() {
            this.state = 'inactive';
            this.dispatchEvent(Object.assign(new Event('dataavailable'), {
                data: new Blob(['recording'], { type: this.mimeType }),
            }));
            this.dispatchEvent(new Event('stop'));
        }
    }

    vi.stubGlobal('MediaRecorder', BrowserAudioRecorder);
    const createObjectURL = options.uri ? vi.spyOn(URL, 'createObjectURL').mockReturnValue(options.uri) : null;
    return { restoreObjectURL: () => createObjectURL?.mockRestore() };
}
