import { once } from 'node:events';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import imapkit, { type IMAPServer } from 'imapkit';
import { ImapFlow } from 'imapflow';
import * as mailparserActual from 'mailparser';
import type { SimpleParserOptions } from 'mailparser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { definePlugin, type JsonValue, type PluginInvocationContext, type PluginServices } from '@happier-dev/plugin-sdk';
import type { ActionHandler } from '@happier-dev/plugin-sdk/actions';
import { createPluginTestkit, type PluginTestkit } from '@happier-dev/plugin-sdk/testing';
import {
  CONVERSATION_CORE_PLUGIN_ID_V1,
  ConversationPollInputV1Schema,
  ConversationPollResultV1Schema,
  type ConversationPollResultV1,
} from '@happier-dev/channels-protocol/v1';

import type { ImapSmtpAccount } from './client';
import { IMAP_SMTP_CONNECTED_ACCOUNT_ID } from './connectedAccount';
import { emailPlugin } from '../../plugin';
import { EMAIL_CHANNEL_ACTION_IDS } from '../../constants';
import { EMAIL_CONFIG_SCHEMA } from '../../config';
import { channelsOperationOnlyTargetedContributionsFixture } from '../../../../channels/src/testkit/operationOnlyTargetedContributionsFixture';

const mailbox = 'wilson@test.local';
const trustedAuth = 'Authentication-Results: mx.example.com; dmarc=pass header.from=example.com';

function validMail(id: string, body = `Body for ${id}`): Buffer {
  return Buffer.from([
    'From: sales@example.com',
    `To: ${mailbox}`,
    `Message-ID: <${id}@example.com>`,
    'References: <root@example.com>',
    `Subject: Lead ${id}`,
    trustedAuth,
    'Content-Type: text/plain; charset=utf-8',
    '',
    body,
  ].join('\r\n'));
}

function largeAttachmentMail(id: string, attachmentBytes: number): Buffer {
  // Deterministic non-trivial payload to ensure real base64 decoding + MIME parsing.
  const payload = Buffer.alloc(attachmentBytes, id.charCodeAt(0) & 0xff);
  const b64 = payload.toString('base64');
  // Wrap at 76 chars per RFC 2045.
  const lines: string[] = [];
  for (let offset = 0; offset < b64.length; offset += 76) {
    lines.push(b64.slice(offset, offset + 76));
  }
  return Buffer.from([
    'From: sales@example.com',
    `To: ${mailbox}`,
    `Message-ID: <${id}@example.com>`,
    'References: <root@example.com>',
    `Subject: Large attachment ${id}`,
    trustedAuth,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="large-part"',
    '',
    '--large-part',
    'Content-Type: text/plain; charset=utf-8',
    '',
    `Please review attachment for ${id}.`,
    '--large-part',
    'Content-Type: application/octet-stream',
    `Content-Disposition: attachment; filename="${id}.bin"`,
    'Content-Transfer-Encoding: base64',
    '',
    lines.join('\r\n'),
    '--large-part--',
    '',
  ].join('\r\n'));
}

interface CountingTcpProxy {
  port: number;
  connections: number;
  clientToServerBytes: number;
  serverToClientBytes: number;
  dropAfterServerBytes: number | null;
  droppedConnections: number;
  resetCounts(): void;
  close(): Promise<void>;
}

