# Voice realtime bridge

A private Node 24 workspace package for hosted Voice in 0.3 development.
Build it with `pnpm --filter @happier-dev/voice-realtime-bridge run build` and
start it with `pnpm --filter @happier-dev/voice-realtime-bridge start`. The
`voice-realtime-bridge` container uses the same server entrypoint. See the
[deployment environment reference](../../apps/docs/content/docs/self-hosting/env.mdx)
for the required secrets, provider settings and defaults.

- `GET /healthz` returns `200 {"ok":true}` without authentication.
- `/v1/realtime` accepts a bearer token in the Authorization header. Browser
  clients offer the `realtime` and `openai-insecure-api-key.<lease-token>`
  subprotocols. The response negotiates `realtime`. Either transport passes the
  lease token to the same verifier.
- A verified token carries `leaseId`, a Unix-seconds `exp`, `personaId`, and
  `purpose`. Older tokens default to Clara and conversation. Home admits one
  active socket per lease across replicas and returns 409 to a concurrent claim.
  A connection with the token of a call this replica still holds takes that call
  over: the old socket ends with code 4001 and its seconds are settled first.
  With every report the bridge pings the App. When nothing at all has arrived
  since the previous report, it drops the socket. A call counts until it ends, so
  a lost connection counts for at most 30 more seconds. Once Home records a disconnect, reconnect
  with the same token within 30 seconds and before its original deadline. Reconnect uses the remaining grant and
  cumulative provider budgets and gets a new fenced socket ID. Replayed text uses
  the WebSocket payload and context byte limits. The context window drops the
  oldest complete exchanges as needed.
- Enable Home's dedicated callback listener with `VOICE_BRIDGE_INTERNAL_PORT`
  and optionally `VOICE_BRIDGE_INTERNAL_HOST` (default `127.0.0.1`). Set
  `VOICE_BRIDGE_SERVER_INTERNAL_URL` to that listener's HTTP(S) base URL, reachable
  through the private network when the services run in separate containers. Keep
  this port off public ingress; callback routes are absent from Home's public API. Set the same
  `VOICE_BRIDGE_INTERNAL_SECRET` on both processes. The bridge claims before
  opening the socket, reports connected seconds every 15 seconds, and reports
  final duration on disconnect or expiry. Home persists reports and handles
  settlement after a normal close or the original deadline. After 75 seconds
  without a heartbeat, Home fences the abandoned claim and opens its 30-second
  reconnect window. Home sweeps every heartbeat interval and settles the last
  durable usage after the reconnect window or original expiry. The bridge emits
  `error.error.code = voice_lease_expired` and closes with code 4001 at the
  earlier of token expiry and exhausted connected time.
- The socket carries 24 kHz mono PCM16 to speech recognition. The Hosted
  reasoning model receives the transcript, shared context, and supported pictures.
  A conversation item containing raw audio receives `voice_audio_input_unavailable`.
  Tools execute on the client. The bridge forwards the tool definitions supplied
  by the existing client and waits for every result in a tool batch before
  generating the next reply.
- A dictation lease accepts audio, commit, and clear. Its commit flushes the
  recognition stream and emits a final transcript, including an empty transcript
  for silence. Ship matching Home and bridge builds for dictation support.
- Home's authenticated `GET /v1/voice/balance` projects spendable monthly and
  pack seconds after reservations. Conversation charges one second per second.
  Dictation charges half the attested seconds, rounded up, from the same bucket.
  Home checks day caps and concurrency when starting a session.

Configure `HAPPIER_VOICE_PACKS__CONFIG` on Home to offer one-time Polar packs
through the hosted web app. Home uses `POLAR_ACCESS_TOKEN`,
`POLAR_WEBHOOK_SECRET`, and `POLAR_SERVER` to reconcile paid orders, refunds,
and chargebacks by order ID. Voice uses the monthly allowance before spending Pack credits. Existing Pack
credits remain spendable during scheduled cancellation and after a clean plan
lapse (including retention grace), and pause while payment is overdue
(`past_due`) without forfeiting unused credit. Without configured offers, the
balance reports `canPurchaseTopUp: false`.

## Wiring and troubleshooting

- **Use `wss://` behind TLS for HTTPS clients.** Set `VOICE_BRIDGE_WS_URL` to a
  `wss://.../v1/realtime` URL whenever the web app loads over HTTPS; browsers
  block mixed-content `ws://` upgrades. Plain `ws://127.0.0.1:<port>/v1/realtime`
  works only on loopback or plain-HTTP development origins.
- **`503 misconfigured` on lease mint:** Home fails closed on `POST /v1/voice/token`
  until `VOICE_BRIDGE_INTERNAL_PORT` is set and bound. Check Home startup logs
  for bind failures.
- **`404` on lease claim/heartbeat/close:** `VOICE_BRIDGE_SERVER_INTERNAL_URL`
  must point to Home's private `VOICE_BRIDGE_INTERNAL_PORT` listener, never
  Home's public API port (internal lease routes are not registered on public
  listeners).
