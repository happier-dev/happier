# Waiting and watchers (moved from .claude/CLAUDE.md "Claude usage economy")

- Prefer the delegated run’s own completion notification or interruptible wait. If an event has no completion path, use one bounded watcher, check the owning run when notified and stop the watcher at handoff. Recover an interrupted run through its existing continuation mechanism when available. If a replacement is necessary, include only remaining work and applicable evidence.
