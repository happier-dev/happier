# Descriptor-Only Plugin Example

This is a maintained conformance/reference package. It is not an ordinary authoring template:
start a new plugin with `hdev plugins create` and declare ordinary contributions through
`definePlugin(...)`; the canonical author build projects its cold manifest.

The cold `.happier-plugin/plugin.json` manifest defines typed settings and two
**host-rendered declarative** surfaces. The host renders both directly from the manifest.

## What the two declarative views show

- **Settings → `settings-form`** — the settings context: a titled `group`, `markdown`
  guidance, `field` controls bound to declared settings (`toggle`, `select`) and a toned
  `status` readout.
- **`appPage` / app → `preview-list`** — the app context: a `list` of `section`s and
  `item` rows with icons, subtitles and details, a key/value `metadata` block, and examples
  of the `empty`, `loading` and `error` collection states.

The host maps tone and state onto the active theme and exposes them to assistive technology.
An `error` state has an alert role, a `loading` state exposes a busy state, and a toned row
announces its tone.

## Try it

Install the directory, then:

1. Open plugin settings and try the toggle and select controls.
2. Open the plugin's app page to see the static preview rows, collection states and metadata.
