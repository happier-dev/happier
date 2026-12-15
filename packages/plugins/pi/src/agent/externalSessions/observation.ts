import { lstat } from 'node:fs/promises';

import {
  createExternalSessionFileObservation,
  createExternalSessionObservationKey,
  type AgentExternalSessionObservationContribution,
} from '@happier-dev/plugin-sdk/sessions/external';
import type {
  AgentExternalSessionsResolvedIdentity,
} from '@happier-dev/plugin-sdk/sessions/external';
import {
  canonicalizePathSync } from '@happier-dev/plugin-sdk/fs';

import { readCanonicalPiAgentRuntimeDescriptorV1 } from '../../protocol/runtimeDescriptorV1.js';
import {
  isPiSessionFileInside,
  type PiExternalSessionFileState,
} from './files.js';
import { resolvePiExternalSessionSource } from './source.js';

const RESOURCE_KEY_PREFIX = 'pi-file-resource-v1:';
const LINK_KEY_PREFIX = 'pi-file-link-v1:';

type PiObservationLinkedFile = Readonly<{
  agentDir: string;
  sessionFile: string;
  remoteSessionId: string;
}>;

async function readObservationFileState(filePath: string): Promise<PiExternalSessionFileState> {
  const metadata = await lstat(filePath);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error('Pi observation source is not a regular session file');
  }
  return metadata;
}

function readNonemptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readLinkedFile(
  identity: AgentExternalSessionsResolvedIdentity,
  env: NodeJS.ProcessEnv,
): PiObservationLinkedFile {
  const resolvedSource = resolvePiExternalSessionSource({ source: identity.source, env });
  if (!resolvedSource) throw new Error('agent/source mismatch');

  const sourceFile = readNonemptyString(identity.source.sessionFile);
  // The resolved link data carries the session file inside the runtime descriptor;
  // a top-level `sessionFile` there would be rejected by host owner metadata.
  const linkFile = readCanonicalPiAgentRuntimeDescriptorV1(
    identity.linkData.runtimeDescriptorV1,
  )?.sessionFile ?? null;
  if (!sourceFile || !linkFile) {
    throw new Error('Pi observation requires one resolved session file');
  }
  const canonicalSourceFile = canonicalizePathSync(sourceFile);
  const canonicalLinkFile = canonicalizePathSync(linkFile);
  if (
    canonicalSourceFile !== canonicalLinkFile
    || !isPiSessionFileInside(resolvedSource.sessionsRoot, canonicalSourceFile)
  ) {
    throw new Error('Pi observation session file does not match the resolved source');
  }

  const remoteSessionId = readNonemptyString(identity.remoteSessionId);
  if (!remoteSessionId) {
    throw new Error('Pi observation requires a native session id');
  }
  return {
    agentDir: resolvedSource.agentDir,
    sessionFile: canonicalSourceFile,
    remoteSessionId,
  };
}

export function createPiExternalSessionObservationContribution(params: Readonly<{
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  readFileState?: (filePath: string) => Promise<PiExternalSessionFileState>;
}> = {}): AgentExternalSessionObservationContribution {
  const env = params.env ?? process.env;
  const readState = params.readFileState ?? readObservationFileState;

  return createExternalSessionFileObservation({
    resolveIdentity: (identity) => readLinkedFile(identity, env),
    describeIdentity({ agentDir, sessionFile, remoteSessionId }) {
      return {
        resourceKey: createExternalSessionObservationKey(RESOURCE_KEY_PREFIX, JSON.stringify({ agentDir, sessionFile })),
        linkKey: createExternalSessionObservationKey(LINK_KEY_PREFIX, JSON.stringify({ agentDir, sessionFile, remoteSessionId })),
      };
    },
    inspectFile: async ({ sessionFile }) => ({
      ...await readState(sessionFile),
      watchFileChanges: { files: [sessionFile] },
    }),
    changeObservation: 'watch_file_changes',
    env,
    now: params.now,
  });
}

export const piExternalSessionObservationContribution =
  createPiExternalSessionObservationContribution();
