import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { dirname, join as joinPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCipheriv } from 'node:crypto';
import { parseSessionChangedWakeV1} from '@happier-dev/protocol/push/sessionChangedWake';
import { resolveActivityRemoteAlertEventIdentity, resolveActivityRemoteAlertEventForPersonalEventV2 } from '@happier-dev/protocol/push/activityRemoteAlert';

const testsDir = dirname(fileURLToPath(import.meta.url));
const moduleRoot = dirname(testsDir);
const kotlinAlertSource = joinPath(
  moduleRoot, 'android', 'src', 'main', 'java', 'dev', 'happier', 'activitynotifications', 'ActivityRemoteAlert.kt',
);

const SERVER_ID = 'srv-1';
const SESSION_ID = 'sess-1';
const ACCOUNT_ID = 'acc-1';

function alertPayload(version, event) {
  return {
    type: 'activity_alert',
    v: version,
    serverId: SERVER_ID,
    sessionId: SESSION_ID,
    accountId: ACCOUNT_ID,
    event,
    previewBehavior: 'title_only',
  };
}

function wireBody(version, event) {
  return JSON.stringify(alertPayload(version, event));
}

// One committed Home/Session observed through materially distinct terminal
// turns plus the neighboring sequence/category references whose identities
// this lane must not change.
const scenarios = [
  { id: 'v2_request_turnA', body: wireBody(2, resolveActivityRemoteAlertEventForPersonalEventV2('permission_required', undefined, 'turn-AAA', 'req:😀')) },
  { id: 'v2_request_turnB', body: wireBody(2, resolveActivityRemoteAlertEventForPersonalEventV2('permission_required', undefined, 'turn-BBB', 'req:😀')) },
  { id: 'v2_user_action_turnA', body: wireBody(2, resolveActivityRemoteAlertEventForPersonalEventV2('user_action_required', undefined, 'turn-AAA', 'req:😀')) },
  { id: 'v2_request_legacy', body: wireBody(2, { type: 'permission_request', requestId: 'req:😀' }) },
  { id: 'v2_stalled_turnA', body: wireBody(2, { type: 'source_unavailable', stalledOccurrence: { turnId: 'turn-AAA', publisherFence: 123 } }) },
  { id: 'v2_stalled_turnA_restall', body: wireBody(2, { type: 'source_unavailable', stalledOccurrence: { turnId: 'turn-AAA', publisherFence: 124 } }) },
  { id: 'v2_failed_turnA', body: wireBody(2, { type: 'failed', turnId: 'turn-AAA' }) },
  { id: 'v2_failed_turnB', body: wireBody(2, { type: 'failed', turnId: 'turn-BBB' }) },
  { id: 'v2_cancelled_turnC', body: wireBody(2, { type: 'cancelled', turnId: 'turn-CCC' }) },
  { id: 'v1_failed_turnA', body: wireBody(1, { type: 'failed', turnId: 'turn-AAA' }) },
  { id: 'v2_ready_seq42', body: wireBody(2, { type: 'ready', sequenceDomain: 'session_transcript', messageSeq: 42 }) },
  {
    id: 'v2_discussion_mention_seq7',
    body: wireBody(2, { type: 'discussion_mention', sequenceDomain: 'discussion', discussionId: 'disc-1', messageSeq: 7 }),
  },
  { id: 'v1_human_message_seq9', body: wireBody(1, { type: 'human_message', messageSeq: 9 }) },
  { id: 'v2_failed_without_turn', body: wireBody(2, { type: 'failed' }) },
];

const UNPARSED_SCENARIO = 'v2_failed_without_turn';
// Released V1 sequenced references retain the category-grouping fallback on
// the native Android leg; this lane freezes that behavior unchanged. Protocol
// still derives `legacy-message-seq:` for them, so no canonical identity is
// asserted for this scenario's tag.
const FROZEN_V1_SEQUENCED_SCENARIO = 'v1_human_message_seq9';

function canonicalIdentity(scenarioId) {
  const scenario = scenarios.find((candidate) => candidate.id === scenarioId);
  return resolveActivityRemoteAlertEventIdentity(JSON.parse(scenario.body)) ?? null;
}

function firstFileByPrefix(directory, prefix) {
  const found = readdirSync(directory).find((name) => name.startsWith(prefix) && name.endsWith('.jar'));
  return found ? join(directory, found) : null;
}

/** Local Gradle distribution toolchain used to execute the real Kotlin parser on the JVM. */
function discoverKotlinToolchain() {
  const distsRoot = join(process.env.HOME ?? '', '.gradle', 'wrapper', 'dists');
  if (!existsSync(distsRoot)) return null;
  for (const dist of readdirSync(distsRoot)) {
    if (!dist.startsWith('gradle-')) continue;
    const distPath = join(distsRoot, dist);
    for (const hash of readdirSync(distPath)) {
      const hashPath = join(distPath, hash);
      for (const gradle of readdirSync(hashPath)) {
        if (!gradle.startsWith('gradle-')) continue;
        const lib = join(hashPath, gradle, 'lib');
        if (!existsSync(lib)) continue;
        const compiler = firstFileByPrefix(lib, 'kotlin-compiler-embeddable-');
        const stdlib = firstFileByPrefix(lib, 'kotlin-stdlib-');
        const serializationCore = firstFileByPrefix(lib, 'kotlinx-serialization-core-jvm-');
        const serializationJson = firstFileByPrefix(lib, 'kotlinx-serialization-json-jvm-');
        if (compiler && stdlib && serializationCore && serializationJson) {
          // The compiler JVM launches with the distribution's full lib
          // classpath, exactly like the Gradle launcher does.
          const compilerJars = readdirSync(lib).filter((name) => name.endsWith('.jar')).map((name) => join(lib, name));
          return { compilerJars, runtimeJars: [stdlib, serializationCore, serializationJson] };
        }
      }
    }
  }
  return null;
}

// JVM stand-in for the Android platform JSON runtime boundary (org.json is an
// OS-provided runtime class, not repo-internal logic). Backed by the real
// kotlinx JSON parser so payload shapes are parsed, not assumed.
const jsonRuntimeStub = `
package org.json

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.math.BigDecimal

class JSONException(message: String) : Exception(message)

class JSONObject(private val raw: String = "{}") {
  private val values: MutableMap<String, Any?> = LinkedHashMap()

  init {
    val element = try {
      Json.parseToJsonElement(raw)
    } catch (failure: Throwable) {
      throw JSONException("malformed JSON: \${failure.message}")
    }
    if (element !is JsonObject) throw JSONException("payload is not a JSON object")
    for ((key, value) in element) values[key] = convert(value)
  }

  fun opt(key: String): Any? = values[key]

  fun getString(key: String): String = values[key] as? String
    ?: throw JSONException("expected string value for key")

  fun has(key: String): Boolean = values.containsKey(key)

  fun keys(): Iterator<String> = values.keys.iterator()
  fun isNull(key: String): Boolean = values[key] == null
  fun getBoolean(key: String): Boolean = values[key] as Boolean
  fun optJSONObject(key: String): JSONObject? = values[key] as? JSONObject
  fun remove(key: String): Any? = values.remove(key)
  fun optJSONArray(key: String): JSONArray? = values[key] as? JSONArray
  fun put(key: String, value: Any?): JSONObject {
    if (value == null) values.remove(key) else values[key] = value
    return this
  }
  internal fun json(): JsonObject = JsonObject(values.mapValues { encodeRuntimeJson(it.value) })
  override fun toString(): String = json().toString()

  private fun convert(value: JsonElement): Any? = when (value) {
    is JsonNull -> null
    is JsonObject -> JSONObject(value.toString())
    is JsonArray -> JSONArray(value.map { convert(it) })
    is JsonPrimitive -> if (value.isString) value.content else scalar(value.content)
  }

  private fun scalar(content: String): Any = when {
    content == "true" -> true
    content == "false" -> false
    content.contains('.') || content.contains('e') || content.contains('E') -> content.toDouble()
    else -> try {
      content.toLong()
    } catch (failure: NumberFormatException) {
      BigDecimal(content)
    }
  }
}
class JSONArray(private val values: List<Any?>) {
  fun length(): Int = values.size
  fun opt(index: Int): Any? = values.getOrNull(index)
  internal fun json(): JsonArray = JsonArray(values.map(::encodeRuntimeJson))
  override fun toString(): String = json().toString()
}

private fun encodeRuntimeJson(value: Any?): JsonElement = when (value) {
  null -> JsonNull
  is JSONObject -> value.json()
  is JSONArray -> value.json()
  is Boolean -> JsonPrimitive(value)
  is Number -> JsonPrimitive(value)
  else -> JsonPrimitive(value.toString())
}
`;

// JVM stand-in for the Firebase messaging transport boundary.
const firebaseStub = `
package com.google.firebase.messaging

class RemoteMessage(val data: Map<String, String>)
`;

