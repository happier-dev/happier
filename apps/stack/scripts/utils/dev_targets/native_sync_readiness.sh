# The same rules as SYNC_READINESS_RULES in mutagen_runtime.mjs; mutagen_runtime.test.mjs compares the two.
classify_clean_mutagen_readiness() {
  if [ "$sync_fact_scanProblems" = 1 ]; then
    sync_readiness=rescan
    return
  fi
  if [ "$sync_fact_transitionProblems" = 1 ]; then
    sync_readiness=rescan
    return
  fi
  if [ "$sync_fact_cyclesValid" = 0 ]; then
    sync_readiness=synchronizing
    return
  fi
  if [ "$sync_fact_watching" = 1 ] && [ "$sync_fact_noWatch" = 1 ] && [ "$sync_fact_completed" = 0 ]; then
    sync_readiness=needs-flush
    return
  fi
  if [ "$sync_fact_scanned" = 0 ]; then
    sync_readiness=synchronizing
    return
  fi
  if [ "$sync_fact_completed" = 0 ]; then
    sync_readiness=synchronizing
    return
  fi
  sync_readiness=ready
}
