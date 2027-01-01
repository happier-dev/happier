#!/usr/bin/env bash
set -euo pipefail

minisign_version="2.0.1"

os="$(uname -s | tr '[:upper:]' '[:lower:]')"
arch="$(uname -m | tr '[:upper:]' '[:lower:]')"

# Version 1 and earlier cannot write or check a .minisig2 file.
present_version="$(minisign -v 2>/dev/null || true)"
if [[ "${present_version}" =~ ^minisign\ ([0-9]+)\. ]] && (( BASH_REMATCH[1] >= 2 )); then
  echo "minisign already present: $(command -v minisign)" >&2
  exit 0
fi

tmp_root="${RUNNER_TEMP:-}"
if [[ -z "${tmp_root}" ]]; then
  tmp_root="$(mktemp -d 2>/dev/null || mktemp -d -t happier-minisign)"
fi

asset=""
expected_sha=""

case "${os}" in
  linux)
    asset="minisign-${minisign_version}-linux.tar.gz"
    expected_sha="a6e6f0eb5affcd13b730fcd04acc0537c9260ef03eee0b510af2c35255c4273d"
    ;;
  darwin)
    asset="minisign-${minisign_version}-macos.zip"
    expected_sha="ee31659a00637be255009ebfe056a3cd99d7fce08bc4e48dfdabf7e89c95aea6"
    ;;
  msys*|mingw*|cygwin*)
    # Only used if someone runs this composite action on Windows.
    asset="minisign-${minisign_version}-win64.zip"
    expected_sha="c96dba875b7b8ad9c0e5f1341182ee1854f03f8b0315dfd7faa39a9770297bf9"
    ;;
  *)
    echo "Unsupported OS for minisign bootstrap: ${os} (arch=${arch})" >&2
    exit 1
    ;;
esac

work_dir="${tmp_root}/happier-minisign-${minisign_version}"
mkdir -p "${work_dir}"
url_base="https://github.com/jedisct1/minisign/releases/download/${minisign_version}"
archive_path="${work_dir}/${asset}"
curl -fsSL \
  --retry 4 \
  --retry-delay 2 \
  --retry-all-errors \
  --connect-timeout 30 \
  --max-time 300 \
  "${url_base}/${asset}" \
  -o "${archive_path}"

actual_sha=""
if command -v sha256sum >/dev/null 2>&1; then
  actual_sha="$(sha256sum "${archive_path}" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  actual_sha="$(shasum -a 256 "${archive_path}" | awk '{print $1}')"
else
  echo "Neither sha256sum nor shasum is available to verify minisign bootstrap." >&2
  exit 1
fi
actual_sha="${actual_sha//$'\r'/}"
actual_sha="${actual_sha#\\}"

if [[ "${actual_sha}" != "${expected_sha}" ]]; then
  echo "minisign bootstrap checksum mismatch (expected ${expected_sha}, got ${actual_sha})." >&2
  exit 1
fi

extract_dir="${work_dir}/extract"
mkdir -p "${extract_dir}"

case "${asset}" in
  *.tar.gz)
    tar -xzf "${archive_path}" -C "${extract_dir}"
    ;;
  *.zip)
    # Windows runner images ship Git Bash without unzip; Windows' own bsdtar
    # (System32\tar.exe) reads zip archives.
    windows_tar=""
    if [[ -n "${SYSTEMROOT:-}" ]]; then
      windows_tar="${SYSTEMROOT}/System32/tar.exe"
      if command -v cygpath >/dev/null 2>&1; then
        windows_tar="$(cygpath -u "${windows_tar}")"
      fi
    fi
    if command -v unzip >/dev/null 2>&1; then
      unzip -q "${archive_path}" -d "${extract_dir}"
    elif [[ "${os}" == msys* || "${os}" == mingw* || "${os}" == cygwin* ]] && [[ -n "${windows_tar}" && -x "${windows_tar}" ]]; then
      "${windows_tar}" -xf "${archive_path}" -C "${extract_dir}"
    else
      echo "unzip is required to extract ${asset} but was not found." >&2
      exit 1
    fi
    ;;
  *)
    echo "Unexpected minisign asset type: ${asset}" >&2
    exit 1
    ;;
esac

bin_path=""
if [[ "${os}" == "linux" ]]; then
  linux_arch=""
  case "${arch}" in
    x86_64|amd64)
      linux_arch="x86_64"
      ;;
    aarch64|arm64)
      linux_arch="aarch64"
      ;;
  esac
  if [[ -n "${linux_arch}" ]]; then
    candidate="${extract_dir}/minisign-linux/${linux_arch}/minisign"
    if [[ -f "${candidate}" ]]; then
      bin_path="${candidate}"
    fi
  fi
fi
if [[ -z "${bin_path}" && ( "${os}" == msys* || "${os}" == mingw* || "${os}" == cygwin* ) ]]; then
  windows_arch=""
  case "${arch}" in
    x86_64|amd64)
      windows_arch="x86_64"
      ;;
    aarch64|arm64)
      windows_arch="aarch64"
      ;;
  esac
  if [[ -n "${windows_arch}" ]]; then
    candidate="${extract_dir}/minisign-win64/${windows_arch}/minisign.exe"
    if [[ -f "${candidate}" ]]; then
      bin_path="${candidate}"
    fi
  fi
fi
if [[ -z "${bin_path}" ]]; then
  bin_path="$(find "${extract_dir}" -type f \( -name minisign -o -name minisign.exe \) 2>/dev/null | head -n 1 || true)"
fi
if [[ -z "${bin_path}" ]]; then
  echo "Failed to locate minisign binary in bootstrap archive." >&2
  exit 1
fi
chmod +x "${bin_path}" || true

bin_dir="$(dirname "${bin_path}")"
echo "Bootstrapped minisign: ${bin_path}" >&2

if [[ -n "${GITHUB_PATH:-}" ]]; then
  echo "${bin_dir}" >> "${GITHUB_PATH}"
else
  echo "${bin_dir}"
fi
