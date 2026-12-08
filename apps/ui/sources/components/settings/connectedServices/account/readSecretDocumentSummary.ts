export type SecretDocumentSummary = Readonly<{ kind: 'serviceAccount'; identity: string }> | Readonly<{ kind: 'json'; keys: number }>;

/** Recognize the document format, never the selected provider. Unknown keys are never displayed. */
export function readSecretDocumentSummary(value: string): SecretDocumentSummary | null {
    try {
        const document: unknown = JSON.parse(value);
        if (!document || typeof document !== 'object' || Array.isArray(document)) return null;
        if ('type' in document && document.type === 'service_account') {
            const project = 'project_id' in document && typeof document.project_id === 'string' ? document.project_id : '';
            const email = 'client_email' in document && typeof document.client_email === 'string' ? document.client_email : '';
            const identity = [project, email].filter(Boolean).join(' · ');
            if (identity) return { kind: 'serviceAccount', identity };
        }
        return { kind: 'json', keys: Object.keys(document).length };
    } catch { return null; }
}
