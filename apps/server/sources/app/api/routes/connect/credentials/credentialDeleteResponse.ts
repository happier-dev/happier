import type { QualifiedConnectedServiceCredentialDeleteResult } from '../qualifiedConnectedAccounts/credentialRepository';

export function projectConnectedAccountCredentialDeleteResponse(
    result: Extract<QualifiedConnectedServiceCredentialDeleteResult, {
        status: 'deleted' | 'managed_resources_review_required';
    }>,
) {
    if (result.status === 'deleted') {
        return { statusCode: 200 as const, body: { success: true as const } };
    }
    return {
        statusCode: 409 as const,
        body: { error: result.status, resources: [...result.resources] },
    };
}
