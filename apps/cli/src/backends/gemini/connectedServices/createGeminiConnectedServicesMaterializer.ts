import type {
  ConnectedServicesMaterializationDiagnostic,
  ConnectedServicesProviderMaterializer,
} from '@/daemon/connectedServices/materialize/providerMaterializerTypes';
import { resolveConnectedServicePreviousStateRoot } from '@/daemon/connectedServices/materialize/resolveConnectedServicePreviousStateRoot';

import { importGeminiChatSessionForResume } from './geminiChatSessionFiles';
import { materializeGeminiConnectedServiceAuth, resolveMaterializedGeminiHome } from './materializeGeminiConnectedServiceAuth';

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function createGeminiConnectedServicesMaterializer(): ConnectedServicesProviderMaterializer {
  return async (params) => {
    const gemini = params.recordsByServiceId.get('gemini') ?? null;
    if (!gemini) return null;
    const write = () => materializeGeminiConnectedServiceAuth({ rootDir: params.rootDir, record: gemini });
    const materialized = await (params.writeArtifacts ? params.writeArtifacts(write) : write());

    const diagnostics: ConnectedServicesMaterializationDiagnostic[] = [];
    const vendorResumeId = params.sessionStateMode === 'existing' ? null : asNonEmptyString(params.vendorResumeId);
    return {
      env: materialized.env,
      retainedHomeCredentialPath: materialized.credentialPath,
      diagnostics,
      cleanupOnFailure: params.cleanupRoot,
      cleanupOnExit: null,
      afterPromote: vendorResumeId ? async ({ finalRootDir }) => {
        // Check the home that Gemini will actually read before importing a conversation from another home.
        try {
          const previousHomeDir = params.previousMaterializedRoot
            ? await resolveConnectedServicePreviousStateRoot({
                previousRoot: resolveMaterializedGeminiHome(params.previousMaterializedRoot),
                managedRoots: [params.previousMaterializedRoot],
              })
            : null;
          const importSession = () => importGeminiChatSessionForResume({
            targetHomeDir: resolveMaterializedGeminiHome(finalRootDir),
            previousHomeDir,
            sourceEnv: params.processEnv ?? process.env,
            cwd: asNonEmptyString(params.sessionDirectory),
            vendorResumeId,
            candidatePersistedSessionFile: params.candidatePersistedSessionFile,
          });
          const result = await (params.writeArtifacts ? params.writeArtifacts(importSession) : importSession());
          if (!result.imported && result.reason && result.reason !== 'already_present') {
            diagnostics.push({
              code: 'gemini_chat_session_import_skipped',
              providerId: 'gemini',
              severity: 'warning',
              serviceId: 'gemini',
              reason: result.reason,
            });
          }
        } catch (error) {
          diagnostics.push({
            code: 'gemini_chat_session_import_failed',
            providerId: 'gemini',
            severity: 'warning',
            serviceId: 'gemini',
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      } : undefined,
    };
  };
}
