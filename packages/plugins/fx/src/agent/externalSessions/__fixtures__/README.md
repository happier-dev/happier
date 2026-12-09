# FX conversation fixture provenance

## Installed FX 0.0.19

The [stable vendor CLI](https://github.com/vercel-labs/fx/releases/tag/v0.0.19)
wrote these journals in an isolated profile using `fx ask --json` against a
local model fixture. `--resume last` appended the second turn to the exact
initial bytes. `fx-0.0.19-tool.jsonl` captures a separate turn that reads a
fixture file and stores the result in `blobs/<sha256>`. The result bytes are
preserved in `fx-0.0.19-tool-result.txt`. Prompts and local paths were sanitized
before resealing the affected CRC-32C frames. The native commit markers, event
order and result references are preserved.

## Source-derived FX 0.0.14

Sanitized source-derived v0.0.14 fixture, not an installed-CLI capture. Exact
vendor tag commit: `vercel-labs/fx@1a070af32cdfaf8cd0da6de3dc7f053302828b17`.

- `src/core/session/session_codec.zig:301–360`: schema-4 `session.json` metadata.
- `src/core/session/session_event.zig:24–193,440–500`: conversation frame
  versions 1–3, JSON union encoding, native `seq` and timestamps.
- `src/core/session/session_log.zig:2040–2110,2380–2620`: completed-turn replay,
  steering, interrupted turns and checkpoints. An unfinished tail is not a
  committed turn. Steering retains its assistant prefix.
- `src/acp/sessions.zig:1713–1805,1880–2035`: ACP discovery emits the same native
  session id; history replay visits complete archived turns. Context checkpoints
  change model context but do not erase archived user-visible history; their
  summaries are not emitted as user/assistant messages.
- `src/core/session/result_store.zig:640–660,698–750` and
  `session_child_store.zig:350–362`: result handles name files in `tool-results`.
- Image fixtures characterized 2026-10-27 from the same pinned commit:
  `session_event.zig:47–68` and `shared/types.zig:1393–1405` define user snapshots;
  `session_codec.zig:2663–2682` writes the nonempty image-pack fixture
  `fx-v0.0.14-tool-images.json`, and `result_store.zig:257–288` authenticates
  its raw JSON bytes by the content-digest suffix in the image handle. The tiny
  PNG is the vendor's `images/image_data.zig:559–564` validation vector.
  `source_ref` and the original attachment `path` are opaque context, never
  authority to read another path. The fixture pack's trailing newline is removed
  by the test to match the vendor writer's exact array serialization.

Only prose, identifiers, timestamps and paths were replaced in these legacy
fixtures. Schema-3 metadata and event logs remain a distinct dialect from the
schema-4 conversation frames covered here.