- **`502` on signed WebSocket upgrade behind a proxy:** Verify `GET /healthz`
  returns `200 {"ok":true}` on both the raw bridge port and the TLS reverse
  proxy, and confirm an unauthenticated upgrade to `/v1/realtime` returns `401`.
- **`429 too_many_sessions` on sequential conversation → dictation:** With
  `VOICE_MAX_CONCURRENT_SESSIONS=1`, wait for the prior lease to close/settle
  (`/v1/voice/session/complete`) before minting a new lease on the same account.
- **Measuring interruption (barge-in) latency:** Separate bridge cancel time
  (`response.cancel` or speech-start event → `output_audio_buffer.cleared`,
  typically a few milliseconds) from upstream STT speech-onset detection and the
  client's speakerphone echo-confirmation gate when diagnosing total perceived
  interruption time.

## Limits

Each environment override is a positive integer. Rate limits allow bursts of two
seconds. The replica admits at most the configured number of open and pending
connections. A slow client is disconnected if the next frame would exceed its
send buffer budget.

| Environment variable | Default | Applies to |
| --- | ---: | --- |
| `VOICE_BRIDGE_MAX_PAYLOAD_BYTES` | 262144 | WebSocket message size |
| `VOICE_BRIDGE_MAX_CONTEXT_BYTES` | 262144 | Combined serialized instructions, tools, messages and tool results used for provider requests |
| `VOICE_BRIDGE_MAX_AUDIO_BYTES_PER_SECOND` | 98304 | Decoded PCM ingress |
| `VOICE_BRIDGE_MAX_BUFFERED_AUDIO_BYTES` | 5760000 | Speech-recognition send backlog or PCM in one uncommitted input turn |
| `VOICE_BRIDGE_MAX_MESSAGES_PER_SECOND` | 60 | Inbound data messages except text-only conversation items |
| `VOICE_BRIDGE_MAX_LLM_OUTPUT_TOKENS` | 1024 | OpenAI-compatible `max_tokens` |
| `VOICE_BRIDGE_MAX_TTS_CHARS_PER_TURN` | Unset | Optional UTF-16 code unit budget for each turn. Reaching it ends the reply as incomplete. |
| `VOICE_BRIDGE_MAX_CONCURRENT_SESSIONS` | 200 | Connections and pending admissions per replica |
| `VOICE_BRIDGE_MAX_SOCKET_BUFFERED_BYTES` | 2097152 | Outbound WebSocket queue per client |

Speech is sent to the synthesis provider in batches of at most 4,000 UTF-16
code units. When the model reaches its output token limit, the reply is marked
incomplete and includes any speech already synthesized. Partial tools are discarded.

Each committed user turn and complete tool-result batch admits at most one
assistant response. Repeated `response.create` events consume the same turn;
they do not start extra provider requests. The bridge retains the first result
for each call in a pending tool batch. Before the bridge calls the provider, it
drops older complete turns, including their tool calls and results, until the
retained history fits the configured output-token allowance and the full prompt
fits the remaining lease budget. It estimates prompt tokens from the serialized
messages and tool definitions. The independent byte cap bounds memory.
Oversized user content or tool output stops with `voice_user_message_limit` or
`voice_tool_result_limit`.

## Provider budgets and endpoints

The signed lease bounds conversation time. Set
`VOICE_BRIDGE_MAX_PROVIDER_TOKENS_PER_LEASE` to also bound cumulative input and
output tokens. The bridge requests streaming usage and deducts cumulative usage
and estimated prompt tokens from the configured budget before authorizing
output. It stops with `voice_provider_token_limit` on exhaustion. Cached input
tokens are included once, in the input total.

Set `VOICE_BRIDGE_MAX_PROVIDER_DOLLARS_PER_LEASE` to enable a dollar ceiling.
There are no price defaults. All five nonnegative rates are required:

- `VOICE_BRIDGE_LLM_INPUT_DOLLARS_PER_MILLION_TOKENS`
- `VOICE_BRIDGE_LLM_OUTPUT_DOLLARS_PER_MILLION_TOKENS`
- `VOICE_BRIDGE_LLM_CACHED_INPUT_DOLLARS_PER_MILLION_TOKENS`
- `VOICE_BRIDGE_STT_DOLLARS_PER_MINUTE`
- `VOICE_BRIDGE_TTS_DOLLARS_PER_MILLION_CHARACTERS`

The operator supplies rates for the selected models and provider contracts.
Recognition counts submitted 24 kHz mono PCM16 bytes (48000 bytes per second);
speech counts submitted UTF-16 code units. Usage reports carry cumulative raw
input, output, and cached tokens, recognition bytes, and synthesis characters
separately from connected seconds. An exhausted dollar budget stops with
`voice_provider_dollar_limit`. Unexpectedly missing or invalid LLM usage stops
with `voice_provider_usage_unavailable` when a budget is active. A provider
request that fails ends only that reply. The bridge budgets its estimated prompt
and authorized output, and the call continues.

