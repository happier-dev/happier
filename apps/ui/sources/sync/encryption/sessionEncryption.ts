import {
    createSessionToolOutputBindingV1,
    readSessionToolOutputBindingV1,
    SessionToolOutputBodyV1Schema,
    type SessionToolOutputBodyV1,
} from '@happier-dev/protocol/sessions/messages/sessionToolOutputBindingV1';
import type { MessageReactionV1, ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import type { SessionMessagePageRowV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { readStoredSessionMessageDeliveryResolutionV1, SessionMessageAcceptedDeliveryFactsV1StoredSchema } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import { deriveSessionMutationEqualityTagV1, SESSION_DISCUSSION_MUTATION_EQUALITY_HKDF_LABEL_V1, SESSION_INPUT_EQUALITY_HKDF_LABEL_V1 } from '@happier-dev/protocol/sessions/mutations/sessionMutationEqualityV1';
import { projectSessionMetadataForWire } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import { encodeBase64 } from '@/encryption/base64';
import type { RawRecord } from "@happier-dev/session-core/raw";

import { DecryptedMessage } from '../domains/state/storageTypes';
import { Metadata, MetadataSchema, AgentState, AgentStateSchema } from '@happier-dev/session-core/state';
import type { OwnSessionKeyRefresh } from './encryption';
import { AccountEncryptionMaterialUnavailableError } from './accountEncryptionMaterialUnavailable';
import { EncryptionCache } from './encryptionCache';
import { Decryptor, Encryptor, SecretBoxEncryption, type DecryptOptions } from './encryptor';
import { runWithInFlightDedupe } from '../runtime/orchestration/runWithInFlightDedupe';
import { syncPerformanceTelemetry } from '../runtime/syncPerformanceTelemetry';
import { decryptBase64Payloads } from './decryptBase64Payloads';
import { openReactionWithContentContext, sealReactionWithContentContext } from './messageReactionContent';

type EncryptedApiMessage = SessionMessagePageRowV1 & { content: { t: 'encrypted'; c: string } };

export type SessionToolOutputOpenResult =
    | Readonly<{ status: 'available'; body: SessionToolOutputBodyV1 }>
    | Readonly<{ status: 'expired'; days: number }>
    | Readonly<{ status: 'inline' | 'unavailable' | 'corrupt' }>;


export type OnOpenedToolOutput = (row: SessionMessagePageRowV1, shell: unknown, output: SessionToolOutputOpenResult) => void;

function readEncryptedToolOutputBinding(
    sessionId: string, message: SessionMessagePageRowV1, shell: unknown,
): SessionToolOutputOpenResult | Readonly<{ status: 'bound'; ciphertext: string }> {
    const availability = message.toolOutputAvailability;
    const binding = readSessionToolOutputBindingV1(shell);
    const part = message.toolOutputPart;
    if (availability?.status === 'expired') {
        return binding.status === 'bound' && part === undefined ? availability : { status: 'corrupt' };
    }
    if (!availability && binding.status === 'absent' && part === undefined) return { status: 'inline' };
    if (availability?.status !== 'available' || binding.status !== 'bound' ||
        part?.t !== 'encrypted' || !message.localId ||
        createSessionToolOutputBindingV1(sessionId, message.localId, part).digest !== binding.binding.digest) {
        return { status: 'corrupt' };
    }
    return { status: 'bound', ciphertext: part.c };
}

function readToolOutputBody(value: unknown): SessionToolOutputOpenResult {
    const body = SessionToolOutputBodyV1Schema.safeParse(value);
    return body.success ? { status: 'available', body: body.data } : { status: 'corrupt' };
}

export type AgentStateOpenResult =
    | Readonly<{ status: 'available'; value: AgentState | null }>
    | Readonly<{ status: 'unavailable' }>;

function isEncryptedApiMessage(message: SessionMessagePageRowV1): message is EncryptedApiMessage {
    const content: any = (message as any)?.content;
    return Boolean(content && content.t === 'encrypted' && typeof content.c === 'string');
}

function computeCiphertextFingerprint(ciphertextB64: string): string {
    const value = String(ciphertextB64 ?? '');
    const len = value.length;
    const start = value.slice(0, 24);
    const end = value.slice(Math.max(0, len - 24));
    return `${len}:${start}:${end}`;
}

export class SessionEncryption {
    private sessionId: string;
    private encryptor: Encryptor & Decryptor;
    private cache: EncryptionCache;
    private readonly metadataPayloadDecryptInFlight = new Map<string, Promise<{ payload: unknown; authenticationFailed: boolean }>>();
    private readonly agentStateDecryptInFlight = new Map<string, Promise<AgentStateOpenResult>>();
    private readonly snapshotStateDecryptInFlight = new Map<string, Promise<{ metadata: Metadata | null; agentState: AgentStateOpenResult; metadataAuthenticationFailed: boolean }>>();

    /**
     * The secret this Session's content is sealed with. It never leaves the
     * device and is used here only as HKDF input keying material, never as a
     * cipher key. A SessionEncryption opened without it (a public share view)
     * cannot assert Session-input equality and says so instead of degrading.
     */
    private readonly equalityKeyMaterial: Uint8Array | null;

    constructor(
        sessionId: string,
        encryptor: Encryptor & Decryptor,
        cache: EncryptionCache,
        equalityKeyMaterial: Uint8Array | null = null,
        private readonly isCurrent: () => boolean = () => true,
        readonly historicalReadOnly: boolean = false,
        private readonly readHistoricalSecretbox?: <T>(
            read: (key: Uint8Array, signal: AbortSignal) => Promise<T>,
        ) => Promise<T | null>,
        private readonly ownKeyRefresh?: OwnSessionKeyRefresh,
    ) {
        this.sessionId = sessionId;
        this.encryptor = encryptor;
        this.cache = cache;
        this.equalityKeyMaterial = equalityKeyMaterial;
    }

    /** The owner's own copy of this Session's key still opens only through recovery history. */
    get isOwnKeyRefreshOwed(): boolean {
        return this.ownKeyRefresh?.isOwed() ?? false;
    }

    /** Reseal the owner's own copy to their current recovery key; every write waits for the same refresh. */
    async refreshOwnKey(): Promise<boolean> {
        if (!this.isCurrent()) return false;
        return !this.ownKeyRefresh || await this.ownKeyRefresh.run();
    }

    sealMessageReaction(targetId: string, actorId: string, reaction: MessageReactionV1) {
        if (!this.isCurrent() || this.historicalReadOnly) return Promise.resolve(null);
        return sealReactionWithContentContext(
            { targetKind: 'session_message', targetId, actorId }, reaction,
            { mode: 'e2ee', encryption: this }, this.equalityKeyMaterial,
        );
    }

    async openMessageReaction(fact: ReactionFactV1): Promise<MessageReactionV1 | null> {
        if (!this.isCurrent() || fact.targetKind !== 'session_message') return null;
        if (this.readHistoricalSecretbox) {
            if (fact.encryptedPayload.t !== 'encrypted') return null;
            const opened = await this.readHistoricalSecretbox(async (key, signal) => ({ reaction: await openReactionWithContentContext(fact, {
                mode: 'e2ee',
                encryption: {
                    encryptRaw: data => this.encryptRaw(data),
                    decryptRaw: async encrypted => {
                        const [opened] = await decryptBase64Payloads(new SecretBoxEncryption(key), [encrypted], {
                            decryptName: 'sync.encryption.decryptRaw', decryptFields: { items: 1 },
                        }, { signal });
                        return opened ?? null;
                    },
                },
            }, key) }));
            if (!opened && this.isCurrent()) throw new AccountEncryptionMaterialUnavailableError('The historical Session key is unavailable');
            return opened?.reaction ?? null;
        }
        return openReactionWithContentContext(fact, { mode: 'e2ee', encryption: this }, this.equalityKeyMaterial);
    }

    /**
     * Server-opaque equality for one E2EE Session input, keyed by this Session's
     * own encryption material.
     *
     * A Session input is re-encrypted on every attempt, so its ciphertext cannot
     * identify "the same admitted payload" across a lost response. A tag can,
     * and the server only ever compares two client-asserted tags for equality --
     * it never computes one. Keying is therefore free at the server and load
     * bearing at the client: an unkeyed digest of the plaintext, carried beside
     * the ciphertext, would let the server confirm a guessed plaintext.
     *
     * The Session id is the HKDF salt so tags cannot be correlated across
     * Sessions.
     */
    deriveInputEqualityTagV1(canonicalIntent: string): string {
        return this.deriveMutationEqualityTagV1(SESSION_INPUT_EQUALITY_HKDF_LABEL_V1, canonicalIntent);
    }

    /**
     * Session discussion create/post equality, keyed out of the same Session
     * material under its own purpose label so a discussion tag can never be
     * replayed as a Session-input tag.
     */
    deriveDiscussionMutationEqualityTagV1(canonicalIntent: string): string {
        return this.deriveMutationEqualityTagV1(
            SESSION_DISCUSSION_MUTATION_EQUALITY_HKDF_LABEL_V1,
            canonicalIntent,
        );
    }

    private deriveMutationEqualityTagV1(
        purpose: typeof SESSION_INPUT_EQUALITY_HKDF_LABEL_V1 | typeof SESSION_DISCUSSION_MUTATION_EQUALITY_HKDF_LABEL_V1,
        canonicalIntent: string,
    ): string {
        const keyMaterial = this.equalityKeyMaterial;
        if (!keyMaterial || keyMaterial.length === 0) {
            throw new Error(`Session ${this.sessionId} has no input-equality key material`);
        }
        return deriveSessionMutationEqualityTagV1({
            keyMaterial,
            sessionId: this.sessionId,
            purpose,
            canonicalIntent,
        });
    }

    /**
     * Batch-first API for decrypting messages
     */
    async decryptMessages(
        messages: SessionMessagePageRowV1[], options: DecryptOptions = {}, onOpenedToolOutput?: OnOpenedToolOutput,
    ): Promise<(DecryptedMessage | null)[]> {
        if (!this.isCurrent()) return messages.map(() => null);

        const computeMessageCiphertextFingerprint = (ciphertextB64: string): string => {
            // Avoid storing full ciphertext in-memory; keep a cheap fingerprint so we can
            // detect streaming updates that reuse message ids.
            return `enc:${computeCiphertextFingerprint(ciphertextB64)}`;
        };

        const inspectMessageFingerprint = (message: EncryptedApiMessage): Readonly<{ fingerprint: string; acceptedCiphertext: string | null }> => {
            const messageRole = typeof message.messageRole === 'string' ? message.messageRole : 'null';
            const resolution = readStoredSessionMessageDeliveryResolutionV1(message.deliveryResolution);
            const acceptedCiphertext = resolution?.kind === 'provider_accepted' && resolution.content.t === 'encrypted'
                ? resolution.content.c : null;
            const deliveryFingerprint = acceptedCiphertext !== null
                ? computeMessageCiphertextFingerprint(acceptedCiphertext) : 'none';
            return {
                fingerprint: `${computeMessageCiphertextFingerprint(message.content.c)}:role:${messageRole}:delivery:${deliveryFingerprint}`,
                acceptedCiphertext,
            };
        };

        // Check cache for all messages first
        const results: (DecryptedMessage | null)[] = new Array(messages.length);
        const toDecrypt: { index: number; message: EncryptedApiMessage; fingerprint: string; acceptedCiphertext: string | null }[] = [];
        let cachedCount = 0;
        let plainCount = 0;
        let invalidCount = 0;

        const reportToolOutput = onOpenedToolOutput && ((message: EncryptedApiMessage, shell: unknown, body?: unknown) => {
            const binding = readEncryptedToolOutputBinding(this.sessionId, message, shell);
            if (binding.status !== 'inline') {
                onOpenedToolOutput(message, shell, binding.status === 'bound' ? readToolOutputBody(body) : binding);
            }
        });

        for (let i = 0; i < messages.length; i++) {
            const message = messages[i];
            if (!message) {
                results[i] = null;
                invalidCount++;
                continue;
            }

            // This owner is instantiated only for E2EE Sessions. Validate the
            // stored envelope before checking the cache or parsing any nested
            // payload so a well-formed plaintext record cannot be disclosed
            // under the wrong persisted Session mode.
            if (!isEncryptedApiMessage(message)) {
                invalidCount++;
                results[i] = {
                    id: message.id,
                    seq: message.seq,
                    localId: message.localId ?? null,
                    messageRole: message.messageRole ?? null,
                    content: null,
                    createdAt: message.createdAt,
                };
                continue;
            }

            // Check cache first
            const { fingerprint, acceptedCiphertext } = inspectMessageFingerprint(message);
            // Validate a supplied part against the exact shell, rather than its cache fingerprint.
            const hasPartToOpen = onOpenedToolOutput && message.toolOutputAvailability?.status === 'available'
                && message.toolOutputPart?.t === 'encrypted';
            const cached = hasPartToOpen ? undefined : this.cache.getCachedMessage(message.id, fingerprint, this.sessionId);
            if (cached) {
                // Encrypted messages that previously failed to decrypt (content: null) must be
                // re-tried, because the session key/encryptor may become available later.
                if (cached.content !== null) {
                    reportToolOutput?.(message, cached.content);
                    results[i] = cached;
                    cachedCount++;
                    continue;
                }
                toDecrypt.push({ index: i, message, fingerprint, acceptedCiphertext });
            } else {
                toDecrypt.push({ index: i, message, fingerprint, acceptedCiphertext });
            }
        }

        syncPerformanceTelemetry.count('sync.encryption.decryptMessages.scan', {
            messages: messages.length,
            toDecrypt: toDecrypt.length,
            cached: cachedCount,
            plain: plainCount,
            invalid: invalidCount,
        });

        // Batch decrypt uncached messages and their encrypted accepted-delivery facts in one batch wave
        if (toDecrypt.length > 0) {
            const bodyCount = toDecrypt.length;
            const acceptedIndices: number[] = [];
            const combinedPayloads: string[] = new Array(bodyCount);
            for (let i = 0; i < bodyCount; i += 1) {
                const entry = toDecrypt[i]!;
                combinedPayloads[i] = entry.message.content.c;
                if (entry.acceptedCiphertext !== null) {
                    acceptedIndices.push(i);
                }
            }
            for (let i = 0; i < acceptedIndices.length; i += 1) {
                combinedPayloads.push(toDecrypt[acceptedIndices[i]!]!.acceptedCiphertext!);
            }
            const outputPayloadIndices = onOpenedToolOutput ? new Map<number, number>() : undefined;
            if (outputPayloadIndices) {
                for (let i = 0; i < bodyCount; i++) {
                    const { message } = toDecrypt[i]!;
                    const part = message.toolOutputPart;
                    if (message.toolOutputAvailability?.status === 'available' && part?.t === 'encrypted') {
                        outputPayloadIndices.set(i, combinedPayloads.length);
                        combinedPayloads.push(part.c);
                    }
                }
            }
            const decrypted = await decryptBase64Payloads(
                this.encryptor,
                combinedPayloads,
                {
                    decryptName: 'sync.encryption.decryptMessages.batchDecrypt',
                    decryptFields: { messages: bodyCount },
                    decode: {
                        name: 'sync.encryption.decryptMessages.decodeCiphertext',
                        fields: { messages: bodyCount },
                    },
                },
                {
                    ...options,
                    onAuthenticationFailure: (index) => {
                        if (index < bodyCount) {
                            options.onAuthenticationFailure?.(toDecrypt[index]!.index);
                        }
                    },
                },
            );
            const acceptedDeliveryByIndex = acceptedIndices.length > 0
                ? new Map(acceptedIndices.map((index, position) => {
                    const parsed = SessionMessageAcceptedDeliveryFactsV1StoredSchema.safeParse(decrypted[bodyCount + position]);
                    return [index, parsed.success ? parsed.data : undefined] as const;
                }))
                : null;
            if (!this.isCurrent()) return messages.map(() => null);

            for (let i = 0; i < toDecrypt.length; i++) {
                const decryptedData = decrypted[i];
                const { message, index } = toDecrypt[i];

                if (decryptedData !== null && decryptedData !== undefined) {
                    const result: DecryptedMessage = {
                        id: message.id,
                        seq: message.seq,
                        localId: message.localId ?? null,
                        messageRole: message.messageRole ?? null,
                        content: decryptedData,
                        createdAt: message.createdAt,
                        ...(acceptedDeliveryByIndex?.get(i) ? { acceptedDelivery: acceptedDeliveryByIndex.get(i) } : {}),
                    };
                    if (reportToolOutput) {
                        const partIndex = outputPayloadIndices?.get(i);
                        reportToolOutput(message, decryptedData, partIndex === undefined ? undefined : decrypted[partIndex]);
                    }
                    // Failed protected detail is retryable even when the message itself opened.
                    if (toDecrypt[i]!.acceptedCiphertext === null || result.acceptedDelivery !== undefined) {
                        const estimatedBytes = Math.max(
                            64,
                            Math.ceil((message.content.c.length * 3) / 4)
                                + (toDecrypt[i]!.acceptedCiphertext ? Math.ceil((toDecrypt[i]!.acceptedCiphertext!.length * 3) / 4) : 0),
                        );
                        this.cache.setCachedMessage(message.id, result, toDecrypt[i].fingerprint, this.sessionId, estimatedBytes);
                    }
                    results[index] = result;
                } else {
                    const result: DecryptedMessage = {
                        id: message.id,
                        seq: message.seq,
                        localId: message.localId ?? null,
                        messageRole: message.messageRole ?? null,
                        content: null,
                        createdAt: message.createdAt,
                    };
                    // Do not cache failed decrypts for encrypted messages.
                    // Otherwise a transient failure (wrong key, delayed key init, etc) can
                    // permanently poison the message cache and make sessions look empty.
                    results[index] = result;
                }
            }
        }

        return results;
    }

    /**
     * Single message convenience method
     */
    decryptMessage(message: SessionMessagePageRowV1 | null | undefined): Promise<DecryptedMessage | null>;
    decryptMessage(
        message: SessionMessagePageRowV1 | null | undefined,
        options: Readonly<{ toolOutput: true; signal?: AbortSignal }>,
    ): Promise<(DecryptedMessage & { toolOutput: SessionToolOutputOpenResult }) | null>;
    async decryptMessage(
        message: SessionMessagePageRowV1 | null | undefined,
        options?: Readonly<{ toolOutput: true; signal?: AbortSignal }>,
    ): Promise<(DecryptedMessage & { toolOutput?: SessionToolOutputOpenResult }) | null> {
        if (!message) return null;
        if (!options) {
            const results = await this.decryptMessages([message]);
            return results[0];
        }

        const result: DecryptedMessage = {
            id: message.id,
            seq: message.seq,
            localId: message.localId ?? null,
            messageRole: message.messageRole ?? null,
            content: null,
            createdAt: message.createdAt,
        };
        if (!this.isCurrent() || options.signal?.aborted) {
            return { ...result, toolOutput: { status: 'unavailable' } };
        }
        if (!isEncryptedApiMessage(message)) return { ...result, toolOutput: { status: 'corrupt' } };

        // The ordinary shell cache uses a short fingerprint. An exact part
        // open must authenticate the exact shell received in this read.
        const open = async (ciphertext: string): Promise<unknown> => {
            const [value] = await decryptBase64Payloads(this.encryptor, [ciphertext], {
                decryptName: 'sync.encryption.decryptMessage.toolOutput',
                decryptFields: { items: 1 },
            }, { historicalSessionDemand: true, signal: options.signal });
            return value;
        };
        try {
            const shell = await open(message.content.c);
            if (!this.isCurrent() || options.signal?.aborted) return { ...result, toolOutput: { status: 'unavailable' } };
            if (shell == null) return { ...result, toolOutput: { status: 'corrupt' } };
            const binding = readEncryptedToolOutputBinding(this.sessionId, message, shell);
            if (binding.status !== 'bound') return { ...result, content: shell, toolOutput: binding };
            const body = await open(binding.ciphertext);
            if (!this.isCurrent() || options.signal?.aborted) return { ...result, toolOutput: { status: 'unavailable' } };
            return { ...result, content: shell, toolOutput: readToolOutputBody(body) };
        } catch {
            return { ...result, toolOutput: { status: !this.isCurrent() || options.signal?.aborted ? 'unavailable' : 'corrupt' } };
        }
    }

    /**
     * Encrypt a raw record
     */
    async encryptRawRecord(record: RawRecord): Promise<string> {
        return syncPerformanceTelemetry.measureAsync(
            'sync.encryption.session.encryptRawRecord',
            { items: 1 },
            async () => {
                const encrypted = await this.encryptor.encrypt([record], { contentCodec: 'session-message' });
                return encodeBase64(encrypted[0], 'base64');
            },
        );
    }

    /**
     * Encrypt raw data using session-specific encryption
     */
    async encryptRaw(data: unknown, contentVersion?: 1): Promise<string> {
        return syncPerformanceTelemetry.measureAsync(
            'sync.encryption.session.encryptRaw',
            { items: 1 },
            async () => {
                const encrypted = await this.encryptor.encrypt([data], contentVersion === 1 ? { contentCodec: 'session-message' } : undefined);
                return encodeBase64(encrypted[0], 'base64');
            },
        );
    }

    /**
     * Decrypt raw data using session-specific encryption
     */
    async decryptRaw(encrypted: string): Promise<any | null> {
        try {
            const decrypted = await decryptBase64Payloads(this.encryptor, [encrypted], {
                decryptName: 'sync.encryption.decryptRaw',
                decryptFields: { items: 1 },
            });
            return decrypted[0] || null;
        } catch (error) {
            return null;
        }
    }

    /**
     * Encrypt metadata using session-specific encryption
     */
    async encryptMetadata(metadata: Metadata): Promise<string> {
        return syncPerformanceTelemetry.measureAsync(
            'sync.encryption.session.encryptMetadata',
            { items: 1 },
            async () => {
                const encrypted = await this.encryptor.encrypt([projectSessionMetadataForWire(metadata)]);
                return encodeBase64(encrypted[0], 'base64');
            },
        );
    }

    /**
     * Decrypt a metadata envelope without applying the legacy Metadata schema.
     *
     * Layout-aware readers must admit this raw value through their canonical
     * layout parser. In particular, layout v1 must not pass through
     * MetadataSchema because its legacy defaults make a strict shared envelope
     * invalid and can resurrect owner-only legacy fields.
     */
    async decryptMetadataPayload(version: number, encrypted: string, options: DecryptOptions = {}): Promise<unknown | null> {
        if (!this.isCurrent()) return null;
        // The shared cache owner answers only for this exact version and ciphertext (Lane 12 F25).
        const cached = this.cache.getCachedMetadataPayload(this.sessionId, version, encrypted);
        if (cached) return cached.payload;
        const key = this.buildDedupeKey('metadata-payload', version, encrypted);
        const result = await runWithInFlightDedupe(
            {
                get: () => this.metadataPayloadDecryptInFlight.get(key) ?? null,
                set: (value) => {
                    if (value) {
                        this.metadataPayloadDecryptInFlight.set(key, value);
                    } else {
                        this.metadataPayloadDecryptInFlight.delete(key);
                    }
                },
            },
            async () => {
                let authenticationFailed = false;
                const decrypted = await decryptBase64Payloads(this.encryptor, [encrypted], {
                    decryptName: 'sync.encryption.decryptMetadata',
                    decryptFields: { items: 1 },
                }, { onAuthenticationFailure: () => { authenticationFailed = true; } });
                return { payload: decrypted[0] ?? null, authenticationFailed };
            },
        );
        if (!this.isCurrent()) return null;
        if (result.authenticationFailed) options.onAuthenticationFailure?.(0);
        // A failed open is retried later (the key may arrive), so only an opened payload is kept.
        else if (result.payload !== null && result.payload !== undefined) {
            this.cache.setCachedMetadataPayload(this.sessionId, version, encrypted, result.payload);
        }
        return result.payload;
    }

    /**
     * Decrypt metadata using session-specific encryption
     */
    async decryptMetadata(version: number, encrypted: string, options: DecryptOptions = {}): Promise<Metadata | null> {
        if (!this.isCurrent()) return null;
        // Check cache first
        const cached = this.cache.getCachedMetadata(this.sessionId, version);
        if (cached) {
            return cached;
        }

        return this.decryptMetadataUncached(version, encrypted, options);
    }

    private async decryptMetadataUncached(version: number, encrypted: string, options: DecryptOptions): Promise<Metadata | null> {
        const decrypted = await this.decryptMetadataPayload(version, encrypted, options);
        if (!this.isCurrent() || !decrypted) {
            return null;
        }
        const parsed = MetadataSchema.safeParse(decrypted);
        if (!parsed.success) {
            return null;
        }

        // Cache the result
        this.cache.setCachedMetadata(this.sessionId, version, parsed.data);
        return parsed.data;
    }

    /**
     * Encrypt agent state using session-specific encryption
     */
    async encryptAgentState(state: AgentState): Promise<string> {
        return syncPerformanceTelemetry.measureAsync(
            'sync.encryption.session.encryptAgentState',
            { items: 1 },
            async () => {
                const encrypted = await this.encryptor.encrypt([state]);
                return encodeBase64(encrypted[0], 'base64');
            },
        );
    }

    /**
     * Decrypt agent state using session-specific encryption
     */
    async decryptAgentState(version: number, encrypted: string | null | undefined): Promise<AgentState> {
        const result = await this.decryptAgentStateResult(version, encrypted);
        return result.status === 'available' ? result.value ?? {} : {};
    }

    /** A missing document or failed open is distinct from an authoritative empty state. */
    async decryptAgentStateResult(version: number, encrypted: string | null | undefined): Promise<AgentStateOpenResult> {
        if (!this.isCurrent() || encrypted === undefined) return { status: 'unavailable' };
        if (encrypted === null) return { status: 'available', value: null };

        // Check cache first
        const cached = this.cache.getCachedAgentState(this.sessionId, version);
        if (cached) {
            return { status: 'available', value: cached };
        }

        const key = this.buildDedupeKey('agentState', version, encrypted);
        return runWithInFlightDedupe(
            {
                get: () => this.agentStateDecryptInFlight.get(key) ?? null,
                set: (value) => {
                    if (value) {
                        this.agentStateDecryptInFlight.set(key, value);
                    } else {
                        this.agentStateDecryptInFlight.delete(key);
                    }
                },
            },
            () => this.decryptAgentStateUncached(version, encrypted),
        );
    }

    private async decryptAgentStateUncached(version: number, encrypted: string): Promise<AgentStateOpenResult> {
        // Decrypt if not cached
        const decrypted = await decryptBase64Payloads(this.encryptor, [encrypted], {
            decryptName: 'sync.encryption.decryptAgentState',
            decryptFields: { items: 1 },
        });
        if (!this.isCurrent()) return { status: 'unavailable' };
        return this.readAgentStatePayload(version, decrypted[0]);
    }

    private readAgentStatePayload(version: number, payload: unknown): AgentStateOpenResult {
        if (payload === null || payload === undefined) return { status: 'unavailable' };
        const parsed = AgentStateSchema.safeParse(payload);
        if (!parsed.success) return { status: 'unavailable' };
        this.cache.setCachedAgentState(this.sessionId, version, parsed.data);
        return { status: 'available', value: parsed.data };
    }

    private buildDedupeKey(
        kind: 'metadata-payload' | 'metadata' | 'agentState',
        version: number,
        encrypted: string,
    ): string {
        return `${kind}:${this.sessionId}:${version}:${computeCiphertextFingerprint(encrypted)}`;
    }

    async decryptSessionSnapshotState(
        metadataVersion: number,
        encryptedMetadata: string,
        agentStateVersion: number,
        encryptedAgentState: string | null | undefined,
        options: DecryptOptions = {},
    ): Promise<{ metadata: Metadata | null; agentState: AgentState }> {
        const result = await this.decryptSessionSnapshotStateResult(
            metadataVersion, encryptedMetadata, agentStateVersion, encryptedAgentState, options,
        );
        return {
            metadata: result.metadata,
            agentState: result.agentState.status === 'available' ? result.agentState.value ?? {} : {},
        };
    }

    async decryptSessionSnapshotStateResult(
        metadataVersion: number,
        encryptedMetadata: string,
        agentStateVersion: number,
        encryptedAgentState: string | null | undefined,
        options: DecryptOptions = {},
    ): Promise<{ metadata: Metadata | null; agentState: AgentStateOpenResult }> {
        if (!this.isCurrent()) return { metadata: null, agentState: { status: 'unavailable' } };
        const key = this.buildSnapshotStateDedupeKey(
            metadataVersion,
            encryptedMetadata,
            agentStateVersion,
            encryptedAgentState,
        ) + (options.historicalSessionDemand ? ':history' : '');
        const result = await runWithInFlightDedupe(
            {
                get: () => options.signal ? null : this.snapshotStateDecryptInFlight.get(key) ?? null,
                set: (value) => {
                    if (options.signal) return;
                    if (value) {
                        this.snapshotStateDecryptInFlight.set(key, value);
                    } else {
                        this.snapshotStateDecryptInFlight.delete(key);
                    }
                },
            },
            () => this.decryptSessionSnapshotStateUncached(
                metadataVersion,
                encryptedMetadata,
                agentStateVersion,
                encryptedAgentState,
                options,
            ),
        );
        if (!this.isCurrent() || options.signal?.aborted) return { metadata: null, agentState: { status: 'unavailable' } };
        if (result.metadataAuthenticationFailed) options.onAuthenticationFailure?.(0);
        return { metadata: result.metadata, agentState: result.agentState };
    }

    private async decryptSessionSnapshotStateUncached(
        metadataVersion: number,
        encryptedMetadata: string,
        agentStateVersion: number,
        encryptedAgentState: string | null | undefined,
        options: DecryptOptions,
    ): Promise<{ metadata: Metadata | null; agentState: AgentStateOpenResult; metadataAuthenticationFailed: boolean }> {
        const cachedMetadata = this.cache.getCachedMetadata(this.sessionId, metadataVersion);
        const cachedAgentState = typeof encryptedAgentState === 'string'
            ? this.cache.getCachedAgentState(this.sessionId, agentStateVersion)
            : null;
        const metadataNeedsDecrypt = !cachedMetadata;
        const agentStateNeedsDecrypt = !cachedAgentState && typeof encryptedAgentState === 'string';
        const decodeTaskCount = (metadataNeedsDecrypt ? 1 : 0) + (agentStateNeedsDecrypt ? 1 : 0);

        const tasks: Array<{ kind: 'metadata' | 'agentState'; encrypted: string }> = [];
        if (metadataNeedsDecrypt) {
            tasks.push({ kind: 'metadata', encrypted: encryptedMetadata });
        }
        if (agentStateNeedsDecrypt && typeof encryptedAgentState === 'string') {
            tasks.push({ kind: 'agentState', encrypted: encryptedAgentState });
        }

        let metadata: Metadata | null = cachedMetadata;
        let agentState: AgentStateOpenResult = cachedAgentState
            ? { status: 'available', value: cachedAgentState }
            : encryptedAgentState === null ? { status: 'available', value: null } : { status: 'unavailable' };
        let metadataAuthenticationFailed = false;

        if (tasks.length > 0) {
            const decrypted = await decryptBase64Payloads(
                this.encryptor,
                tasks.map((task) => task.encrypted),
                {
                    decryptName: 'sync.encryption.decryptSessionSnapshotState',
                    decryptFields: {
                        items: tasks.length,
                        cached: (cachedMetadata ? 1 : 0) + (cachedAgentState ? 1 : 0),
                        metadata: metadataNeedsDecrypt ? 1 : 0,
                        agentState: agentStateNeedsDecrypt ? 1 : 0,
                    },
                    decode: {
                        name: 'sync.encryption.decryptSessionSnapshotState.decodeCiphertext',
                        fields: {
                            items: decodeTaskCount,
                            metadata: metadataNeedsDecrypt ? 1 : 0,
                            agentState: agentStateNeedsDecrypt ? 1 : 0,
                        },
                    },
                },
                { ...options, onAuthenticationFailure: (index) => {
                    if (tasks[index].kind === 'metadata') metadataAuthenticationFailed = true;
                } },
            );
            if (!this.isCurrent() || options.signal?.aborted) {
                return { metadata: null, agentState: { status: 'unavailable' }, metadataAuthenticationFailed: false };
            }

            tasks.forEach((task, index) => {
                const value = decrypted[index];
                if (task.kind === 'metadata') {
                    const parsed = MetadataSchema.safeParse(value);
                    metadata = parsed.success ? parsed.data : null;
                    if (parsed.success) {
                        this.cache.setCachedMetadata(this.sessionId, metadataVersion, parsed.data);
                    }
                    return;
                }

                agentState = this.readAgentStatePayload(agentStateVersion, value);
            });
        }

        return {
            metadata,
            agentState,
            metadataAuthenticationFailed,
        };
    }

    private buildSnapshotStateDedupeKey(
        metadataVersion: number,
        encryptedMetadata: string,
        agentStateVersion: number,
        encryptedAgentState: string | null | undefined,
    ): string {
        const agentStateFingerprint = typeof encryptedAgentState === 'string'
            ? computeCiphertextFingerprint(encryptedAgentState)
            : encryptedAgentState === null ? 'null' : 'omitted';
        return [
            'snapshotState',
            this.sessionId,
            metadataVersion,
            computeCiphertextFingerprint(encryptedMetadata),
            agentStateVersion,
            agentStateFingerprint,
        ].join(':');
    }
}
