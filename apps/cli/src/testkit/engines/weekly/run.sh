#!/usr/bin/env bash
set -euo pipefail

fixtures=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=$(cd "$fixtures/../../../../../.." && pwd -P)
out_args=("$@")
if [[ ${HSTACK_RUNNING:-} != worker || $PWD != "$root" || $(uname -sm) != 'Linux x86_64' ]]; then
    printf 'Run from the root of a Linux x86_64 hstack-exec worker checkout.\n' >&2
    exit 2
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/weekly-engines.XXXXXX")
cleanup() {
    chmod -R u+rwX "$work"
    python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$work"
}
trap cleanup EXIT
mkdir "$work/out" "$work/empty-home" "$work/etc"
python3 "$fixtures/judge.py" --select "${out_args[@]}" > "$work/cases"

score() {
    python3 "$fixtures/judge.py" --out "$work/out" "${out_args[@]}" "$@"
}

if ! sandbox=$(command -v bwrap); then
    # Some workers have no system Bubblewrap. Extract the distro package inside this run.
    if ! (cd "$work" && apt-get download bubblewrap && dpkg-deb -x ./bubblewrap_*.deb sandbox); then
        printf 'Bubblewrap is unavailable on this worker.\n' >&2
        score --runner-failed
        exit 1
    fi
    sandbox="$work/sandbox/usr/bin/bwrap"
fi
node=$(realpath "$(command -v node)")
installed=$(realpath "$root/node_modules/.installed")
vite_temp=$root/apps/cli/node_modules/.vite-temp
mkdir -p "$vite_temp" "$work/vite-temp"
printf 'fixture:x:%s:%s::/work/empty-home:/bin/bash\n' "$(id -u)" "$(id -g)" > "$work/etc/passwd"
printf '127.0.0.1 localhost\n::1 localhost\n' > "$work/etc/hosts"
printf 'hosts: files\n' > "$work/etc/nsswitch.conf"

box=("$sandbox" --die-with-parent --unshare-net --unshare-pid --clearenv
    --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64
    --ro-bind-try /etc/alternatives /etc/alternatives --ro-bind /etc/os-release /etc/os-release
    --ro-bind /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
    --proc /proc --dev /dev --tmpfs /tmp --tmpfs /home
    --ro-bind "$work/etc/passwd" /etc/passwd --ro-bind "$work/etc/hosts" /etc/hosts
    --ro-bind "$work/etc/nsswitch.conf" /etc/nsswitch.conf
    --ro-bind "$root" "$root" --ro-bind "$installed" "$installed"
    --bind "$work/vite-temp" "$vite_temp"
    --ro-bind "$node" /tools/node --bind "$work" /work --chdir "$root"
    --setenv HOME /work/empty-home --setenv TMPDIR /tmp --setenv PATH /tools:/usr/bin:/bin
    --setenv LANG C.UTF-8 --setenv TERM dumb
    --setenv VITEST_FS_MODULE_CACHE 0 --setenv HAPPIER_CLI_TEST_SKIP_BUILD 1)

# Require the kernel isolation and a listening model socket before acquiring the programs.
if ! "${box[@]}" /tools/node -e '
    const interfaces = Object.values(require("node:os").networkInterfaces()).flat();
    if (!interfaces.length || interfaces.some(address => !address.internal)) process.exit(1);
    require("node:net").createServer().listen(0, "127.0.0.1", function () { this.close(); });
'; then
    printf 'Cannot establish the loopback-only sandbox.\n' >&2
    score --runner-failed
    exit 1
fi

cache=$work/cache
if [[ -n ${HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR:-} ]]; then
    cache=$(dirname "$(dirname "$HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR")")/weekly-engines
fi
started=$SECONDS
declare -A acquired=()
while IFS=/ read -r kind _; do
    if [[ -v 'acquired[$kind]' ]]; then continue; fi
    acquired[$kind]=0
    if [[ $kind == omp ]] && ! bash "$fixtures/install.sh" "$fixtures" "$work" "$cache" bun; then
        printf 'UNAVAILABLE %s | pinned Bun installation failed\n' "$kind" >&2
        continue
    fi
    if bash "$fixtures/install.sh" "$fixtures" "$work" "$cache" "$kind"; then
        acquired[$kind]=1
    else
        printf 'UNAVAILABLE %s | pinned installation failed\n' "$kind" >&2
    fi
done < "$work/cases"

{
    while read -r kind launcher path; do
        [[ $kind != '#' && ${acquired[$kind]:-0} == 1 ]] || continue
        if [[ ! -r $work/tools/$kind/$path || ( $launcher == exec && ! -x $work/tools/$kind/$path ) ]]; then
            printf 'UNAVAILABLE %s | pinned program entry point missing\n' "$kind" >&2
            continue
        fi
        printf '%s %s /work/tools/%s/%s\n' "$kind" "$launcher" "$kind" "$path"
    done < "$fixtures/programs.txt"
} | python3 -c '
import json, sys
launchers = {"node": ["/tools/node"], "bun": ["/work/tools/bun/node_modules/@oven/bun-linux-x64/bin/bun"], "exec": []}
commands = {}
for line in sys.stdin:
    name, launcher, path = line.split()
    commands[name] = [*launchers[launcher], path]
json.dump(commands, sys.stdout)
' > "$work/programs.json"

size=$(du -sk "$work/tools" | cut -f1)
cgroup=$(awk -F: '$1 == "0" {print $3}' /proc/self/cgroup)
memory_peak=/sys/fs/cgroup$cgroup/memory.peak
printf 'Vendor installation: %s KiB, %s seconds (including cache extraction)\n' "$size" "$((SECONDS - started))"
printf 'Worker checkout: %s\n' "$root"
started=$SECONDS
status=0
"${box[@]}" /tools/node "$fixtures/run-vitest.mjs" || status=$?
printf 'Probe wall time: %s seconds\n' "$((SECONDS - started))"
if [[ -r $memory_peak ]]; then
    printf 'Worker scope peak memory: %s bytes\n' "$(< "$memory_peak")"
fi
if [[ $status != 0 ]]; then
    printf 'Probe runner exited %s\n' "$status" >&2
    score --runner-failed
else
    score
fi