Speaking over the assistant or cancelling a reply aborts the upstream request
and clears playback. The same socket can serve the next turn. If the provider
omits final usage on an interrupted turn, the bridge budgets the estimated
prompt and authorized output separately from provider-reported usage. A Home
that returns usage in the lease claim preserves these counters across reconnects.
Older Homes start a new meter on each socket.

The estimated prompt can differ from provider-reported tokens, so the final
request can cross the threshold. Provider minimum charges, model-specific
credits, taxes, and usage lost in an abrupt bridge crash require separate invoice
reconciliation.

## Custom provider endpoints

Self-hosters may set `VOICE_BRIDGE_LLM_BASE_URL` for an OpenAI-compatible base
(the bridge appends `/chat/completions`) and `VOICE_BRIDGE_TTS_BASE_URL` for
OpenAI speech (appends `/audio/speech`). Use `VOICE_BRIDGE_STT_URL` for the full
Deepgram-compatible WebSocket URL and `VOICE_BRIDGE_TTS_URL` for the full Cartesia
WebSocket URL. HTTP(S) bases and WS(S) endpoints are validated at startup and
cannot contain embedded credentials or fragments; HTTP bases also reject query
parameters. Only operator environment configuration selects these destinations;
clients cannot override them in session updates. Credentials remain in request
headers, and HTTP redirects are refused.

Set `VOICE_GLOBAL_MAX_MINUTES_PER_DAY` on Home to cap new grants across all
accounts. It counts completed usage and unsettled reservations from the current
UTC day. The default `0` disables the global cap.

## Run the benchmark

From the repository root, run the deterministic corpus with local fixtures.

```bash
node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs packages/voice-realtime-bridge/src/benchmark/runBenchmark.ts
```

For a live run, record the prompts in [corpus.ts](src/benchmark/corpus.ts) as
`01.wav` through `20.wav`, in mono PCM16 at 16 or 24 kHz. Trim each clip at the
end of speech. The CLI uses these files to measure speech accuracy and replays
them at microphone speed. Supply the selected provider keys in the environment.

```bash
node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs packages/voice-realtime-bridge/src/benchmark/runBenchmark.ts --live --wav-dir /path/to/recordings > /tmp/voice-live.json
```

The benchmark uses the bridge's provider configuration and defaults to
Deepgram, native Gemini Flash-Lite, and Cartesia. The default route requires
`DEEPGRAM_API_KEY`, `GEMINI_API_KEY`, and `CARTESIA_API_KEY`. Use
`--llm openai` or `--tts openai` to override the corresponding provider
and supply `OPENAI_API_KEY`. `--concurrency 10` runs ten
simultaneous loopback scenarios on the same host process. `--rounds N` repeats
the corpus. Network shaping is applied outside the CLI to the loopback path
before the mobile-profile run.

The report includes end-of-speech to first PCM arrival and stage percentiles,
time to client playback-clear notification, simulated tool round-trips, WER
by language, exact identifier hits, and provider usage counters. The tool
cases reply with fixture results. The integrated spike needs a separate replay
with real Happier session tools and approval. The deterministic run validates
the harness and its timing boundaries.

Pass `--cpu-bandwidth-usd-hour` with the host's amortized rate to see a provider
cost estimate when the configured model has a known price. Supply the selected
speech routes' rates in `VOICE_BRIDGE_STT_DOLLARS_PER_MINUTE` and
`VOICE_BRIDGE_TTS_DOLLARS_PER_MILLION_CHARACTERS`. The model estimate
uses the product's model price catalog and the final reported usage of each
completed model request. Requests without final usage are omitted from this
estimate. Once the live run's actual expenses are available, put total
USD by category in an invoice JSON object with `stt`, `llm`, `tts`, and
`cpuBandwidth` keys. Reconcile the saved report offline.

```bash
node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs packages/voice-realtime-bridge/src/benchmark/runBenchmark.ts --report-json /tmp/voice-live.json --invoice-json /path/to/voice-invoice.json
```

The live stop gates are 1,500 ms p95 first audio on the mobile profile and
$0.03 per connected minute, with a 250 ms p95 interruption target. The CLI
reports the cost gate as unverified until the invoice is reconciled. The
vendor contracts used for this spike are [Deepgram live Nova-3](https://developers.deepgram.com/docs/nova-3-language-prompting),
[AssemblyAI streaming](https://www.assemblyai.com/docs/streaming/api-spec/streaming-websocket),
[OpenAI speech](https://developers.openai.com/api/reference/python/resources/audio/subresources/speech/methods/create),
[Cartesia TTS WebSocket](https://docs.cartesia.ai/api-reference/tts/websocket),
and [Kokoro-FastAPI PCM](https://github.com/remsky/Kokoro-FastAPI/blob/master/examples/stream_tts_playback.py).