async function createCountingTcpProxy(targetPort: number): Promise<CountingTcpProxy> {
  const activeSockets = new Set<Socket>();
  const state: CountingTcpProxy = {
    port: 0,
    connections: 0,
    clientToServerBytes: 0,
    serverToClientBytes: 0,
    dropAfterServerBytes: null,
    droppedConnections: 0,
    resetCounts() {
      state.connections = 0;
      state.clientToServerBytes = 0;
      state.serverToClientBytes = 0;
      state.droppedConnections = 0;
    },
    close: async () => {},
  };

  const server: Server = createServer((clientSocket) => {
    state.connections += 1;
    let forwardedFromServer = 0;
    let droppedThisSocket = false;
    const upstream = createConnection({ host: '127.0.0.1', port: targetPort });
    activeSockets.add(clientSocket);
    activeSockets.add(upstream);

    const cleanup = () => {
      activeSockets.delete(clientSocket);
      activeSockets.delete(upstream);
    };
    clientSocket.on('close', cleanup);
    upstream.on('close', cleanup);
    clientSocket.on('error', () => upstream.destroy());
    upstream.on('error', () => clientSocket.destroy());

    clientSocket.on('data', (chunk: Buffer) => {
      state.clientToServerBytes += chunk.byteLength;
      if (!upstream.destroyed) upstream.write(chunk);
    });
    upstream.on('data', (chunk: Buffer) => {
      state.serverToClientBytes += chunk.byteLength;
      forwardedFromServer += chunk.byteLength;
      if (state.dropAfterServerBytes !== null && forwardedFromServer >= state.dropAfterServerBytes && !droppedThisSocket) {
        droppedThisSocket = true;
        state.droppedConnections += 1;
        // Write a partial prefix and abruptly kill both sides mid-stream.
        const partial = chunk.subarray(0, Math.min(chunk.byteLength, 64));
        if (partial.byteLength > 0 && !clientSocket.destroyed) clientSocket.write(partial);
        clientSocket.destroy();
        upstream.destroy();
        return;
      }
      if (!clientSocket.destroyed) clientSocket.write(chunk);
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Proxy failed to bind');
  state.port = addr.port;
  state.close = async () => {
    for (const sock of activeSockets) sock.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return state;
}

describe('IMAP single-connection streaming poll', () => {
  let imap: IMAPServer;
  let proxy: CountingTcpProxy;
  let originalCertificates: string[];
  let registeredPlugin: PluginTestkit | undefined;
  let channelsCaller: PluginTestkit | undefined;
  let materializeCalls: number;
  let warnCalls: Array<readonly unknown[]>;
  let account: ImapSmtpAccount;
  const credentialRef = {
    service: { pluginId: emailPlugin.manifest.id, localId: IMAP_SMTP_CONNECTED_ACCOUNT_ID },
    accountId: mailbox,
  };
  const config = EMAIL_CONFIG_SCHEMA.parse({
    mailbox,
    transport: { pluginId: emailPlugin.manifest.id, contributionId: 'imap-smtp' },
    transportConfig: {},
    trustStrategy: { kind: 'authenticationResults', authservId: 'mx.example.com' },
    allowedDomains: ['example.com'],
  });
  const basePollConnection = {
    v: 1 as const,
    connectionId: 'email-batch-stream-conn',
    providerConnectionKey: `email:${mailbox}`,
    providerConfigVersion: 1 as const,
    providerConfig: config,
    credentialRef,
  };

  const pollFixtureAction = 'fixture/poll-email';
  const channelsDriver = definePlugin({
    id: CONVERSATION_CORE_PLUGIN_ID_V1,
    version: '0.0.0',
    actions: {
      [pollFixtureAction]: {
        title: 'Poll through the Email provider Action',
        surfaces: ['cli'],
        dangerLevel: 'safe',
        inputSchema: ConversationPollInputV1Schema,
        resultSchema: ConversationPollResultV1Schema,
        async run(input, context) {
          const result = await context.services.actions.execute({
            pluginId: emailPlugin.manifest.id,
            localId: EMAIL_CHANNEL_ACTION_IDS.observationsPoll,
          }, input);
          return ConversationPollResultV1Schema.parse(result);
        },
      },
    },
  });

  beforeEach(async () => {
    materializeCalls = 0;
    warnCalls = [];
    registeredPlugin = undefined;
    channelsCaller = undefined;
    imap = imapkit({
      secureConnection: true,
      plugins: ['IDLE', 'SPECIAL-USE', 'UIDPLUS', 'SASL-IR', 'XOAUTH2'],
      users: { [mailbox]: { password: 'testpass' } },
      storage: { INBOX: {}, '': { folders: { Sent: { 'special-use': '\\Sent' } } } },
    });
    const imapPort = await imap.start(0, '127.0.0.1');
    proxy = await createCountingTcpProxy(imapPort);
    originalCertificates = getCACertificates('default');
    setDefaultCACertificates([...originalCertificates, imap.getCredentials().cert.toString()]);
    account = {
      mailbox,
      imapHost: 'localhost',
      imapPort: proxy.port,
      smtpHost: 'localhost',
      smtpPort: 587,
      inboxFolder: 'INBOX',
      auth: { user: mailbox, pass: 'testpass' },
    };

    const connectedAccounts = {
      async materialize(_purpose: string, _request: unknown, options: { expectedAccount: unknown }) {
        expect(options.expectedAccount).toEqual(credentialRef);
        materializeCalls += 1;
        return { kind: 'environment', env: { HAPPIER_EMAIL_IMAP_SMTP_ACCOUNT: JSON.stringify(account) } };
      },
    } as unknown as PluginServices['connectedAccounts'];
    const logger = {
      debug() {},
      info() {},
      warn: (...args: unknown[]) => { warnCalls.push(args); },
      error() {},
      diagnostic() {},
    };
    const providerMaterialization = {
      pluginId: emailPlugin.manifest.id,
      machineId: 'email-batch-machine',
      materializationId: 'email-batch',
    };
    registeredPlugin = await createPluginTestkit({
      manifest: emailPlugin.manifest,
      resolveCurrentPluginMaterializationRef: () => providerMaterialization,
      services: { connectedAccounts, logger },
      module: {
        activate(api) {
          return emailPlugin.activate({
            ...api,
            actions: {
              ...api.actions,
              register<I extends JsonValue, O extends JsonValue | void>(id: string, run: ActionHandler<I, O>) {
                const wrapped: ActionHandler<I, O> = async (input, context) => {
                  const fixtureCatalog = channelsOperationOnlyTargetedContributionsFixture(
                    registeredPlugin!,
                    emailPlugin.contributionPoints.transports,
                  );
                  const invocation: PluginInvocationContext = {
                    ...context,
                    services: {
                      ...context.services,
                      targetedContributions: fixtureCatalog,
                    },
                  };
                  return run(input, invocation);
                };
                return api.actions.register(id, wrapped);
              },
            },
          });
        },
      },
    });
    channelsCaller = await createPluginTestkit({
      manifest: channelsDriver.manifest,
      module: channelsDriver,
      actionTargets: [registeredPlugin],
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.doUnmock('mailparser');
    await channelsCaller?.dispose();
    await registeredPlugin?.dispose();
    await proxy?.close();
    await imap?.stop();
    if (originalCertificates) setDefaultCACertificates(originalCertificates);
  });

  async function invokePoll(checkpoint: JsonValue | null, limit = 50): Promise<ConversationPollResultV1> {
    if (!channelsCaller) throw new Error('Expected the activated Channels fixture');
    const raw = await channelsCaller.invokeAction(pollFixtureAction, { ...basePollConnection, checkpoint, waitMs: 0, limit });
    return ConversationPollResultV1Schema.parse(raw);
  }

  it('polls 12 unread messages over 1 TCP/TLS connection, 1 LOGIN, 1 mailboxOpen, and 1 credential materialization without marking Seen', async () => {
    const baseline = await invokePoll(null);
    expect(baseline.kind).toBe('checkpointOnly');
    if (baseline.kind !== 'checkpointOnly') throw new Error('Expected baseline checkpointOnly');

    const count = 12;
    for (let i = 1; i <= count; i += 1) {
      imap.control.addMessage('INBOX', {
        raw: validMail(`batch-${i}`, `Hello from message ${i}`),
        internaldate: new Date(1_792_000_000_000 + i * 1_000),
      });
    }

    proxy.resetCounts();
    materializeCalls = 0;
    const mailboxOpenSpy = vi.spyOn(ImapFlow.prototype, 'mailboxOpen');
    const fetchSpy = vi.spyOn(ImapFlow.prototype, 'fetch');
    const fetchOneSpy = vi.spyOn(ImapFlow.prototype, 'fetchOne');

    const result = await invokePoll(baseline.checkpointAfterBatch, 50);

    expect(result.kind).toBe('batch');
    if (result.kind !== 'batch') throw new Error('Expected batch result');
    expect(result.observations).toHaveLength(count);
    for (let i = 0; i < count; i += 1) {
      const obs = result.observations[i]!.observation;
      expect(obs.kind).toBe('fullText');
      if (obs.kind !== 'fullText') throw new Error('Expected fullText observation');
      expect(obs.observation.message.id).toBe(`<batch-${i + 1}@example.com>`);
      expect(obs.observation.message.text).toContain(`Hello from message ${i + 1}`);
      expect(obs.observation.actor).toMatchObject({ kind: 'human', principalId: 'sales@example.com' });
    }
    expect(result.checkpointAfterBatch).toEqual({
      uidValidity: String(imap.control.getMailbox('INBOX').uidvalidity),
      lastUid: count,
    });

    // Core P03 invariant: 1 TCP/TLS connection, 1 LOGIN, 1 mailboxOpen, 1 credential materialize, 1 streamed FETCH, 0 fetchOne.
    expect(proxy.connections).toBe(1);
    expect(materializeCalls).toBe(1);
    expect(mailboxOpenSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchOneSpy).toHaveBeenCalledTimes(0);
    // Never mark messages as \Seen during poll.
    expect(imap.control.listMessages('INBOX').every((m) => !m.flags.includes('\\Seen'))).toBe(true);
  }, 30_000);

  it('isolates a broken/unparseable message in the middle of a poll without losing the remaining valid messages', async () => {
    const baseline = await invokePoll(null);
    if (baseline.kind !== 'checkpointOnly') throw new Error('Expected baseline');

    // Mix valid messages with:
    //  - msg 2: real EMAXLEN (>1 MiB header) rejected by mailparser
    //  - msg 3: binary garbage with no RFC headers / no Message-ID
    //  - msg 4: a message that triggers an unexpected per-message parser throw while mailparser itself is healthy
    imap.control.addMessage('INBOX', { raw: validMail('good-1', 'First valid message'), internaldate: new Date(1_792_000_001_000) });
    imap.control.addMessage('INBOX', { raw: Buffer.from(`X-Oversized: ${'A'.repeat(1024 * 1024)}\r\n\r\nbody`), internaldate: new Date(1_792_000_002_000) });
    imap.control.addMessage('INBOX', { raw: Buffer.from([0x00, 0xff, 0xfe, 0x01, 0x02, 0x03]), internaldate: new Date(1_792_000_003_000) });
    imap.control.addMessage('INBOX', { raw: validMail('poison-throw', 'TRIGGER_PARSER_THROW'), internaldate: new Date(1_792_000_004_000) });
    imap.control.addMessage('INBOX', { raw: validMail('good-2', 'Last valid message'), internaldate: new Date(1_792_000_005_000) });

    // Fault ONLY the single poison message at the external mailparser boundary while keeping mailparser healthy for all others.
    vi.doMock('mailparser', () => ({
      ...mailparserActual,
      simpleParser: async (source: Buffer, opts?: SimpleParserOptions) => {
        if (Buffer.isBuffer(source) && source.includes('TRIGGER_PARSER_THROW')) {
          throw new Error('Synthetic corrupt MIME stream failure on single message');
        }
        return mailparserActual.simpleParser(source, opts);
      },
    }));

    proxy.resetCounts();
    materializeCalls = 0;

    const result = await invokePoll(baseline.checkpointAfterBatch, 20);
    expect(result.kind).toBe('batch');
    if (result.kind !== 'batch') throw new Error('Expected batch result');
    expect(result.observations).toHaveLength(5);

    const goodObs = result.observations
      .map((entry) => entry.observation)
      .filter((obs): obs is Extract<typeof obs, { kind: 'fullText' }> => obs.kind === 'fullText');
    expect(goodObs.map((obs) => obs.observation.message.id)).toEqual([
      '<good-1@example.com>',
      '<good-2@example.com>',
    ]);

    const brokenObs = result.observations
      .map((entry) => entry.observation)
      .filter((obs) => obs.kind === 'routableNonAdmission');
    expect(brokenObs).toHaveLength(3);
    for (const broken of brokenObs) {
      expect(broken).toMatchObject({ kind: 'routableNonAdmission', reason: 'unsupportedContent' });
    }

    expect(result.checkpointAfterBatch).toEqual({
      uidValidity: String(imap.control.getMailbox('INBOX').uidvalidity),
      lastUid: 5,
    });
    expect(proxy.connections).toBe(1);
    expect(materializeCalls).toBe(1);
    expect(warnCalls.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(warnCalls)).not.toContain('Synthetic corrupt MIME stream failure');
    expect(imap.control.listMessages('INBOX').every((m) => !m.flags.includes('\\Seen'))).toBe(true);
  }, 30_000);

  it('advances past unsupported identifiers in a streamed mailbox', async () => {
    const baseline = await invokePoll(null);
    if (baseline.kind !== 'checkpointOnly') throw new Error('Expected baseline');
    const supportedId = `<${'a'.repeat(498)}@example.com>`;
    const unsupportedId = `<${'a'.repeat(499)}@example.com>`;
    const longId = `<${'a'.repeat(501)}@example.com>`;
    for (const raw of [
      validMail('first'),
      Buffer.from(validMail('supported').toString('utf8').replace('<supported@example.com>', supportedId)),
      Buffer.from(validMail('unsupported').toString('utf8').replace('<unsupported@example.com>', unsupportedId)),
      Buffer.from(validMail('unsupported-references').toString('utf8').replace('References: <root@example.com>', `References: ${longId}`)),
      Buffer.from(validMail('unsupported-reply').toString('utf8').replace('References: <root@example.com>', `In-Reply-To: ${longId}`)),
      validMail('last'),
    ]) {
      imap.control.addMessage('INBOX', { raw, internaldate: new Date(1_792_000_001_000) });
    }

    const result = await invokePoll(baseline.checkpointAfterBatch);
    if (result.kind !== 'batch') throw new Error('Expected batch');
    expect(result.observations.map(entry => entry.observation)).toMatchObject([
      { kind: 'fullText', observation: { message: { id: '<first@example.com>' } } },
      { kind: 'fullText', observation: { message: { id: supportedId } } },
      { kind: 'routableNonAdmission', reason: 'unsupportedContent', shell: { endpoint: { id: '<root@example.com>' } } },
      { kind: 'routableNonAdmission', reason: 'unsupportedContent' },
      { kind: 'routableNonAdmission', reason: 'unsupportedContent' },
      { kind: 'fullText', observation: { message: { id: '<last@example.com>' } } },
    ]);
    expect(result.checkpointAfterBatch).toEqual({
      uidValidity: String(imap.control.getMailbox('INBOX').uidvalidity), lastUid: 6,
    });
    await expect(invokePoll(result.checkpointAfterBatch)).resolves.toMatchObject({
      kind: 'checkpointOnly', checkpointAfterBatch: result.checkpointAfterBatch,
    });
  }, 30_000);

  it('marks nothing as read and does not advance checkpoint when the IMAP connection drops mid-poll', async () => {
    const baseline = await invokePoll(null);
    if (baseline.kind !== 'checkpointOnly') throw new Error('Expected baseline');

    const count = 8;
    const body = 'X'.repeat(20_000);
    for (let i = 1; i <= count; i += 1) {
      imap.control.addMessage('INBOX', {
        raw: validMail(`drop-${i}`, `${body}-${i}`),
        internaldate: new Date(1_792_000_100_000 + i * 1_000),
      });
    }

    proxy.resetCounts();
    // Drop TCP socket mid-FETCH after ~45 KB of server response bytes (after ~2 messages are in flight).
    proxy.dropAfterServerBytes = 45_000;

    const failed = await invokePoll(baseline.checkpointAfterBatch, 20);
    expect(proxy.droppedConnections).toBeGreaterThanOrEqual(1);
    expect(failed).toEqual({ kind: 'notReady', reason: 'network' });
    // Critical P03 invariant: ZERO messages marked \Seen after a mid-poll drop.
    expect(imap.control.listMessages('INBOX').every((m) => !m.flags.includes('\\Seen'))).toBe(true);

    // Reconnect (no drop) from the UNCHANGED baseline checkpoint recovers all 8 messages on 1 connection.
    proxy.dropAfterServerBytes = null;
    proxy.resetCounts();
    materializeCalls = 0;

    const recovered = await invokePoll(baseline.checkpointAfterBatch, 20);
    expect(recovered.kind).toBe('batch');
    if (recovered.kind !== 'batch') throw new Error('Expected recovered batch');
    expect(recovered.observations).toHaveLength(count);
    expect(recovered.checkpointAfterBatch).toEqual({
      uidValidity: String(imap.control.getMailbox('INBOX').uidvalidity),
      lastUid: count,
    });
    expect(proxy.connections).toBe(1);
    expect(materializeCalls).toBe(1);
    expect(imap.control.listMessages('INBOX').every((m) => !m.flags.includes('\\Seen'))).toBe(true);
  }, 30_000);

  it('streams large-attachment emails one-by-one with bounded memory instead of collecting all raw mail first', async () => {
    const baseline = await invokePoll(null);
    if (baseline.kind !== 'checkpointOnly') throw new Error('Expected baseline');

    const count = 6;
    const attachmentBytes = 2 * 1024 * 1024; // 2 MiB binary per message (~2.7 MiB raw MIME each, ~16 MiB total)
    for (let i = 1; i <= count; i += 1) {
      imap.control.addMessage('INBOX', {
        raw: largeAttachmentMail(`large-${i}`, attachmentBytes),
        internaldate: new Date(1_792_000_200_000 + i * 1_000),
      });
    }

    // Observe exact streaming order between IMAP FETCH yields and mailparser consumption.
    const events: string[] = [];
    let inFlightRawBuffers = 0;
    let peakInFlightRawBuffers = 0;

    const origFetch = ImapFlow.prototype.fetch;
    vi.spyOn(ImapFlow.prototype, 'fetch').mockImplementation(function (this: ImapFlow, ...args) {
      const inner = origFetch.apply(this, args);
      return (async function* (): ReturnType<typeof origFetch> {
        for await (const msg of inner) {
          inFlightRawBuffers += 1;
          peakInFlightRawBuffers = Math.max(peakInFlightRawBuffers, inFlightRawBuffers);
          events.push(`yield:${msg.uid}`);
          yield msg;
        }
      })();
    });

    vi.doMock('mailparser', () => ({
      ...mailparserActual,
      simpleParser: async (source: Buffer, opts?: SimpleParserOptions) => {
        const parsed = await mailparserActual.simpleParser(source, opts);
        events.push(`parsed:${parsed.messageId}`);
        inFlightRawBuffers = Math.max(0, inFlightRawBuffers - 1);
        return parsed;
      },
    }));

    proxy.resetCounts();
    materializeCalls = 0;

    const result = await invokePoll(baseline.checkpointAfterBatch, 20);
    expect(result.kind).toBe('batch');
    if (result.kind !== 'batch') throw new Error('Expected large-attachment batch');
    expect(result.observations).toHaveLength(count);
    for (let i = 0; i < count; i += 1) {
      const obs = result.observations[i]!.observation;
      expect(obs.kind).toBe('fullText');
      if (obs.kind !== 'fullText') throw new Error('Expected fullText observation');
      expect(obs.observation.message.attachments).toEqual([
        expect.objectContaining({
          name: `large-${i + 1}.bin`,
          byteLength: attachmentBytes,
        }),
      ]);
    }

    // Strict streaming invariant: each message is parsed & released BEFORE the next message is yielded.
    expect(peakInFlightRawBuffers).toBe(1);
    expect(events).toEqual([
      'yield:1', 'parsed:<large-1@example.com>',
      'yield:2', 'parsed:<large-2@example.com>',
      'yield:3', 'parsed:<large-3@example.com>',
      'yield:4', 'parsed:<large-4@example.com>',
      'yield:5', 'parsed:<large-5@example.com>',
      'yield:6', 'parsed:<large-6@example.com>',
    ]);
    // Result carries compact metadata only, never raw attachment bytes.
    expect(JSON.stringify(result).length).toBeLessThan(16_384);
    expect(proxy.connections).toBe(1);
    expect(materializeCalls).toBe(1);
    expect(imap.control.listMessages('INBOX').every((m) => !m.flags.includes('\\Seen'))).toBe(true);
  }, 60_000);

  it('does not advance checkpoint or drop mail when the IMAP server omits a searched UID from a successful FETCH', async () => {
    const baseline = await invokePoll(null);
    expect(baseline.kind).toBe('checkpointOnly');
    if (baseline.kind !== 'checkpointOnly') throw new Error('Expected baseline');

    for (let i = 1; i <= 3; i += 1) {
      imap.control.addMessage('INBOX', {
        raw: validMail(`omit-${i}`, `Omission control message ${i}`),
        internaldate: new Date(1_792_000_300_000 + i * 1_000),
      });
    }

    // Server suppresses UID 2 once on a successful FETCH response while UID 2 stays readable in INBOX.
    let suppressUid2Once = true;
    let suppressedCount = 0;
    imap.fetchFilters.push((_connection, message) => {
      if (suppressUid2Once && message.uid === 2) {
        suppressUid2Once = false;
        suppressedCount += 1;
        return false;
      }
      return true;
    });

    proxy.resetCounts();
    materializeCalls = 0;

    const failed = await invokePoll(baseline.checkpointAfterBatch, 20);
    expect(suppressedCount).toBe(1);
    expect(failed).toEqual({ kind: 'notReady', reason: 'network' });
    expect(imap.control.listMessages('INBOX').every((m) => !m.flags.includes('\\Seen'))).toBe(true);

    // Retrying from the unchanged baseline checkpoint recovers all 3 messages [1, 2, 3] on 1 connection.
    proxy.resetCounts();
    materializeCalls = 0;
    const fetchSpy = vi.spyOn(ImapFlow.prototype, 'fetch');
    const fetchOneSpy = vi.spyOn(ImapFlow.prototype, 'fetchOne');

    const recovered = await invokePoll(baseline.checkpointAfterBatch, 20);
    expect(recovered.kind).toBe('batch');
    if (recovered.kind !== 'batch') throw new Error('Expected recovered batch');
    expect(recovered.observations).toHaveLength(3);
    const recoveredIds = recovered.observations.map((entry) => {
      expect(entry.observation.kind).toBe('fullText');
      if (entry.observation.kind !== 'fullText') throw new Error('Expected fullText observation');
      return entry.observation.observation.message.id;
    });
    expect(recoveredIds).toEqual([
      '<omit-1@example.com>',
      '<omit-2@example.com>',
      '<omit-3@example.com>',
    ]);
    expect(recovered.checkpointAfterBatch).toEqual({
      uidValidity: String(imap.control.getMailbox('INBOX').uidvalidity),
      lastUid: 3,
    });
    expect(proxy.connections).toBe(1);
    expect(materializeCalls).toBe(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchOneSpy).toHaveBeenCalledTimes(0);
    expect(imap.control.listMessages('INBOX').every((m) => !m.flags.includes('\\Seen'))).toBe(true);

    const steady = await invokePoll(recovered.checkpointAfterBatch, 20);
    expect(steady).toEqual({
      kind: 'checkpointOnly',
      checkpointAfterBatch: recovered.checkpointAfterBatch,
    });
  }, 30_000);
});
