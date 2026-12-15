import { lstat } from 'node:fs/promises';

import {
  createExternalSessionFileObservation,
  createExternalSessionObservationKey,
} from '@happier-dev/plugin-sdk/sessions/external';
import type {
  AgentExternalSessionObservationContribution,
  AgentExternalSessionsResolvedIdentity,
} from '@happier-dev/plugin-sdk/sessions/external';

import { validateOhMyPiExternalSessionSource } from './source.js';

const RESOURCE_KEY_PREFIX = 'ohmypi-file-resource-v1:';
const LINK_KEY_PREFIX = 'ohmypi-file-link-v1:';

export type OhMyPiObservationFileState = Readonly<{
  dev: number | bigint;
  ino: number | bigint;
  birthtimeMs: number;
  mtimeMs: number;
}>;

type OhMyPiObservationLinkedFile = Readonly<{
  agentDir: string;
  sessionFilePath: string;
  remoteSessionId: string;
}>;

async function readObservationFileState(filePath: string): Promise<OhMyPiObservationFileState> {
  const metadata = await lstat(filePath);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error('Oh My Pi observation source is not a regular session file');
  }
  return metadata;
}

function readNonemptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readLinkedFile(
  identity: AgentExternalSessionsResolvedIdentity,
  env: NodeJS.ProcessEnv,
): OhMyPiObservationLinkedFile {
  if (identity.source.kind !== 'ohMyPiAgentDir') {
    throw new Error('provider/source mismatch');
  }
  const validation = validateOhMyPiExternalSessionSource({
    source: {
      kind: 'ohMyPiAgentDir',
      ...(readNonemptyString(identity.source.agentDir)
        ? { agentDir: readNonemptyString(identity.source.agentDir)! }
        : {}),
    },
    env,
  });
  if (!validation.ok || validation.source.kind !== 'ohMyPiAgentDir') {
    throw new Error(validation.ok ? 'provider/source mismatch' : validation.error);
  }
  // The resolved session file travels only on the source: a top-level
  // `sessionFilePath` on link data would be rejected by host owner metadata.
  const sourcePath = readNonemptyString(identity.source.sessionFilePath);
  if (!sourcePath) {
    throw new Error('Oh My Pi observation requires one resolved sessionFilePath');
  }
  const remoteSessionId = readNonemptyString(identity.remoteSessionId);
  if (!remoteSessionId) {
    throw new Error('Oh My Pi observation requires a native session id');
  }
  const agentDir = readNonemptyString(validation.source.agentDir);
  if (!agentDir) {
    throw new Error('Oh My Pi observation requires a canonical agent root');
  }
  return {
    agentDir,
    sessionFilePath: sourcePath,
    remoteSessionId,
  };
}

export function createOhMyPiExternalSessionObservationContribution(params: Readonly<{
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  readFileState?: (filePath: string) => Promise<OhMyPiObservationFileState>;
}> = {}): AgentExternalSessionObservationContribution {
  const env = params.env ?? process.env;
  const readState = params.readFileState ?? readObservationFileState;

  return createExternalSessionFileObservation({
    resolveIdentity: (identity) => readLinkedFile(identity, env),
    describeIdentity({ agentDir, sessionFilePath, remoteSessionId }) {
      return {
        resourceKey: createExternalSessionObservationKey(RESOURCE_KEY_PREFIX, JSON.stringify({ agentDir, sessionFilePath })),
        linkKey: createExternalSessionObservationKey(LINK_KEY_PREFIX, JSON.stringify({ agentDir, sessionFilePath, remoteSessionId })),
      };
    },
    inspectFile: async ({ sessionFilePath }) => ({
      ...await readState(sessionFilePath),
      watchFileChanges: { files: [sessionFilePath] },
    }),
    changeObservation: 'watch_file_changes',
    env,
    now: params.now,
  });
}

export const ohMyPiExternalSessionObservationContribution =
  createOhMyPiExternalSessionObservationContribution();
