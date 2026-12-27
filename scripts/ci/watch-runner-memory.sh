# Source in the GitHub Actions step that owns the test process.
(
  while :; do
    free -m | awk 'NR==2{printf "[memory] %d MB available, ", $7} NR==3{print $3 " MB swapped"}'
    ps -eo rss=,etimes=,comm= --sort=-rss | sed -n '1,3p'
    sleep 20 >/dev/null 2>&1
  done
) &
runner_memory_watch_pid=$!
trap 'kill "$runner_memory_watch_pid" 2>/dev/null || true' EXIT
