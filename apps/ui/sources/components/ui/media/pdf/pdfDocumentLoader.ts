import type { PDFDocumentLoadingTask } from 'pdfjs-dist';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';

export interface PdfDocumentHandle { readonly numPages: number; }
type PasswordResponse = (password: string | Error) => void;
export type PdfPasswordReason = 'required' | 'incorrect';
export type PdfDocumentFailure = 'protected' | 'invalid' | 'failed';
export interface PdfLoadingTask<T extends PdfDocumentHandle = PdfDocumentHandle> {
    readonly promise: Promise<T>;
    onPassword?: PDFDocumentLoadingTask['onPassword'];
    destroy(): Promise<void>;
}
export type PdfLoadResult<T> = Readonly<{ status: 'ready'; document: T }> | Readonly<{ status: 'cancelled' }>
    | Readonly<{ status: 'error'; reason: PdfDocumentFailure }>;

type PdfPasswordPrompt = Readonly<{
    responses: Readonly<{ NEED_PASSWORD: number; INCORRECT_PASSWORD: number }>;
    onChallenge(reason: PdfPasswordReason): void;
}>;

function classifyPdfLoadError(error: unknown): PdfDocumentFailure {
    if (!(error instanceof Error)) return 'failed';
    if (error.name === 'InvalidPDFException') return 'invalid';
    if (error.name === 'PasswordException') return 'protected';
    // PDF.js forwards worker FormatErrors as UnknownErrorException, preserving their message.
    if (error.name === 'UnknownErrorException'
        && (error.message === 'unknown encryption method' || error.message === 'unsupported encryption algorithm')) return 'protected';
    return 'failed';
}

export function createPdfDocumentLoader<T extends PdfDocumentHandle>(options: Readonly<{
    getDocument(bytes: Uint8Array): PdfLoadingTask<T>;
    setDocument(document: T | null, signal?: AbortSignal): void;
    passwordPrompt?: PdfPasswordPrompt;
}>) {
    type Entry = { task: PdfLoadingTask<T> | null; listeners: AbortController; answer: PasswordResponse | null };
    let current: Entry | null = null;
    let disposed = false;
    const detach = () => {
        const previous = current; current = null;
        options.setDocument(null);
        if (previous) previous.answer = null;
        previous?.listeners.abort();
        // The loading task owns both pending work and the resolved document's worker/transport.
        return previous?.task?.destroy() ?? Promise.resolve();
    };
    return {
        async load(bytes: Uint8Array): Promise<PdfLoadResult<T>> {
            if (disposed) return { status: 'cancelled' };
            const cleanup = detach();
            const entry: Entry = { task: null, listeners: new AbortController(), answer: null };
            current = entry;
            // Start synchronously: a pending task is owned even if a second load arrives immediately.
            try {
                if (resolveFileViewerKind({ path: 'preview.pdf', head: bytes }).kind !== 'pdf') {
                    await cleanup;
                    if (current !== entry || disposed) return { status: 'cancelled' };
                    current = null;
                    return { status: 'error', reason: 'invalid' };
                }
                entry.task = options.getDocument(bytes);
                const prompt = options.passwordPrompt;
                if (prompt) {
                    entry.task.onPassword = (answer: PasswordResponse, code: number) => {
                        if (current !== entry) {
                            answer(new Error('PDF task was closed'));
                            return;
                        }
                        const reason = code === prompt.responses.NEED_PASSWORD ? 'required'
                            : code === prompt.responses.INCORRECT_PASSWORD ? 'incorrect' : null;
                        if (reason === null) {
                            answer(new Error('Unsupported PDF password response'));
                            return;
                        }
                        entry.answer = answer;
                        prompt.onChallenge(reason);
                    };
                }
                // Observe parser failure immediately, even while an old worker is destroying.
                const [document] = await Promise.all([entry.task.promise, cleanup]);
                // Superseding detach already destroyed this task, including any late document.
                if (current !== entry || disposed) return { status: 'cancelled' };
                entry.answer = null;
                options.setDocument(document, entry.listeners.signal);
                return { status: 'ready', document };
            } catch (error) {
                if (current !== entry || disposed) return { status: 'cancelled' };
                await detach();
                return { status: 'error', reason: classifyPdfLoadError(error) };
            }
        },
        submitPassword(password: string): void {
            if (!current?.answer) return;
            const answer = current.answer;
            current.answer = null;
            answer(password);
        },
        clear: detach,
        async dispose() { disposed = true; await detach(); },
    };
}
