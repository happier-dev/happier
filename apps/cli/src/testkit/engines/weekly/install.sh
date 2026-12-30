#!/usr/bin/env bash
# Install only version-pinned fixtures. Vendor code is first run inside Bubblewrap.
set -euo pipefail

fixtures=$1
work=$2
cache=$3
kind=$4
dest=$work/tools/$kind
mkdir -p "$dest" "$work/install-home" "$cache"
scratch=$(mktemp -d "$work/install.XXXXXX")
clean() { python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$scratch"; }
trap clean EXIT

if [[ -f $fixtures/programs/$kind/package-lock.json ]]; then
    lock=$fixtures/programs/$kind/package-lock.json
    install_key=$(sha256sum "$lock" | cut -d' ' -f1)
    acquire() {
        cp "$fixtures/programs/$kind/"package*.json "$dest/"
        (
            cd "$dest"
            env -i HOME="$work/install-home" PATH="$PATH"                 npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org
        )
    }
else
    read -r name version url install_key format member < <(awk -v k="$kind" '$1 == k {print}' "$fixtures/downloads.txt")
    acquire() {
        curl -q --fail --silent --show-error --location "$url" --output "$scratch/download" &&
            printf '%s  %s\n' "$install_key" "$scratch/download" | sha256sum --check --status || return 1
        case "$format" in
            file) install -m 755 "$scratch/download" "$dest/$kind" ;;
            tar) tar -xOf "$scratch/download" "$member" > "$dest/$kind" && chmod +x "$dest/$kind" ;;
            *) return 1 ;;
        esac
    }
fi

# One archive per fixture lets the worker reclaim an installation without leaving half its files.
archive=$cache/$kind-$install_key.tar.gz
if [[ -s $archive ]] && tar -xzf "$archive" -C "$dest"; then
    printf 'CACHE %s hit\n' "$kind"
    exit 0
fi
printf 'CACHE %s miss\n' "$kind"
acquire
cache_candidate=$(mktemp "$cache/.weekly.XXXXXX")
if tar -czf "$cache_candidate" -C "$dest" .; then
    mv -f "$cache_candidate" "$archive"
else
    unlink "$cache_candidate"
    printf 'Could not cache %s; using the run-local installation\n' "$kind" >&2
fi