// Executes the real [ActivityRemoteAlert.parse] entry point against canonical
// wire payloads and prints one result line per scenario:
// "<body>|<parsed|unparsed>|<replacementTag|->|<eventIdentity|->".
// The node:test owner compares these against the canonical Protocol identity.
const probeSource = `
package dev.happier.activitynotifications

import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

fun main() {
  val input = JSONObject(readlnOrNull() ?: error("missing scenario input"))
  for (key in sortedScenarioKeys(input)) {
    val body = input.getString(key)
    val parsed = ActivityRemoteAlert.parse(RemoteMessage(mapOf("body" to body)))
    println(
      listOf(
        body,
        if (parsed == null) "unparsed" else "parsed",
        parsed?.replacementTag ?: "-",
        parsed?.eventIdentity ?: "-",
      ).joinToString("|"),
    )
  }
}

private fun sortedScenarioKeys(input: JSONObject): List<String> =
  buildList {
    val keys = input.keys()
    while (keys.hasNext()) add(keys.next())
  }.sorted()
`;

test('Android remote alert requests keep distinct terminal turns distinct exactly like Protocol', async (t) => {
  const toolchain = discoverKotlinToolchain();
  if (!toolchain) {
    t.skip('local Kotlin toolchain (Gradle distribution) unavailable; the behavioral native identity gate needs it');
    return;
  }

  // Canonical Protocol identities are computed at test time by the owner;
  // they are never re-declared here.
  const expected = new Map(scenarios.map((scenario) => [scenario.id, {
    identity: canonicalIdentity(scenario.id),
    status: scenario.id === UNPARSED_SCENARIO ? 'unparsed' : 'parsed',
  }]));
  assert.ok(
    [...expected.values()].filter((expectation) => expectation.identity).length >= 6,
    'the canonical Protocol owner must derive identities for the committed references under test',
  );

  const work = mkdtempSync(join(tmpdir(), 'activity-alert-turn-identity-'));
  let stdout;
  try {
    const jsonStub = join(work, 'OrgJsonStub.kt');
    const firebaseStubFile = join(work, 'FirebaseStub.kt');
    const probeFile = join(work, 'TurnIdentityProbe.kt');
    writeFileSync(jsonStub, jsonRuntimeStub);
    writeFileSync(firebaseStubFile, firebaseStub);
    writeFileSync(probeFile, probeSource);
    const classes = join(work, 'classes');
    execFileSync(
      'java',
      [
        '-cp', toolchain.compilerJars.join(delimiter),
        'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
        '-classpath', toolchain.runtimeJars.join(delimiter),
        '-no-stdlib',
        '-d', classes,
        '-nowarn',
        kotlinAlertSource, jsonStub, firebaseStubFile, probeFile,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    const scenarioInput = {};
    for (const scenario of scenarios) scenarioInput[scenario.id] = scenario.body;
    stdout = execFileSync(
      'java',
      ['-cp', [classes, ...toolchain.runtimeJars].join(delimiter), 'dev.happier.activitynotifications.TurnIdentityProbeKt'],
      { input: JSON.stringify(scenarioInput), encoding: 'utf8' },
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  const observed = new Map(
    stdout.trim().split('\n').filter(Boolean).map((line) => {
      const [body, status, tag, identity] = line.split('|');
      const scenario = scenarios.find((candidate) => candidate.body === body);
      assert.ok(scenario, `probe returned an unknown scenario body: ${body}`);
      return [scenario.id, { status, tag, identity }];
    }),
  );

  for (const scenario of scenarios) {
    const row = observed.get(scenario.id);
    assert.ok(row, `missing probe result for ${scenario.id}`);
    assert.equal(row.status, expected.get(scenario.id).status, `${scenario.id} strict admission`);
  }

  const tag = (id) => observed.get(id).tag;
  const identityOf = (id) => {
    const identity = observed.get(id).identity;
    assert.notEqual(identity, undefined, `${id} probe output`);
    return identity === '-' ? null : identity;
  };

  // The canonical Protocol owner decides every expected identity; native
  // replacement tags must embed exactly that identity.
  for (const scenario of scenarios) {
    if (scenario.id === UNPARSED_SCENARIO) continue;
    const expectation = expected.get(scenario.id);
    if (scenario.id === FROZEN_V1_SEQUENCED_SCENARIO) {
      assert.equal(identityOf(scenario.id), null, `${scenario.id} native identity stays frozen`);
      assert.equal(tag(scenario.id), `activity_alert:${SERVER_ID}:${SESSION_ID}:human_message`);
      continue;
    }
    assert.ok(expectation.identity, `${scenario.id} has no canonical Protocol identity`);
    assert.equal(identityOf(scenario.id), expectation.identity,
      `${scenario.id} native identity must equal Protocol`);
    assert.equal(tag(scenario.id), `activity_alert:${SERVER_ID}:${SESSION_ID}:${expectation.identity}`,
      `${scenario.id} replacement tag must embed the canonical Protocol identity`);
  }

  // Distinct terminal turns on the same Home/Session are distinct Android
  // notification requests: neither the failed nor the cancelled category
  // collapses them.
  assert.notEqual(tag('v2_request_turnA'), tag('v2_request_turnB'));
  assert.equal(identityOf('v2_request_turnA'), 'request-turn:6:req:😀:8:turn-AAA');
  assert.equal(tag('v2_request_turnA'), tag('v2_user_action_turnA'));
  assert.equal(identityOf('v2_request_legacy'), 'request:req:😀');
  assert.notEqual(tag('v2_failed_turnA'), tag('v2_failed_turnB'));
  assert.notEqual(tag('v2_failed_turnA'), tag('v2_cancelled_turnC'));
  assert.notEqual(tag('v2_failed_turnB'), tag('v2_cancelled_turnC'));
  // Canonical turn identity is version-independent, exactly like Protocol.
  assert.equal(tag('v1_failed_turnA'), tag('v2_failed_turnA'));
  // Message/discussion neighbors stay distinguishable and distinct from
  // terminal turns.
  assert.notEqual(tag('v2_ready_seq42'), tag('v2_discussion_mention_seq7'));
  assert.notEqual(tag('v2_ready_seq42'), tag('v2_failed_turnA'));
});

const kotlinWakeSource = joinPath(
  moduleRoot, 'android', 'src', 'main', 'java', 'dev', 'happier', 'activitynotifications', 'SessionChangedWake.kt',
);

test('Android Machine alerts reach native presentation with one Account-bound replacement identity', (t) => {
  const toolchain = discoverKotlinToolchain();
  if (!toolchain) {
    t.skip('Kotlin toolchain unavailable; Machine native presentation requires the JVM gate');
    return;
  }
  const work = mkdtempSync(join(tmpdir(), 'happier-machine-alert-'));
  const androidDir = dirname(kotlinAlertSource);
  const transport = `
package com.google.firebase.messaging
import android.os.Bundle
class RemoteMessage(extras: Bundle) {
  val data = extras.values.filterKeys { !it.startsWith("gcm.n.") }.mapValues { it.value as String }
  val notification = if (extras.values["gcm.n.e"] == "1") Notification(extras) else null
  class Notification(extras: Bundle) {
    val title = extras.values["gcm.n.title"] as? String
    val body = extras.values["gcm.n.body"] as? String
    val sound = extras.values["gcm.n.sound"] as? String
    val channelId = extras.values["gcm.n.android_channel_id"] as? String
    val tag = extras.values["gcm.n.tag"] as? String
  }
}`;
  const probe = `
package dev.happier.activitynotifications
import android.content.Intent
import android.os.Bundle
fun main() {
  for (phase in listOf("offline", "recovered")) {
    val body = """{"type":"machine_alert","v":1,"serverId":"srv-1","accountId":"acc-1","machineId":"machine-1","phase":"$phase","previewBehavior":"title_only"}"""
    val extras = Bundle().apply {
      putString("body", body); putString("gcm.n.e", "1")
      putString("gcm.n.title", "Happier"); putString("gcm.n.body", "Generic machine status")
    }
    val adapted = ActivityRemoteAlertIntent.prepareForNativePresentation(Intent().replaceExtras(extras))
    println(listOf(phase, adapted?.extras?.values?.get("tag") ?: "-", adapted?.extras?.values?.get("message") ?: "-").joinToString("|"))
  }
}`;
  try {
    const files = [
      ['OrgJsonStub.kt', jsonRuntimeStub],
      ['Bundle.kt', 'package android.os\nclass Bundle(other: Bundle? = null) { val values: MutableMap<String, Any> = other?.values?.toMutableMap() ?: mutableMapOf(); fun keySet() = values.keys; fun remove(key: String) { values.remove(key) }; fun putString(key: String, value: String) { values[key] = value } }'],
      ['Intent.kt', 'package android.content\nimport android.os.Bundle\nclass Intent(other: Intent? = null) { var extras: Bundle? = other?.extras; fun replaceExtras(value: Bundle): Intent { extras = value; return this } }'],
      ['Crypto.kt', 'package dev.happier.cryptoworker\nobject HappierCryptoWorkerSessionCrypto { fun openSessionDataKey(envelope: String, key: String?, self: String?): String? = null; fun openAuthenticatedPayload(payload: String, key: String, aad: ByteArray): ByteArray? = null }'],
      ['Firebase.kt', transport], ['Probe.kt', probe],
    ].map(([name, source]) => { const path = join(work, name); writeFileSync(path, source); return path; });
    const machineParser = join(androidDir, 'MachineRemoteAlert.kt');
    const classes = join(work, 'classes');
    execFileSync('java', ['-cp', toolchain.compilerJars.join(delimiter), 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
      '-classpath', toolchain.runtimeJars.join(delimiter), '-no-stdlib', '-d', classes, '-nowarn',
      kotlinAlertSource, join(androidDir, 'ActivityRemoteAlertIntent.kt'), join(androidDir, 'ActivityProtectedPush.kt'), ...(existsSync(machineParser) ? [machineParser] : []), ...files],
    { stdio: ['ignore', 'pipe', 'pipe'] });
    const output = execFileSync('java', ['-cp', [classes, ...toolchain.runtimeJars].join(delimiter), 'dev.happier.activitynotifications.ProbeKt'], { encoding: 'utf8' });
    assert.deepEqual(output.trim().split('\n'), [
      'offline|machine_alert:srv-1:acc-1:machine-1|Generic machine status',
      'recovered|machine_alert:srv-1:acc-1:machine-1|Generic machine status',
    ]);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

// The Home's content-free closed-app wake exactly as it is submitted, beside
// the neighbors the Android entry point must never hand to the wake consumer.
const wakeScenarios = [
  { id: 'wake_muted', payload: { type: 'session_changed', serverId: SERVER_ID, sessionId: SESSION_ID, alert: 'muted' } },
  { id: 'wake_unknown_alert', payload: { type: 'session_changed', serverId: SERVER_ID, sessionId: SESSION_ID, alert: 'loud' } },
  { id: 'wake_with_home', payload: { type: 'session_changed', serverId: SERVER_ID, sessionId: SESSION_ID } },
  { id: 'wake_without_home', payload: { type: 'session_changed', sessionId: SESSION_ID } },
  { id: 'wake_padded_ids', payload: { type: 'session_changed', serverId: ` ${SERVER_ID} `, sessionId: ` ${SESSION_ID} ` } },
  {
    id: 'wake_carrying_content',
    payload: { type: 'session_changed', serverId: SERVER_ID, sessionId: SESSION_ID, title: 'Alice mentioned you' },
  },
  { id: 'wake_blank_session', payload: { type: 'session_changed', sessionId: '   ' } },
  { id: 'wake_null_home', payload: { type: 'session_changed', serverId: null, sessionId: SESSION_ID } },
  { id: 'badge_refresh', payload: { type: 'badge_refresh' } },
  { id: 'activity_alert', payload: alertPayload(2, { type: 'ready', sequenceDomain: 'session_transcript', messageSeq: 42 }) },
];
const ALERT_SCENARIO = 'activity_alert';

// Executes both real Android admission owners against the same wire body and
// prints "<id>|<wake accepted|rejected>|<sessionId|->|<serverId|->|<alert accepted|rejected>".
const wakeProbeSource = `
package dev.happier.activitynotifications

import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

fun main() {
  val input = JSONObject(readlnOrNull() ?: error("missing scenario input"))
  for (key in sortedWakeScenarioKeys(input)) {
    val message = RemoteMessage(mapOf("body" to input.getString(key)))
    val wake = SessionChangedWake.parse(message)
    val alert = ActivityRemoteAlert.parse(message)
    println(
      listOf(
        key,
        if (wake == null) "rejected" else "accepted",
        wake?.sessionId ?: "-",
        wake?.serverId ?: "-",
        if (alert == null) "rejected" else "accepted",
      ).joinToString("|"),
    )
  }
}

private fun sortedWakeScenarioKeys(input: JSONObject): List<String> =
  buildList {
    val keys = input.keys()
    while (keys.hasNext()) add(keys.next())
  }.sorted()
`;

test('Android native alert previews preserve Session access and Machine presentation', (t) => {
  const toolchain = discoverKotlinToolchain();
  if (!toolchain) { t.skip('Kotlin toolchain unavailable; Machine enrichment requires the JVM gate'); return; }
  const work = mkdtempSync(join(tmpdir(), 'happier-machine-enrichment-'));
  const androidDir = dirname(kotlinAlertSource);
  const cryptoDir = join(moduleRoot, '..', 'happier-crypto-worker', 'android', 'src', 'main', 'java', 'dev', 'happier', 'cryptoworker');
  const key = Buffer.alloc(32, 7);
  const nonce = Buffer.alloc(12, 3);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const encrypted = Buffer.concat([Buffer.from([0]), nonce, cipher.update(JSON.stringify({ displayName: 'edge-1', host: 'host-1' })), cipher.final(), cipher.getAuthTag()]).toString('base64');
  const sessionTitle = JSON.stringify({ v: 1, summary: { text: 'Session title' } });
  const titleCipher = createCipheriv('aes-256-gcm', key, Buffer.alloc(12, 4));
  const encryptedTitle = Buffer.concat([Buffer.from([0]), Buffer.alloc(12, 4), titleCipher.update(sessionTitle), titleCipher.final(), titleCipher.getAuthTag()]).toString('base64');
  const displayNonce = Buffer.alloc(12, 5);
  const displayCipher = createCipheriv('aes-256-gcm', key, displayNonce);
  const displayPayload = JSON.stringify({ v: 1, audience: 'shared', purpose: 'session_shared_display',
    display: { v: 1, summaryText: 'Session title', lifecycleStateReason: 'machine_access_withdrawn' } });
  const sharedDisplay = Buffer.concat([Buffer.from([0]), displayNonce, displayCipher.update(displayPayload),
    displayCipher.final(), displayCipher.getAuthTag()]).toString('base64');
  const probe = `
package dev.happier.activitynotifications
import android.content.Context
import com.google.firebase.messaging.RemoteMessage
import com.sun.net.httpserver.HttpServer
import expo.modules.notifications.service.delegates.ExpoPresentationDelegate
import java.io.File
import java.net.InetSocketAddress
import org.json.JSONObject
fun main(args: Array<String>) {
  val input = JSONObject(readlnOrNull() ?: error("missing fixture"))
  val context = Context(File(args[0]))
  val preparedFile = File(context.filesDir, "happier-activity-alert-context-v1.json")
  var scenario = "plain"
  var mode = "plain"
  var requests = 0
  var expectedToken = "test-token"
  val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
  // Which Home answers at the plain-HTTP address, by its public identity.
  var answeringHome = "home-identity"
  var identityReads = 0
  server.createContext("/v1/features") { exchange ->
    identityReads += 1
    check(exchange.requestHeaders.getFirst("Authorization") == null) { "the public identity read carried the sign-in" }
    val bytes = if (scenario == "unreadable_home") "<html>router</html>".toByteArray()
      else """{"features":{},"capabilities":{"serverIdentity":{"serverIdentityId":"$answeringHome"}}}""".toByteArray()
    exchange.sendResponseHeaders(200, bytes.size.toLong())
    exchange.responseBody.use { it.write(bytes) }
  }
  server.createContext("/") { exchange ->
    requests += 1
    check(exchange.requestHeaders.getFirst("Authorization") == "Bearer $expectedToken") { "native read used a different Home or predecessor bearer" }
    val currentness = exchange.requestURI.path.endsWith("currentness")
    val sessionPreview = exchange.requestURI.path.startsWith("/v2/sessions/")
    if (!currentness && !sessionPreview) check(exchange.requestHeaders.getFirst("x-happier-account-stored-content-protocol") == "2")
    val teamNotification = scenario.startsWith("team_") && sessionPreview
    val notificationTitle = exchange.requestURI.path.endsWith("/notification-title")
    var status = if (scenario == "network_failure") 403 else 200
    val response = if (teamNotification && notificationTitle) {
      when (scenario) {
        "team_removed" -> { status = 404; """{"error":"not_found"}""" }
        "team_plain" -> """{"senderName":"Alice","title":"Session title"}"""
        else -> {
          val envelope = if (scenario == "team_unsupported") "null" else input.getString("decryptableEnvelope")
          val ciphertext = input.getString("sharedDisplay")
          """{"senderName":"Alice","sharedDisplay":{"t":"encrypted","c":"$ciphertext"},"dataEncryptionKey":$envelope}"""
        }
      }
    } else if (teamNotification) {
      status = if (scenario == "team_unavailable") 503 else 403
      val error = if (scenario == "team_unavailable") "team_authentication_unavailable" else "team_authentication_required"
      """{"error":"$error"}"""
    } else if (currentness) {
      val version = if (scenario == "stale_account") 2 else 1
      val readiness = if (mode == "plain") """{"status":"unavailable","reason":"plain_account"}""" else """{"status":"available"}"""
      """{"mode":"$mode","version":$version,"settingsVersion":1,"signingKeyFingerprint":null,"contentKeyFingerprint":null,"updatedAt":1,"recipientEnvelopeReadiness":$readiness}"""
    } else if (sessionPreview) {
      val metadata = if (mode == "plain") input.getString("plainTitle") else input.getString("encryptedTitle")
      val envelope = when (scenario) {
        "plain_collaborator" -> "null"
        "other_collaborator" -> input.getString("otherEnvelope")
        else -> input.getString("decryptableEnvelope")
      }
      val level = if (scenario.endsWith("_owner")) "owner" else "view"
      """{"session":{"id":"sess-1","encryptionMode":"$mode","dataEncryptionKey":$envelope,"metadata":$metadata,"metadataLayoutVersion":1,"effectiveAccess":{"v":1,"level":"$level","capabilities":{"readTranscript":true}}}}"""
    } else {
      val metadata = if (mode == "plain") input.getString("plainMetadata") else input.getString("encryptedMetadata")
      val envelope = if (mode == "plain") input.getString("plainMarker") else "AQ=="
      val custodian = if (scenario == "foreign_machine") "other-account" else "acc-1"
      val kind = if (scenario == "runner") "ephemeral_session_runner" else "persistent"
      val metadataVersion = if (scenario == "republished_metadata") 8 else 7
      if (scenario == "revoked_preparation") preparedFile.delete()
      """{"machine":{"id":"machine-1","kind":"$kind","storageMode":"$mode","dataEncryptionKey":"$envelope","metadata":"$metadata","metadataVersion":$metadataVersion,"revokedAt":null,"replacedByMachineId":null,"access":{"custodian":{"accountId":"$custodian","displayName":"Alice"},"role":"manage","resourceMode":"$mode","accessState":"ready"}}}"""
    }
    val bytes = response.toByteArray()
    exchange.sendResponseHeaders(status, bytes.size.toLong())
    exchange.responseBody.use { it.write(bytes) }
  }
  server.start()
  fun machinePreparation(version: Int, home: String = "srv-1", name: String = "edge-1", predecessor: Boolean = false): String {
    val bearer = if (predecessor) """"token":"test-token",""" else ""
    val identity = if (scenario == "unknown_home" || predecessor && version == 1) "" else ""","homeServerIdentityId":"home-identity""" + '"'
    return """{"v":$version,"homes":[{"v":$version,"serverId":"$home"$identity,"apiEndpoint":"http://127.0.0.1:\${server.address.port}","accountId":"acc-1","credential":{$bearer"encryptionMode":"$mode"},"settingsVersion":1,"accountEncryptionVersion":1,"registrationId":"registration","pushToken":"push","previewCeiling":"include_preview","remoteAlertsAllowed":true,"machineOfflineNames":{"machine-1":"$name"}}]}"""
  }
  try {
    check(ActivityPreviewCredential.update(context, "srv-1", "acc-1", expectedToken))
    for (case in listOf("plain", "e2ee", "runner", "stale_account", "foreign_machine", "republished_metadata", "old_preparation", "network_failure", "revoked_preparation", "status_only", "recovered", "another_home", "unreadable_home", "unknown_home")) {
      scenario = case
      mode = if (case in listOf("e2ee", "republished_metadata")) "e2ee" else "plain"
      requests = 0
      identityReads = 0
      answeringHome = if (case == "another_home") "another-home" else "home-identity"
      if (case == "old_preparation") preparedFile.writeText(machinePreparation(1, predecessor = true))
      else check(ActivityPreparedContext.write(context, machinePreparation(2)))
      val phase = if (case == "recovered") "recovered" else "offline"
      val preview = if (case == "status_only") "status_only" else "include_preview"
      val body = """{"type":"machine_alert","v":1,"serverId":"srv-1","accountId":"acc-1","machineId":"machine-1","phase":"$phase","previewBehavior":"$preview"}"""
      val message = RemoteMessage(mapOf("body" to body, "title" to "Happier", "message" to "Generic machine status"))
      val alert = MachineRemoteAlert.parse(message) ?: error("alert rejected")
      val enriched = ActivityNotificationPresenter.enrichedMessage(context, message, alert)
      println("$case|\${enriched.data["title"]}|\${enriched.data["message"]}|$requests")
      if (case in listOf("another_home", "unreadable_home")) check(identityReads == 1) { "the address was not asked which Home answers" }
      if (case == "recovered") {
        ActivityNotificationPresenter.present(context, message, alert)
        check(ExpoPresentationDelegate.presented == 1)
        check(ExpoPresentationDelegate.dismissed.isEmpty())
        val quiet = RemoteMessage(mapOf("body" to body))
        ActivityNotificationPresenter.present(context, quiet, alert)
        check(ExpoPresentationDelegate.dismissed.isEmpty())
        check(ExpoPresentationDelegate.presented == 1)
        check(ExpoPresentationDelegate.notifications.single().notificationRequest.content.body?.opt("phase") == "recovered")
        val offlineMessage = RemoteMessage(mapOf("body" to body.replace("recovered", "offline"), "message" to "Offline"))
        ActivityNotificationPresenter.present(context, offlineMessage, MachineRemoteAlert.parse(offlineMessage)!!)
        ActivityNotificationPresenter.present(context, quiet, alert)
        check(ExpoPresentationDelegate.dismissed == listOf("machine_alert:srv-1:acc-1:machine-1"))
        check(ExpoPresentationDelegate.notifications.isEmpty())
      }
    }
    answeringHome = "home-identity"
    for (case in listOf("plain_collaborator", "legacy_collaborator", "other_collaborator", "self_collaborator", "legacy_owner", "rotated_owner",
                        "team_plain", "team_encrypted", "team_unsupported", "team_removed", "team_unavailable", "team_status_only")) {
      scenario = case
      mode = if (case == "plain_collaborator" || case == "team_plain") "plain" else "e2ee"
      requests = 0
      val selfKey = input.getString("selfKey")
      val keyMaterial = when (case) {
        "plain_collaborator", "team_plain" -> ""
        "rotated_owner", "other_collaborator", "self_collaborator" -> """, "sessionSelfWrappingKey":"$selfKey""""
        else -> """, "sessionLegacyEnvelopeKey":"CQ==""""
      }
      check(ActivityPreparedContext.write(context, """{"v":2,"homes":[{"v":2,"serverId":"srv-1","homeServerIdentityId":"home-identity","apiEndpoint":"http://127.0.0.1:\${server.address.port}","accountId":"acc-1","credential":{"encryptionMode":"$mode"$keyMaterial},"settingsVersion":1,"accountEncryptionVersion":1,"registrationId":"registration","pushToken":"push","previewCeiling":"include_preview","remoteAlertsAllowed":true}]}"""))
      val preview = when {
        case == "team_status_only" -> "status_only"
        case.startsWith("team_") -> "include_preview"
        else -> "title_only"
      }
      val body = """{"type":"activity_alert","v":2,"serverId":"srv-1","sessionId":"sess-1","accountId":"acc-1","event":{"type":"ready","sequenceDomain":"session_transcript","messageSeq":42},"previewBehavior":"$preview"}"""
      val message = RemoteMessage(mapOf("body" to body, "title" to "Happier", "message" to "Generic Session status"))
      val alert = ActivityRemoteAlert.parse(message) ?: error("Session alert rejected")
      val enriched = ActivityNotificationPresenter.enrichedMessage(context, message, alert)
      println("$case|\${enriched.data["title"]}|\${enriched.data["message"]}|$requests")
    }
    scenario = "recovered"
    // Exercise the real Firebase entrypoint, ordered handoff and presenter.
    // Expo is the external SDK boundary: its loaded handler supplies Off or
    // Silent; the isolated presenter has no foreground behavior to supply.
    ActivityNotificationMainProcessHandoff.register(context)
    val service = ActivityFirebaseMessagingService()
    fun deliver(phase: String, visible: Boolean = true, home: String = "srv-1", preview: String = "title_only") {
      val extras = android.os.Bundle().apply {
        putString("body", """{"type":"machine_alert","v":1,"serverId":"$home","accountId":"acc-1","machineId":"machine-1","phase":"$phase","previewBehavior":"$preview"}""")
        if (visible) {
          putString("gcm.n.e", "1"); putString("gcm.n.title", "Happier")
          putString("gcm.n.body", "Generic machine status")
        }
      }
      service.handleIntent(android.content.Intent().replaceExtras(extras))
    }
    for (behavior in listOf("off", "silent", "full")) {
      ExpoPresentationDelegate.notifications = emptyList()
      ExpoPresentationDelegate.presented = 0
      ExpoPresentationDelegate.behaviors = emptyList()
      expo.modules.notifications.service.delegates.FirebaseMessagingDelegate.foregroundBehavior = behavior
      deliver("recovered")
      check(ExpoPresentationDelegate.presented == if (behavior == "off") 0 else 1) { "recovered ignored foreground $behavior" }
      if (behavior != "off") check(ExpoPresentationDelegate.behaviors == listOf(behavior)) { "recovered bypassed loaded handler $behavior" }
    }
    // A content-free recovery clears the matching offline notice even when
    // the foreground handler suppresses all visible notifications.
    expo.modules.notifications.service.delegates.FirebaseMessagingDelegate.foregroundBehavior = "full"
    deliver("offline")
    expo.modules.notifications.service.delegates.FirebaseMessagingDelegate.foregroundBehavior = "off"
    val beforeQuiet = ExpoPresentationDelegate.presented
    deliver("recovered", visible = false)
    check(ExpoPresentationDelegate.notifications.isEmpty()) { "quiet recovery retained offline notification" }
    check(ExpoPresentationDelegate.presented == beforeQuiet) { "quiet recovery presented content" }
    ActivityNotificationMainProcessHandoff.unregister()
    ExpoPresentationDelegate.behaviors = emptyList()
    deliver("recovered")
    check(ExpoPresentationDelegate.behaviors == listOf("default")) { "closed app lost native fallback" }
    check(ExpoPresentationDelegate.notifications.single().notificationRequest.content.body?.opt("phase") == "recovered")

    fun expectColdDelivery(home: String, title: String, requestCount: Int, preview: String = "title_only") {
      requests = 0
      ExpoPresentationDelegate.notifications = emptyList()
      ExpoPresentationDelegate.presented = 0
      deliver("offline", home = home, preview = preview)
      check(ExpoPresentationDelegate.presented == 1) { "cold delivery lost the Home-approved alert" }
      val fallback = ExpoPresentationDelegate.notifications.single().notificationRequest
      check(fallback.identifier == "machine_alert:$home:acc-1:machine-1")
      check(fallback.content.body?.opt("phase") == "offline")
      check(fallback.content.title == title && fallback.content.text == "Generic machine status" && requests == requestCount) {
        "cold delivery did not preserve the expected privacy and authenticated request outcome"
      }
    }
    for (accountMode in listOf("plain", "e2ee")) {
      scenario = accountMode
      mode = accountMode
      check(ActivityPreparedContext.write(context, machinePreparation(2)))
      expectColdDelivery("srv-1", "edge-1", 2)
      expectColdDelivery("srv-1", "Happier", 0, preview = "status_only")
    }
    check(ActivityPreviewCredential.update(context, "srv-1", "acc-1", "rotated-test-token"))
    expectedToken = "rotated-test-token"
    expectColdDelivery("srv-1", "edge-1", 2)
    ActivityPreviewKey.unavailable = true
    expectColdDelivery("srv-1", "Happier", 0)
    ActivityPreviewKey.unavailable = false
    check(ActivityPreviewCredential.update(context, "srv-2", "acc-1", "other-home-test-token"))
    check(ActivityPreparedContext.write(context, machinePreparation(2, "srv-2", "edge-2")))
    check(ActivityPreviewCredential.update(context, "srv-1", "acc-1", null))
    expectColdDelivery("srv-1", "Happier", 0)
    deliver("recovered", visible = false)
    check(ExpoPresentationDelegate.notifications.isEmpty()) { "quiet recovery required a signed-in preview bearer" }
    expectedToken = "other-home-test-token"
    expectColdDelivery("srv-2", "edge-2", 2)

    check(ActivityPreviewCredential.update(context, "srv-1", "acc-1", "stale-first-account-token"))
    check(ActivityPreviewCredential.update(context, "srv-1", "acc-2", "stale-second-account-token"))
    check(ActivityPreviewCredential.update(context, "srv-1", "acc-1", null))
    check(ActivityPreviewCredential.read(context, "srv-1", "acc-2") == "stale-second-account-token") {
      "exact Account withdrawal cleared a sibling Account"
    }
    check(ActivityPreviewCredential.update(context, "srv-1", "acc-1", "stale-first-account-token"))
    check(ActivityPreviewCredential.update(context, "srv-1", null, null))
    check(ActivityPreviewCredential.read(context, "srv-1", "acc-2") == null) {
      "Home withdrawal retained a native Account slot"
    }
    expectColdDelivery("srv-1", "Happier", 0)
    expectColdDelivery("srv-2", "edge-2", 2)

    // Keep otherwise working predecessor projections after genuine withdrawal.
    expectedToken = "test-token"
    val usedPredecessorAuthority = listOf("plain", "e2ee").filter { accountMode ->
      scenario = accountMode
      mode = accountMode
      requests = 0
      preparedFile.writeText(machinePreparation(2, predecessor = true))
      ExpoPresentationDelegate.notifications = emptyList()
      ExpoPresentationDelegate.presented = 0
      deliver("offline")
      check(ExpoPresentationDelegate.presented == 1) { "cold delivery lost the Home-approved alert" }
      val fallback = ExpoPresentationDelegate.notifications.single().notificationRequest
      check(fallback.identifier == "machine_alert:srv-1:acc-1:machine-1")
      check(fallback.content.body?.opt("phase") == "offline")
      requests != 0 || fallback.content.title != "Happier" || fallback.content.text != "Generic machine status"
    }
    check(usedPredecessorAuthority.isEmpty()) {
      "C8-6 cold delivery used predecessor authority when app storage was unavailable"
    }
    val staging = File(context.filesDir, "\${preparedFile.name}.staging")
    staging.writeText(machinePreparation(2, predecessor = true))
    ActivityPreparedContext.discardPredecessor(context)
    check(!preparedFile.exists() && !staging.exists()) { "app startup retained predecessor projection bytes" }
  } finally { ActivityNotificationMainProcessHandoff.unregister(); server.stop(0) }
}`;
  try {
    const sources = [
      ['OrgJson.kt', jsonRuntimeStub],
      ['Context.kt', `package android.content
import java.io.File
import java.util.concurrent.CountDownLatch
open class Context(val filesDir: File) {
  companion object { lateinit var current: Context; const val ACTIVITY_SERVICE = "activity" }
  init { current = this }
  val packageName = "dev.happier"
  val applicationContext get() = this
  val packageManager = android.content.pm.PackageManager()
  val noBackupFilesDir = File(filesDir, "no_backup").apply { mkdir() }
  var receiver: BroadcastReceiver? = null
  fun getSystemService(name: String): Any? = null
  fun unregisterReceiver(value: BroadcastReceiver) { receiver = null }
  fun sendBroadcast(intent: Intent) {}
  fun sendOrderedBroadcast(intent: Intent, permission: String?) { receiver?.onReceive(this, intent) }
  fun sendOrderedBroadcast(intent: Intent, permission: String?, result: BroadcastReceiver, handler: android.os.Handler, code: Int, data: String?, extras: android.os.Bundle?) {
    val pending = receiver?.let { it.onReceive(this, intent); it.pending }
    pending?.done?.await()
    result.resultCode = pending?.code ?: code
    result.onReceive(this, intent)
  }
}
abstract class BroadcastReceiver {
  var resultCode = 0
  var pending: PendingResult? = null
  fun goAsync() = PendingResult().also { pending = it }
  abstract fun onReceive(context: Context, intent: Intent)
  class PendingResult { val done = CountDownLatch(1); var code = 0; fun setResultCode(value: Int) { code = value }; fun finish() { done.countDown() } }
}
class Intent(var action: String? = null) {
  constructor(other: Intent): this(other.action) { extras = other.extras }
  var extras: android.os.Bundle? = null
  var \`package\`: String? = null
  fun replaceExtras(value: android.os.Bundle): Intent { extras = value; return this }
  fun setPackage(value: String): Intent { \`package\` = value; return this }
  fun setComponent(value: ComponentName) = this
  fun putExtra(key: String, value: String): Intent { if (extras == null) extras = android.os.Bundle(); extras!!.putString(key, value); return this }
  fun getStringExtra(key: String) = extras?.values?.get(key) as? String
  fun putExtras(value: android.os.Bundle): Intent { extras = android.os.Bundle(value); return this }
}
class IntentFilter(action: String)
class ComponentName(context: Context, type: Class<*>)
`],
      ['PackageManager.kt', 'package android.content.pm\nclass PackageManager { fun getServiceInfo(component: android.content.ComponentName, flags: Int) = ServiceInfo() }; class ServiceInfo { val enabled = true; val processName = "dev.happier" }'],
      ['App.kt', 'package android.app\nobject Activity { const val RESULT_FIRST_USER = 1; const val RESULT_CANCELED = 0 }; object Application { fun getProcessName() = "dev.happier" }; class ActivityManager { val runningAppProcesses = emptyList<ProcessInfo>(); class ProcessInfo { val pid = 1; val processName = "dev.happier" } }'],
      ['AndroidOs.kt', 'package android.os\nclass Bundle(other: Bundle? = null) { val values: MutableMap<String, Any> = other?.values?.toMutableMap() ?: mutableMapOf(); fun keySet() = values.keys; fun remove(key: String) { values.remove(key) }; fun putString(key: String, value: String) { values[key] = value } }; class HandlerThread(name: String) { val looper = Any(); fun start() {} }; class Handler(looper: Any); object Build { object VERSION { const val SDK_INT = 35 }; object VERSION_CODES { const val P = 28 } }; object Process { fun myPid() = 1 }'],
      ['ContextCompat.kt', 'package androidx.core.content\nobject ContextCompat { const val RECEIVER_NOT_EXPORTED = 0; fun registerReceiver(context: android.content.Context, receiver: android.content.BroadcastReceiver, filter: android.content.IntentFilter, flags: Int) { context.receiver = receiver } }'],
      ['Uri.kt', 'package android.net\nobject Uri { fun encode(value: String) = java.net.URLEncoder.encode(value, "UTF-8") }'],
      ['Os.kt', 'package android.system\nobject Os { fun rename(from: String, to: String) { java.io.File(from).renameTo(java.io.File(to)) } }'],
      // Substitute AndroidKeyStore only. The probe runs the actual scoped file and authenticated cipher.
      ['ActivityPreviewKey.kt', 'package dev.happier.activitynotifications\ninternal object ActivityPreviewKey { private val key = javax.crypto.spec.SecretKeySpec(ByteArray(32) { 9 }, "AES"); var unavailable = false; fun read() = key.takeUnless { unavailable }; fun getOrCreate() = read() ?: error("Keystore unavailable") }'],
      ['Base64.kt', 'package android.util\nobject Base64 { const val DEFAULT = 0; const val NO_WRAP = 2; fun decode(value: String, flags: Int) = java.util.Base64.getDecoder().decode(value); fun encodeToString(value: ByteArray, flags: Int) = java.util.Base64.getEncoder().encodeToString(value) }'],
      // The JNI envelope-opening boundary is unavailable on a host JVM. Keep
      // the canonical envelope adapter and real AES-GCM worker beneath it.
      ['NativeCrypto.kt', 'package dev.happier.cryptoworker\nobject HappierCryptoWorkerNative { fun openDataKeyEnvelopeV1Batch(envelopes: Array<ByteArray?>, recipient: ByteArray?, self: ByteArray?): Array<ByteArray?> = envelopes.map { if ((it?.contentEquals(byteArrayOf(1)) == true && recipient?.contentEquals(byteArrayOf(9)) == true) || (it?.contentEquals(byteArrayOf(1)) == true && self?.contentEquals(ByteArray(32) { 8 }) == true)) ByteArray(32) { 7 } else null }.toTypedArray(); fun openOtherDataKeyEnvelopeV1Batch(bodies: Array<ByteArray?>, seed: ByteArray, label: ByteArray, context: ByteArray, plaintextBytes: Int, publicKey: ByteArray?): Array<ByteArray?> = arrayOfNulls(bodies.size); fun openSecretboxJson(ciphertext: ByteArray, key: ByteArray): ByteArray? = null }'],
      ['Firebase.kt', `package com.google.firebase.messaging
class RemoteMessage(val data: Map<String, String>) {
  constructor(extras: android.os.Bundle): this(extras.values.filterKeys { !it.startsWith("gcm.n.") }.mapValues { it.value as String }) { if (extras.values["gcm.n.e"] == "1") notification = Notification(extras) }
  var notification: Notification? = null
  class Notification(extras: android.os.Bundle) { val title = extras.values["gcm.n.title"] as? String; val body = extras.values["gcm.n.body"] as? String; val sound = extras.values["gcm.n.sound"] as? String; val channelId = extras.values["gcm.n.android_channel_id"] as? String; val tag = extras.values["gcm.n.tag"] as? String }
  fun toIntent() = android.content.Intent().replaceExtras(android.os.Bundle().apply { for ((key, value) in data) putString(key, value) })
  val from: String? = null; val messageId: String? = null; val sentTime: Long = 1
  class Builder(from: String) { var data = emptyMap<String, String>(); fun setMessageId(id: String) = this; fun setData(value: Map<String, String>): Builder { data=value; return this }; fun build() = RemoteMessage(data) }
}`],
      ['FirebaseApp.kt', 'package com.google.firebase\nobject FirebaseApp { fun initializeApp(context: android.content.Context) {} }'],
      ['ExpoService.kt', 'package expo.modules.notifications.service\nopen class ExpoFirebaseMessagingService { val applicationContext get() = android.content.Context.current; open fun onCreate() {}; open fun onNewToken(token: String) {}; open fun onMessageReceived(message: com.google.firebase.messaging.RemoteMessage) {}; open fun handleIntent(intent: android.content.Intent) { onMessageReceived(com.google.firebase.messaging.RemoteMessage(intent.extras!!)) } }'],
      ['Serializer.kt', 'package expo.modules.notifications.notifications\nobject RemoteMessageSerializer { fun toBundle(message: com.google.firebase.messaging.RemoteMessage) = android.os.Bundle() }'],
      ['FirebaseDelegate.kt', `package expo.modules.notifications.service.delegates
class FirebaseMessagingDelegate(val context: android.content.Context) {
  companion object { var foregroundBehavior = "full"; fun runTaskManagerTasks(context: android.content.Context, bundle: android.os.Bundle) {} }
  fun onNewToken(token: String) {}
  fun onMessageReceived(message: com.google.firebase.messaging.RemoteMessage) {
    val request = expo.modules.notifications.notifications.model.NotificationRequest(message.data["tag"]!!, expo.modules.notifications.notifications.model.RemoteNotificationContent(message), Any())
    ExpoPresentationDelegate(context).presentNotification(expo.modules.notifications.notifications.model.Notification(request, java.util.Date()), foregroundBehavior)
  }
}`],
      ['Models.kt', 'package expo.modules.notifications.notifications.model\nclass RemoteNotificationContent(message: com.google.firebase.messaging.RemoteMessage) { val body = message.data["body"]?.let { org.json.JSONObject(it) }; val title = message.data["title"]; val text = message.data["message"] }\nclass NotificationRequest(val identifier: String, val content: RemoteNotificationContent, trigger: Any)\nclass Notification(val notificationRequest: NotificationRequest, date: java.util.Date)'],
      ['Trigger.kt', 'package expo.modules.notifications.notifications.model.triggers\nclass FirebaseNotificationTrigger(message: com.google.firebase.messaging.RemoteMessage)'],
      ['Presentation.kt', 'package expo.modules.notifications.service.delegates\nclass ExpoPresentationDelegate(context: android.content.Context) { companion object { var dismissed = emptyList<String>(); var presented = 0; var behaviors = emptyList<String>(); var notifications = emptyList<expo.modules.notifications.notifications.model.Notification>() }; fun getAllPresentedNotifications() = notifications; fun dismissNotifications(ids: Collection<String>) { dismissed = ids.toList(); notifications = notifications.filter { it.notificationRequest.identifier !in ids } }; fun presentNotification(notification: expo.modules.notifications.notifications.model.Notification, behavior: Any?) { if (behavior == "off") return; presented += 1; behaviors = behaviors + (behavior as? String ?: "default"); notifications = notifications.filter { it.notificationRequest.identifier != notification.notificationRequest.identifier } + notification } }'],
      ['Probe.kt', probe],
    ].map(([name, source]) => { const path = join(work, name); writeFileSync(path, source); return path; });
    const classes = join(work, 'classes');
    const realSources = ['ActivityRemoteAlert.kt', 'MachineRemoteAlert.kt', 'ActivityPreparedContext.kt', 'ActivityPreviewCredential.kt', 'ActivityNotificationEnricher.kt', 'ActivityProtectedPush.kt', 'ActivityNotificationPresenter.kt', 'ActivityFirebaseMessagingService.kt', 'ActivityNotificationMainProcessHandoff.kt', 'ActivityRemoteAlertIntent.kt', 'ActivityNotificationProcess.kt', 'ActivityNotificationTokenBridge.kt', 'SessionChangedWake.kt'].map((name) => join(androidDir, name));
    const cryptoSources = ['HappierCryptoWorker.kt', 'HappierCryptoWorkerBase64.kt', 'HappierCryptoWorkerTypes.kt', 'HappierCryptoWorkerSessionCrypto.kt'].map((name) => join(cryptoDir, name));
    try {
      execFileSync('java', ['-cp', toolchain.compilerJars.join(delimiter), 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler', '-classpath', toolchain.runtimeJars.join(delimiter), '-no-stdlib', '-d', classes, '-nowarn', ...realSources, ...cryptoSources, ...sources], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) { throw new Error(error.stderr?.toString() ?? error.message); }
    const plainEnvelope = (v) => Buffer.from(JSON.stringify({ t: 'plain', v })).toString('base64');
    const output = execFileSync('java', ['-cp', [classes, ...toolchain.runtimeJars].join(delimiter), 'dev.happier.activitynotifications.ProbeKt', work], {
      encoding: 'utf8', input: JSON.stringify({ plainMarker: plainEnvelope(null), plainMetadata: plainEnvelope({ displayName: 'edge-1', host: 'host-1' }), encryptedMetadata: encrypted, plainTitle: JSON.stringify(sessionTitle), encryptedTitle: JSON.stringify(encryptedTitle), sharedDisplay, otherEnvelope: JSON.stringify("Ag=="), decryptableEnvelope: JSON.stringify("AQ=="), selfKey: Buffer.alloc(32, 8).toString('base64') }),
    });
    assert.deepEqual(output.trim().split('\n'), [
      'plain|edge-1|Generic machine status|2', 'e2ee|edge-1|Generic machine status|2',
      'runner|edge-1|Generic machine status|2',
      'stale_account|Happier|Generic machine status|1', 'foreign_machine|Happier|Generic machine status|2',
      'republished_metadata|edge-1|Generic machine status|2', 'old_preparation|Happier|Generic machine status|0',
      'network_failure|Happier|Generic machine status|1',
      'revoked_preparation|Happier|Generic machine status|2', 'status_only|Happier|Generic machine status|0',
      'recovered|Happier|Generic machine status|0',
      // Another machine has the plain-HTTP address, or nobody can say which Home it is: no signed request, no preview.
      'another_home|Happier|Generic machine status|0', 'unreadable_home|Happier|Generic machine status|0',
      'unknown_home|Happier|Generic machine status|0',
      'plain_collaborator|Session title|Generic Session status|2',
      'legacy_collaborator|Session title|Generic Session status|2',
      'other_collaborator|Happier|Generic Session status|2',
      'self_collaborator|Happier|Generic Session status|2',
      'legacy_owner|Session title|Generic Session status|2',
      'rotated_owner|Session title|Generic Session status|2',
      'team_plain|Alice: Session title|Generic Session status|3',
      'team_encrypted|Alice: Session title|Generic Session status|3',
      'team_unsupported|Happier|Generic Session status|3',
      'team_removed|Happier|Generic Session status|3',
      'team_unavailable|Happier|Generic Session status|2',
      'team_status_only|Happier|Generic Session status|0',
    ]);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test('Android admits exactly the Protocol content-free wake and never an alert as one', async (t) => {
  const capturePath = process.env.HAPPIER_TEST_FINISHED_WAKE_CAPTURE;
  const toolchain = discoverKotlinToolchain();
  if (!toolchain) {
    assert.ok(!capturePath, 'the composed Finished wake check requires the Kotlin toolchain');
    t.skip('local Kotlin toolchain (Gradle distribution) unavailable; the behavioral native admission gate needs it');
    return;
  }

  const scenarios = [...wakeScenarios];
  if (capturePath) {
    const emitted = JSON.parse(readFileSync(capturePath, 'utf8'));
    assert.ok(parseSessionChangedWakeV1(emitted)?.finished, 'Home must emit a Finished wake');
    scenarios.push(
      { id: 'wake_finished_from_home', payload: emitted },
      { id: 'wake_finished_integral_decimal', payload: emitted,
        wire: JSON.stringify(emitted).replace(/("messageSeq":)([0-9]+)/u, '$1$2.0') },
      { id: 'wake_finished_nonempty_untrimmed_ids', payload: { ...emitted, finished: {
        accountId: ' ', occurrence: { ...emitted.finished.occurrence, localId: ' ' },
      } } },
      { id: 'wake_finished_unsafe_sequence', payload: { ...emitted, finished: {
        ...emitted.finished, occurrence: { messageSeq: Number.MAX_SAFE_INTEGER + 1 },
      } } },
      { id: 'wake_finished_fractional_sequence', payload: { ...emitted, finished: {
        ...emitted.finished, occurrence: { messageSeq: 1.5 },
      } } },
      { id: 'wake_finished_null', payload: { ...emitted, finished: null } },
      { id: 'wake_finished_extra_field', payload: { ...emitted, finished: { ...emitted.finished, title: 'unexpected' } } },
      { id: 'wake_finished_invalid_sequence', payload: { ...emitted, finished: {
        ...emitted.finished, occurrence: { ...emitted.finished.occurrence, messageSeq: 0 },
      } } },
    );
  }
  // The canonical Protocol owner decides every expectation.
  const expected = new Map(scenarios.map((scenario) => [
    scenario.id,
    parseSessionChangedWakeV1(scenario.wire ? JSON.parse(scenario.wire) : scenario.payload),
  ]));
  assert.ok([...expected.values()].some((wake) => wake), 'Protocol must admit at least one wake under test');
  assert.ok([...expected.values()].some((wake) => !wake), 'Protocol must reject at least one payload under test');

  const work = mkdtempSync(join(tmpdir(), 'activity-session-changed-wake-'));
  let stdout;
  try {
    const jsonStub = join(work, 'OrgJsonStub.kt');
    const firebaseStubFile = join(work, 'FirebaseStub.kt');
    const probeFile = join(work, 'SessionChangedWakeProbe.kt');
    writeFileSync(jsonStub, jsonRuntimeStub);
    writeFileSync(firebaseStubFile, firebaseStub);
    writeFileSync(probeFile, wakeProbeSource);
    const classes = join(work, 'classes');
    execFileSync(
      'java',
      [
        '-cp', toolchain.compilerJars.join(delimiter),
        'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
        '-classpath', toolchain.runtimeJars.join(delimiter),
        '-no-stdlib',
        '-d', classes,
        '-nowarn',
        kotlinWakeSource, kotlinAlertSource, jsonStub, firebaseStubFile, probeFile,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    const scenarioInput = {};
    for (const scenario of scenarios) scenarioInput[scenario.id] = scenario.wire ?? JSON.stringify(scenario.payload);
    stdout = execFileSync(
      'java',
      [
        '-cp', [classes, ...toolchain.runtimeJars].join(delimiter),
        'dev.happier.activitynotifications.SessionChangedWakeProbeKt',
      ],
      { input: JSON.stringify(scenarioInput), encoding: 'utf8' },
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  const observed = new Map(
    stdout.trim().split('\n').filter(Boolean).map((line) => {
      const [id, status, sessionId, serverId, alertStatus] = line.split('|');
      return [id, { status, sessionId, serverId, alertStatus }];
    }),
  );

  for (const scenario of scenarios) {
    const row = observed.get(scenario.id);
    assert.ok(row, `missing probe result for ${scenario.id}`);
    const canonical = expected.get(scenario.id);
    assert.equal(row.status, canonical ? 'accepted' : 'rejected', `${scenario.id} native admission must equal Protocol`);
    if (canonical) {
      assert.equal(row.sessionId, canonical.sessionId, `${scenario.id} native session identity must equal Protocol`);
      assert.equal(row.serverId, canonical.serverId ?? '-', `${scenario.id} native Home identity must equal Protocol`);
    }
    // One message, one native owner: the wake consumer never sees an alert and
    // the alert consumer never sees a wake.
    assert.equal(row.alertStatus, scenario.id === ALERT_SCENARIO ? 'accepted' : 'rejected',
      `${scenario.id} must not be admitted by both native owners`);
    if (scenario.id === ALERT_SCENARIO) assert.equal(row.status, 'rejected');
  }
});


// The existing host-JVM harness loads the actual JNI implementation here; only
// Android's Base64 OS class is substituted. This checks the same shared fixture
// bytes as Swift, including the historical secretbox writer's output.
test('Android worker opens shared content vectors and seals byte AES through real JNI', (t) => {
  const toolchain = discoverKotlinToolchain();
  assert.ok(toolchain, 'required Android native content gate needs existing Java/Kotlin toolchain on an equipped executor');
  const repo = dirname(dirname(dirname(dirname(moduleRoot))));
  const fixture = JSON.parse(readFileSync(join(repo, 'packages/protocol/src/crypto/fixtures/sessionMessageContentV1.json'), 'utf8'));
  const xWing = JSON.parse(readFileSync(join(repo, 'packages/protocol/src/crypto/fixtures/xWingDraft11Vectors.json'), 'utf8'));
  const otherRows = xWing.fixedEnvelopes.map(vector => {
    const kem = xWing.kem[vector.kemVector];
    return [kem.ct + vector.secretbox, kem.seed, xWing.kem[1].seed, vector.dataKey]
      .map(hex => Buffer.from(hex, 'hex').toString('base64')).concat(vector.purpose);
  }).map(vector => `listOf(${vector.map(value => JSON.stringify(value)).join(', ')})`).join(',\n');
  const contextualRows = xWing.contextualEnvelopes.map(vector => {
    const kem = xWing.kem[vector.kemVector];
    return [
      Buffer.from(kem.ct + vector.secretbox, 'hex').toString('base64'),
      Buffer.from(kem.seed, 'hex').toString('base64'),
      vector.purpose,
      Buffer.from(vector.contextUtf8).toString('base64'),
      Buffer.from(vector.plaintext, 'hex').toString('base64'),
      Buffer.from(kem.pk, 'hex').toString('base64'),
    ];
  }).map(vector => `listOf(${vector.map(value => JSON.stringify(value)).join(', ')})`).join(',\n');
  const crypto = join(dirname(moduleRoot), 'happier-crypto-worker/android/src/main');
  const vendor = join(repo, 'node_modules/@more-tech/react-native-libsodium/libsodium/build/libsodium-apple/macos');
  const sodium = [process.env.HAPPIER_NATIVE_TEST_LIBSODIUM_ROOT, vendor, '/opt/homebrew/opt/libsodium', '/usr/local/opt/libsodium']
    .find(path => path && existsSync(join(path, 'include/sodium/crypto_kem_xwing.h'))
      && existsSync(join(path, 'lib/libsodium.a')));
  assert.ok(sodium, 'host libsodium with X-Wing headers and static library is required for the real JNI fixture gate');
  const settings = spawnSync('java', ['-XshowSettings:properties', '-version'], { encoding: 'utf8' });
  const javaHome = settings.stderr.match(/java\.home\s*=\s*(.+)/)?.[1]?.trim();
  assert.ok(javaHome, 'existing JDK headers are required for the real JNI fixture gate');
  const work = mkdtempSync(join(tmpdir(), 'happier-content-jni-'));
  try {
    const library = join(work, process.platform === 'darwin' ? 'libhappiercryptoworker.dylib' : 'libhappiercryptoworker.so');
    execFileSync(process.platform === 'darwin' ? 'clang++' : 'g++', [
      process.platform === 'darwin' ? '-dynamiclib' : '-shared', '-fPIC', '-std=c++17',
      '-I', join(javaHome, 'include'), '-I', join(javaHome, 'include', process.platform === 'darwin' ? 'darwin' : 'linux'),
      '-I', join(sodium, 'include'), join(crypto, 'cpp/happier_crypto_worker.cpp'), join(sodium, 'lib/libsodium.a'), '-o', library,
    ], { stdio: 'pipe' });
    const rows = fixture.vectors.map(row => `Triple(${JSON.stringify(row.variant)}, ${JSON.stringify(row.ciphertextBase64)}, ${JSON.stringify(Buffer.from(row.serializedJson).toString('base64'))})`).join(',\n');
    const probe = join(work, 'ContentProbe.kt');
    writeFileSync(probe, `package dev.happier.cryptoworker
import java.util.Base64
fun main(args: Array<String>) {
  val key = ${JSON.stringify(fixture.keyBase64)}
  // Independent HMAC-SHA-512 and libsodium vector also exercised in Swift and Protocol.
  val selfEnvelope = Base64.getDecoder().decode("AQABAgMEBQYHCAkKCwwNDg8QERITFBUWF9GzDUD9MiyQXWFTBJk8UtRxKqIEmEahlSGk8mN9j3fwH6E8Qbv5OY1oYSErzY80vA==")
  val envelopes = listOf(selfEnvelope, selfEnvelope.dropLast(1).toByteArray(), byteArrayOf(2) + selfEnvelope.drop(1).toByteArray())
  val encodedEnvelopes = envelopes.map { Base64.getEncoder().encodeToString(it) }
  val selfMaterial = mapOf("selfWrappingKeyBase64" to "fasQCClpeVhSw8rXibFqpZCcmzclNCXlBqdJcsC3eeY=")
  check(HappierCryptoWorker.decryptDataKeyEnvelopeV1Batch(encodedEnvelopes, selfMaterial) ==
    listOf("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=", null, null)) { "native SELF batch disagreed with the fixed envelope vector" }
  check(HappierCryptoWorkerSessionCrypto.openSessionDataKey(encodedEnvelopes.first(), key) == null)
  check(HappierCryptoWorkerSessionCrypto.openSessionDataKey(encodedEnvelopes.first(), key, selfMaterial.getValue("selfWrappingKeyBase64")) ==
    "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=") { "notification facade failed to open the fixed SELF vector" }
  for (row in listOf(${otherRows})) {
    val (encoded, seed, wrongSeed, expected, purpose) = row
    val body = Base64.getDecoder().decode(encoded)
    val invalid = listOf(body.dropLast(1).toByteArray(), body + byteArrayOf(0), byteArrayOf(1) + body)
      .map { Base64.getEncoder().encodeToString(it) }
    val material = mapOf("otherRecipientSeedBase64" to seed, "otherPurpose" to purpose)
    check(HappierCryptoWorker.decryptOtherDataKeyEnvelopeV1Batch(listOf(encoded) + invalid, material) ==
      listOf(expected, null, null, null)) { "native OTHER fixed envelope vector failed" }
    for (wrong in listOf(mapOf("otherRecipientSeedBase64" to wrongSeed), mapOf("otherPurpose" to "artifact"))) {
      check(HappierCryptoWorker.decryptOtherDataKeyEnvelopeV1Batch(listOf(encoded), material + wrong) ==
        listOf(null)) { "OTHER opened with the wrong recipient or purpose" }
    }
  }
  for (row in listOf(${contextualRows})) {
    val (encoded, seed, purpose, context, expected) = row
    val material = mapOf("otherRecipientSeedBase64" to seed, "otherPurpose" to purpose,
      "otherRecipientPublicKeyBase64" to row[5])
    val plaintextBytes = Base64.getDecoder().decode(expected).size
    check(HappierCryptoWorker.openXWingBoxV1(encoded, material, context, plaintextBytes) == expected) {
      "native contextual X-Wing vector failed"
    }
    check(HappierCryptoWorker.openXWingBoxV1(encoded, material, "AA==", plaintextBytes) == null) {
      "X-Wing opened with the wrong context"
    }
    check(HappierCryptoWorker.openXWingBoxV1(encoded, material, context, plaintextBytes + 1) == null)
    check(HappierCryptoWorker.openXWingBoxV1(encoded,
      material + ("otherRecipientPublicKeyBase64" to "AA=="), context, plaintextBytes) == null)
  }
  for ((variant, ciphertext, expected64) in listOf(${rows})) {
    val opened = if (variant == "dataKey") HappierCryptoWorker.decryptAesGcmJsonBatch(listOf(mapOf("encryptedPayloadBase64" to ciphertext, "keyBase64" to key))).single()
      else HappierCryptoWorker.decryptSecretboxJsonBatch(listOf(mapOf("ciphertextBase64" to ciphertext, "keyBase64" to key))).single()
    val expected = String(Base64.getDecoder().decode(expected64), Charsets.UTF_8)
    check(opened == expected) { "shared native vector failed: $variant" }
    if (variant == "dataKey") {
      val notification = HappierCryptoWorkerSessionCrypto.decryptSessionPayload(ciphertext, key)
      val root = org.json.JSONObject(expected)
      val expectedNotification = if (root.opt("__happierSerializedJsonValueV1") == true) (root.opt("value") as org.json.JSONObject).toString() else expected
      check(notification == expectedNotification) { "notification dataKey facade failed" }
      check(HappierCryptoWorkerSessionCrypto.decryptMachinePayload(ciphertext, key) == expectedNotification)
    }
    val sealed = HappierCryptoWorker.encryptAesGcmContentBatch(listOf(mapOf("jsonBase64" to expected64, "keyBase64" to key, "nonceBase64" to Base64.getEncoder().encodeToString(ByteArray(12) { 9 })))).single()!!
    check(HappierCryptoWorker.decryptAesGcmJsonBatch(listOf(mapOf("encryptedPayloadBase64" to sealed, "keyBase64" to key))).single() == expected)
    val tampered = Base64.getDecoder().decode(sealed)
    tampered[tampered.lastIndex] = (tampered.last().toInt() xor 1).toByte()
    check(HappierCryptoWorker.decryptAesGcmJsonBatch(listOf(mapOf("encryptedPayloadBase64" to Base64.getEncoder().encodeToString(tampered), "keyBase64" to key))).single() == null)
  }
  for (frame in listOf(byteArrayOf(2), byteArrayOf(1, 1, 2, 3), byteArrayOf(0, -1))) {
    val nonce = ByteArray(12) { 7 }
    val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(javax.crypto.Cipher.ENCRYPT_MODE, javax.crypto.spec.SecretKeySpec(Base64.getDecoder().decode(key), "AES"), javax.crypto.spec.GCMParameterSpec(128, nonce))
    val bundle = byteArrayOf(1) + nonce + cipher.doFinal(frame)
    check(HappierCryptoWorker.openAesGcmContentBatch(listOf(mapOf("encryptedPayloadBase64" to Base64.getEncoder().encodeToString(bundle), "keyBase64" to key))).single()["status"] == "invalid_payload")
  }
  check(HappierCryptoWorkerContentCodec.encode("1".toByteArray())[0] == 0.toByte())
  check(HappierCryptoWorkerContentCodec.encode("repeated content ".repeat(200).toByteArray())[0] == 1.toByte())
  check(HappierCryptoWorkerContentCodec.decode(byteArrayOf(2)) == null)
  check(HappierCryptoWorkerContentCodec.decode(byteArrayOf(1, 1, 2, 3)) == null)
  val bounds = org.json.JSONObject(java.io.File(args[0]).readText())
  check((bounds.opt("maxDecodedBytes") as Number).toInt() == HappierCryptoWorkerContentCodec.maxDecodedBytes) { "native ceiling diverged from Protocol" }
  val boundVectors = bounds.optJSONArray("vectors")!!
  for (index in 0 until boundVectors.length()) {
    val vector = boundVectors.opt(index) as org.json.JSONObject
    val decoded = HappierCryptoWorkerContentCodec.decode(Base64.getDecoder().decode(vector.getString("frameBase64")))
    if (vector.getString("expectedStatus") == "authenticated") check(decoded?.size == (vector.opt("decodedBytes") as Number).toInt()) { "valid near-bound content rejected" }
    else check(decoded == null) { "gzip expanded beyond Protocol ingress ceiling" }
  }
  println("native content fixtures and byte AES round trips passed")
}`);
    const base64 = join(work, 'Base64.kt');
    writeFileSync(base64, 'package android.util\nobject Base64 { const val NO_WRAP = 2; fun decode(value: String, flags: Int) = java.util.Base64.getDecoder().decode(value); fun encodeToString(value: ByteArray, flags: Int) = java.util.Base64.getEncoder().encodeToString(value) }');
    const sources = ['HappierCryptoWorker.kt', 'HappierCryptoWorkerBase64.kt', 'HappierCryptoWorkerTypes.kt', 'HappierCryptoWorkerNative.kt', 'HappierCryptoWorkerSessionCrypto.kt'].map(name => join(crypto, 'java/dev/happier/cryptoworker', name));
    const orgJson = join(work, 'OrgJson.kt');
    writeFileSync(orgJson, jsonRuntimeStub);
    const classes = join(work, 'classes');
    execFileSync('java', ['-cp', toolchain.compilerJars.join(delimiter), 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler', '-classpath', toolchain.runtimeJars.join(delimiter), '-no-stdlib', '-d', classes, '-nowarn', ...sources, base64, orgJson, probe], { stdio: 'pipe' });
    assert.match(execFileSync('java', [`-Djava.library.path=${work}`, '-cp', [classes, ...toolchain.runtimeJars].join(delimiter), 'dev.happier.cryptoworker.ContentProbeKt', join(repo, 'packages/protocol/src/crypto/fixtures/contentInflateBoundsV1.json')], { encoding: 'utf8' }), /round trips passed/);
  } finally { rmSync(work, { recursive: true, force: true }); }
});
