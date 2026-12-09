import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

import type {
    RepositoryCheckpointCapturePhase,
    RepositoryCheckpointRef,
    RepositoryCheckpointRefs,
} from './types';

const CHECKPOINT_REF_ROOT = 'refs/happier/checkpoints';
const INVALID_GIT_REF_SUFFIX_CHARS = /[\u0000-\u0020\u007f~^:?*[\\]/;
const SUPPORTED_CHECKPOINT_CAPTURE_PHASES = new Set<RepositoryCheckpointCapturePhase>([
    'message-start',
    'turn-start',
    'turn-final',
]);

function assertNonEmpty(value: string, label: string): void {
    if (value.trim().length === 0) {
        throw new Error(`${label} must not be empty`);
    }
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

function isSafeCheckpointId(value: string): boolean {
    if (
        value.trim().length === 0
        || value.startsWith('/')
        || value.endsWith('/')
        || value.includes('//')
        || value === '@'
        || value.includes('..')
        || value.includes('@{')
        || INVALID_GIT_REF_SUFFIX_CHARS.test(value)
    ) {
        return false;
    }
    for (const segment of value.split('/')) {
        if (
            segment === '.'
            || segment === '..'
            || segment.startsWith('.')
            || segment.endsWith('.')
            || segment.endsWith('.lock')
        ) {
            return false;
        }
    }
    return true;
}

function assertSupportedCheckpointPhase(value: string): asserts value is RepositoryCheckpointCapturePhase {
    if (!SUPPORTED_CHECKPOINT_CAPTURE_PHASES.has(value as RepositoryCheckpointCapturePhase)) {
        throw new Error('checkpoint phase is not supported');
    }
}

function buildCheckpointRefSuffix(phase: RepositoryCheckpointCapturePhase, checkpointId: string): string {
    assertNonEmpty(checkpointId, 'checkpointId');
    if (isSafeCheckpointId(checkpointId)) {
        return `${phase}/${checkpointId}`;
    }
    // A separate root cannot collide with any supported phase/id ref.
    // UTF-16 preserves the opaque JavaScript identity without replacement.
    return `encoded/${phase}/${Buffer.from(checkpointId, 'utf16le').toString('base64url')}`;
}

export function encodeRepositoryCheckpointScope(scopeId: string): string {
    assertNonEmpty(scopeId, 'scopeId');
    const encoded = Buffer.from(scopeId, 'utf8').toString('base64url');
    // Loose Git refs and retained evidence use this ASCII name as a filesystem
    // component (255 bytes). Preserve existing valid names; a dot keeps the
    // bounded namespace disjoint from legacy base64url scope names.
    return encoded.length <= 255 ? encoded : `sha256.${createHash('sha256').update(scopeId, 'utf8').digest('hex')}`;
}

export function buildRepositoryCheckpointScopePrefix(scopeId: string): string {
    return `${CHECKPOINT_REF_ROOT}/${encodeRepositoryCheckpointScope(scopeId)}/`;
}

function buildRepositoryCheckpointRefWithEncodedScope(input: {
    scopeId: string;
    encodedScope: string;
    phase: RepositoryCheckpointCapturePhase;
    checkpointId: string;
}): RepositoryCheckpointRef {
    assertSupportedCheckpointPhase(input.phase);
    const suffix = buildCheckpointRefSuffix(input.phase, input.checkpointId);
    return {
        scopeId: input.scopeId,
        encodedScope: input.encodedScope,
        phase: input.phase,
        checkpointId: input.checkpointId,
        ref: `${CHECKPOINT_REF_ROOT}/${input.encodedScope}/${suffix}`,
    };
}

export function buildRepositoryCheckpointRef(input: {
    scopeId: string;
    phase: RepositoryCheckpointCapturePhase;
    checkpointId: string;
}): RepositoryCheckpointRef {
    const encodedScope = encodeRepositoryCheckpointScope(input.scopeId);
    return buildRepositoryCheckpointRefWithEncodedScope({ ...input, encodedScope });
}

export function buildRepositoryCheckpointRefs(input: {
    scopeId: string;
    messageId?: string;
    turnId?: string;
}): RepositoryCheckpointRefs {
    const encodedScope = encodeRepositoryCheckpointScope(input.scopeId);
    return {
        scopeId: input.scopeId,
        encodedScope,
        messageStart: input.messageId
            ? buildRepositoryCheckpointRefWithEncodedScope({
                scopeId: input.scopeId,
                encodedScope,
                phase: 'message-start',
                checkpointId: input.messageId,
            })
            : undefined,
        turnStart: input.turnId
            ? buildRepositoryCheckpointRefWithEncodedScope({
                scopeId: input.scopeId,
                encodedScope,
                phase: 'turn-start',
                checkpointId: input.turnId,
            })
            : undefined,
        turnFinal: input.turnId
            ? buildRepositoryCheckpointRefWithEncodedScope({
                scopeId: input.scopeId,
                encodedScope,
                phase: 'turn-final',
                checkpointId: input.turnId,
            })
            : undefined,
    };
}

export type RepositoryCheckpointScopeMatcher = Readonly<{
    encodedScope: string;
    parseRef: (ref: string) => Pick<RepositoryCheckpointRef, 'encodedScope' | 'phase' | 'checkpointId' | 'ref' | 'scopeId'> | null;
    isRollbackBackupRef: (ref: string) => boolean;
}>;

/** Precomputes the scope prefix once for batch ref classification (e.g., cleanup pruning). */
export function createRepositoryCheckpointScopeMatcher(scopeId: string): RepositoryCheckpointScopeMatcher {
    const encodedScope = encodeRepositoryCheckpointScope(scopeId);
    const scopePrefix = `${CHECKPOINT_REF_ROOT}/${encodedScope}/`;
    const rollbackPrefix = `${scopePrefix}rollback-backup/`;
    return {
        encodedScope,
        parseRef(ref: string) {
            if (!ref.startsWith(scopePrefix)) return null;

            const suffix = ref.slice(scopePrefix.length);
            const encoded = suffix.startsWith('encoded/');
            const rest = encoded ? suffix.slice('encoded/'.length) : suffix;
            const slashIndex = rest.indexOf('/');
            if (slashIndex <= 0) return null;

            const phase = rest.slice(0, slashIndex);
            if (!SUPPORTED_CHECKPOINT_CAPTURE_PHASES.has(phase as RepositoryCheckpointCapturePhase)) {
                return null;
            }
            const typedPhase = phase as RepositoryCheckpointCapturePhase;

            const idSuffix = rest.slice(slashIndex + 1);
            let checkpointId = idSuffix;
            if (encoded) {
                if (!BASE64URL_RE.test(idSuffix)) return null;
                const bytes = Buffer.from(idSuffix, 'base64url');
                if (bytes.length % 2 !== 0 || bytes.toString('base64url') !== idSuffix) return null;
                checkpointId = bytes.toString('utf16le');
                if (checkpointId.trim().length === 0) return null;
                if (buildCheckpointRefSuffix(typedPhase, checkpointId) !== suffix) return null;
            } else if (!isSafeCheckpointId(checkpointId)) {
                return null;
            }

            return {
                scopeId,
                encodedScope,
                phase: typedPhase,
                checkpointId,
                ref,
            };
        },
        isRollbackBackupRef(ref: string): boolean {
            if (!ref.startsWith(rollbackPrefix)) return false;
            return isSafeCheckpointId(ref.slice(rollbackPrefix.length));
        },
    };
}

export function parseRepositoryCheckpointRef(input: {
    scopeId: string;
    ref: string;
}): Pick<RepositoryCheckpointRef, 'encodedScope' | 'phase' | 'checkpointId' | 'ref' | 'scopeId'> | null {
    return createRepositoryCheckpointScopeMatcher(input.scopeId).parseRef(input.ref);
}

/**
 * Tests whether a ref is a CHKPT-4 rollback-backup ref under the requested scope.
 * Rollback-backup refs intentionally use a separate phase outside the
 * capture-phase whitelist (`message-start`/`turn-start`/`turn-final`), so they
 * must be recognised separately for namespace-contained cleanup.
 */
export function isRepositoryCheckpointRollbackBackupRef(input: {
    scopeId: string;
    ref: string;
}): boolean {
    return createRepositoryCheckpointScopeMatcher(input.scopeId).isRollbackBackupRef(input.ref);
}
