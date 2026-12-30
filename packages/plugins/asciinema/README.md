# Asciinema viewer for Happier

Asciinema is included and enabled by default in Happier 0.3 development. A
`.cast` file in Session Files or a Project's Files opens in **Asciinema**. Choose
**Default** in the viewer chooser to use the built-in view, or disable
Asciinema in **Settings → Plugins**.

The hosted-web player uses the packaged `asciinema-player` dependency and its
stylesheet, with no CDN. Recordings stay data: the plugin never runs recorded
commands. It supports asciicast v2 and v3 and reads one revision-bound snapshot
through the public host API, up to the host's 10,000,000-byte ceiling.
Malformed or oversized files show an explanation; Reload retries an unavailable
or changed file. Playback requires the host's DOM-capable hosted-web renderer.
If that renderer is unavailable, choose **Default**.

Player controls, terminal rendering and responsive sizing come from upstream.
See the [upstream player API](https://docs.asciinema.org/manual/player/api/).

In a Happier checkout, run `pnpm --filter @happier-dev/plugins-asciinema build`
to build the bundled plugin and its hosted-web player.
