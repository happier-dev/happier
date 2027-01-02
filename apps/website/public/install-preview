#!/usr/bin/env bash
set -euo pipefail

CHANNEL="${HAPPIER_CHANNEL:-preview}"
PRODUCT="${HAPPIER_PRODUCT:-cli}"
BIN_DIR="${HAPPIER_BIN_DIR:-$HOME/.local/bin}"
WITH_DAEMON="${HAPPIER_WITH_DAEMON-}"
WITH_DAEMON_EXPLICIT=0
if [[ -n "${HAPPIER_WITH_DAEMON+x}" ]]; then
  WITH_DAEMON_EXPLICIT=1
fi
NO_PATH_UPDATE="${HAPPIER_NO_PATH_UPDATE:-0}"
NONINTERACTIVE="${HAPPIER_NONINTERACTIVE:-0}"
ACTION="${HAPPIER_INSTALLER_ACTION:-install}" # install|reinstall|version|check|uninstall|restart|payload-reversion
INSTALL_VERSION="${HAPPIER_INSTALL_VERSION:-}"
RUN_ACTION="${HAPPIER_INSTALLER_RUN_ACTION:-}"
SETUP_RELAY_SHORTCUT="0"
DEBUG_MODE="${HAPPIER_INSTALLER_DEBUG:-0}"
VERBOSE_MODE="${HAPPIER_INSTALLER_VERBOSE:-0}"
PURGE_INSTALL_DIR="${HAPPIER_INSTALLER_PURGE:-0}"
GITHUB_REPO="${HAPPIER_GITHUB_REPO:-happier-dev/happier}"
GITHUB_TOKEN="${HAPPIER_GITHUB_TOKEN:-${GITHUB_TOKEN:-}}"
RELEASE_ASSETS_DIR="${HAPPIER_RELEASE_ASSETS_DIR:-}"
DEFAULT_MINISIGN_PUBKEY="$(cat <<'EOF'
untrusted comment: minisign public key 91AE28177BF6E43C
RWQ85PZ7FyiukYbL3qv/bKnwgbT68wLVzotapeMFIb8n+c7pBQ7U8W2t
EOF
)"
DEFAULT_MINISIGN2_PUBKEY="$(cat <<'EOF'
untrusted comment: minisign2 public key AEB46387DB035D2F
U0wvXQPbh2O0rrkUVSBaLdQ50wXvr3Gf9noLcQY4dg3YpV2lyN+gCj6h
EOF
)"
MINISIGN_PUBKEY="${HAPPIER_MINISIGN_PUBKEY:-${DEFAULT_MINISIGN_PUBKEY}}"
MINISIGN_PUBKEY_URL="${HAPPIER_MINISIGN_PUBKEY_URL:-https://happier.dev/happier-release.pub}"
MINISIGN_BIN="minisign"
SIGNATURE_EXTENSION="minisig"

INSTALLER_COLOR_MODE="${HAPPIER_INSTALLER_COLOR:-auto}" # auto|always|never

supports_color() {
  if [[ "${INSTALLER_COLOR_MODE}" == "never" ]]; then
    return 1
  fi
  if [[ -n "${NO_COLOR:-}" ]]; then
    return 1
  fi
  if [[ "${INSTALLER_COLOR_MODE}" == "always" ]]; then
    return 0
  fi
  [[ -t 1 ]] && [[ "${TERM:-}" != "dumb" ]]
}

if supports_color; then
  COLOR_RESET=$'\033[0m'
  COLOR_BOLD=$'\033[1m'
  COLOR_DIM=$'\033[2m'
  COLOR_GREEN=$'\033[32m'
  COLOR_YELLOW=$'\033[33m'
  COLOR_RED=$'\033[31m'
  if [[ "${COLORTERM:-}" == "truecolor" || "${COLORTERM:-}" == "24bit" ]]; then
    COLOR_GOLD=$'\033[38;2;214;162;74m'
  else
    COLOR_GOLD=$'\033[38;5;179m'
  fi
  COLOR_ART_YELLOW=$'\033[93m'
  COLOR_ART_RED=$'\033[91m'
  COLOR_ART_MAGENTA=$'\033[95m'
  COLOR_ART_CYAN=$'\033[96m'
  COLOR_ART_BLUE=$'\033[94m'
else
  COLOR_RESET=""
  COLOR_BOLD=""
  COLOR_DIM=""
  COLOR_GREEN=""
  COLOR_YELLOW=""
  COLOR_RED=""
  COLOR_GOLD=""
  COLOR_ART_YELLOW=""
  COLOR_ART_RED=""
  COLOR_ART_MAGENTA=""
  COLOR_ART_CYAN=""
  COLOR_ART_BLUE=""
fi

say() {
  printf '%s\n' "$*"
}

info() {
  say "${COLOR_GOLD}•${COLOR_RESET} $*"
}

success() {
  say "${COLOR_GREEN}$*${COLOR_RESET}"
}

warn() {
  say "${COLOR_YELLOW}$*${COLOR_RESET}"
}

section() {
  echo
  say "${COLOR_BOLD}$*${COLOR_RESET}"
}

installer_bullet() {
  say "  • $*"
}

installer_has_tty_output() {
  [[ -t 1 ]] && [[ -t 2 ]]
}

# Same switch the CLI reads (packages/cli-common/src/output/planet.ts): the
# installer and the setup it hands off to stay still together.
installer_animation_disabled() {
  local value=""
  value="$(printf '%s' "${HAPPIER_NO_ANIMATION:-}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  case "${value}" in
    1|true|yes|on) return 0 ;;
  esac
  return 1
}

installer_should_animate() {
  installer_has_tty_output \
    && [[ "${TERM:-}" != "dumb" ]] \
    && ! installer_animation_disabled
}

# The planet header needs 76 columns (28-cell planet plus the tagline) and room
# for its 13 rows. Unknown sizes assume a standard 80x24 terminal.
installer_terminal_fits_header() {
  local columns="${COLUMNS:-}"
  local rows="${LINES:-}"
  if [[ ! "${columns}" =~ ^[0-9]+$ ]] || [[ "${columns}" == "0" ]]; then
    columns="$(tput cols 2>/dev/null || true)"
  fi
  if [[ ! "${columns}" =~ ^[0-9]+$ ]] || [[ "${columns}" == "0" ]]; then
    columns="80"
  fi
  if [[ ! "${rows}" =~ ^[0-9]+$ ]] || [[ "${rows}" == "0" ]]; then
    rows="$(tput lines 2>/dev/null || true)"
  fi
  if [[ ! "${rows}" =~ ^[0-9]+$ ]] || [[ "${rows}" == "0" ]]; then
    rows="24"
  fi
  [[ "${columns}" -ge 76 ]] && [[ "${rows}" -ge 16 ]]
}

INSTALLER_WELCOME_SHOWN="0"
# BEGIN GENERATED PLANET
HAPPIER_INSTALLER_ART_ROWS=(
  '            ⠁⠄⠁⠄⠁⠄⠁         '
  '        ⠁⠄⠅⢅⢕⢅⣕⢅⢕⢅⢅⢅⠅⠄⠁     '
  '      ⠁⠄⢕⢵⣿⣿⣿⣟⣿⣿⣿⣽⣿⣵⣵⢅⠅⠄⠁   '
  '      ⠁⠕⢜⣵⣿⣿⣽⣿⣿⣿⣿⣟⢿⣿⣿⣿⢷⢅⠅⠄⠁ '
  '      ⠁⢕⢝⢵⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⢷⢕⠅⠁⠄'
  '      ⠁⠅⢝⢽⢿⣿⣟⣽⣿⣽⣿⣿⣿⣽⣷⣿⣟⣿⣟⢅⠅⠄'
  '      ⠁⠅⠕⢭⢿⣿⣿⢿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⢕⠅⠅'
  '        ⠁⢑⢉⢽⢷⣷⣿⢿⣿⣿⣿⣿⣿⣽⣿⣿⢟⠅⠅⠄'
  '        ⠁⠅⠕⢙⢽⢽⢿⣿⣿⣿⣿⣿⣿⣟⣿⢟⠕⠅⠁ '
  '          ⠁⠅⠜⢝⢝⢽⢿⣿⣿⣿⣿⢟⠝⠅⠁⠅⠁ '
  '            ⠁⠁⠑⠕⠕⠝⠝⠝⠕⠅⠁⠅⠁ ⠁ '
  '                ⠁⠁⠁⠁⠁ ⠁     '
  '                            '
)
HAPPIER_INSTALLER_ART_RGB_ROWS=(
  $'            \033[38;2;143;109;59m⠁\033[38;2;158;120;63m⠄\033[38;2;144;110;59m⠁\033[38;2;157;120;63m⠄\033[38;2;143;109;59m⠁\033[38;2;152;116;61m⠄\033[38;2;139;106;58m⠁         \033[0m'
  $'        \033[38;2;153;114;63m⠁\033[38;2;182;130;73m⠄\033[38;2;181;134;71m⠅\033[38;2;206;151;78m⢅\033[38;2;211;157;78m⢕\033[38;2;216;173;92m⢅\033[38;2;222;172;89m⣕\033[38;2;216;162;79m⢅\033[38;2;203;153;76m⢕\033[38;2;198;149;74m⢅\033[38;2;186;140;71m⢅\033[38;2;175;132;68m⢅\033[38;2;160;121;64m⠅\033[38;2;158;120;63m⠄\033[38;2;141;108;58m⠁     \033[0m'
  $'      \033[38;2;160;103;71m⠁\033[38;2;203;123;87m⠄\033[38;2;199;137;87m⢕\033[38;2;184;158;101m⢵\033[38;2;220;194;121m⣿\033[38;2;239;220;139m⣿\033[38;2;252;232;145m⣿⣟\033[38;2;254;234;145m⣿\033[38;2;253;232;144m⣿\033[38;2;255;232;142m⣿\033[38;2;253;222;132m⣽\033[38;2;247;209;118m⣿\033[38;2;241;198;108m⣵\033[38;2;223;171;87m⣵\033[38;2;196;147;74m⢅\033[38;2;172;130;67m⠅\033[38;2;165;125;65m⠄\033[38;2;144;110;59m⠁   \033[0m'
  $'      \033[38;2;203;113;91m⠁\033[38;2;76;63;41m⠕\033[38;2;149;118;64m⢜\033[38;2;188;148;74m⣵\033[38;2;230;187;95m⣿\033[38;2;247;205;105m⣿\033[38;2;253;214;111m⣽\033[38;2;255;221;119m⣿\033[38;2;255;225;124m⣿\033[38;2;255;227;129m⣿\033[38;2;255;229;134m⣿\033[38;2;255;231;137m⣟\033[38;2;255;233;142m⢿\033[38;2;255;232;140m⣿\033[38;2;254;228;137m⣿\033[38;2;248;207;116m⣿\033[38;2;222;164;82m⢷\033[38;2;194;145;73m⢅\033[38;2;170;129;66m⠅\033[38;2;159;121;63m⠄\033[38;2;142;108;58m⠁ \033[0m'
  $'      \033[38;2;39;31;28m⠁\033[38;2;92;58;38m⢕\033[38;2;143;90;48m⢝\033[38;2;188;116;54m⢵\033[38;2;211;134;59m⣿\033[38;2;237;155;64m⣿\033[38;2;250;169;68m⣿\033[38;2;251;175;69m⣿\033[38;2;254;182;71m⣿\033[38;2;253;186;75m⣿\033[38;2;255;192;79m⣿\033[38;2;255;196;82m⣿\033[38;2;255;200;87m⣿\033[38;2;255;204;92m⣿\033[38;2;255;208;97m⣿\033[38;2;255;211;103m⣿\033[38;2;254;207;106m⣿\033[38;2;231;165;92m⢷\033[38;2;192;135;76m⢕\033[38;2;171;124;69m⠅\033[38;2;152;116;62m⠁\033[38;2;144;107;60m⠄\033[0m'
  $'      \033[38;2;38;27;28m⠁\033[38;2;69;38;35m⠅\033[38;2;125;59;46m⢝\033[38;2;168;77;52m⢽\033[38;2;201;94;55m⢿\033[38;2;220;104;56m⣿\033[38;2;241;118;56m⣟\033[38;2;245;124;54m⣽\033[38;2;245;129;53m⣿\033[38;2;248;134;54m⣽\033[38;2;248;139;54m⣿\033[38;2;249;145;55m⣿\033[38;2;249;149;56m⣿\033[38;2;253;155;58m⣽\033[38;2;253;159;60m⣷\033[38;2;254;168;66m⣿\033[38;2;254;178;74m⣟\033[38;2;253;186;91m⣿\033[38;2;212;133;88m⣟\033[38;2;179;115;77m⢅\033[38;2;159;107;69m⠅\033[38;2;145;97;64m⠄\033[0m'
  $'      \033[38;2;26;21;27m⠁\033[38;2;44;25;36m⠅\033[38;2;79;34;49m⠕\033[38;2;113;43;63m⢭\033[38;2;150;53;72m⢿\033[38;2;175;61;78m⣿\033[38;2;196;69;78m⣿\033[38;2;214;77;74m⢿\033[38;2;219;80;73m⣿\033[38;2;224;84;69m⣿\033[38;2;224;87;66m⣿\033[38;2;228;92;63m⣿\033[38;2;233;97;61m⣿\033[38;2;237;103;60m⣿\033[38;2;240;109;59m⣿\033[38;2;242;117;60m⣿\033[38;2;245;130;64m⣿\033[38;2;249;155;78m⣿\033[38;2;214;117;95m⣿\033[38;2;176;101;81m⢕\033[38;2;158;95;73m⠅\033[38;2;143;88;67m⠅\033[0m'
  $'        \033[38;2;38;25;44m⠁\033[38;2;47;31;65m⢑\033[38;2;74;37;82m⢉\033[38;2;83;40;99m⢽\033[38;2;93;42;108m⢷\033[38;2;104;45;115m⣷\033[38;2;126;48;114m⣿\033[38;2;145;50;106m⢿\033[38;2;150;51;106m⣿\033[38;2;160;53;101m⣿\033[38;2;168;56;97m⣿\033[38;2;179;60;94m⣿\033[38;2;188;66;91m⣿\033[38;2;195;75;89m⣽\033[38;2;210;92;89m⣿\033[38;2;227;127;97m⣿\033[38;2;198;93;96m⢟\033[38;2;172;86;85m⠅\033[38;2;150;78;75m⠅\033[38;2;134;70;69m⠄\033[0m'
  $'        \033[38;2;20;23;34m⠁\033[38;2;22;28;46m⠅\033[38;2;26;39;75m⠕\033[38;2;32;50;106m⢙\033[38;2;33;57;126m⢽\033[38;2;36;65;149m⢽\033[38;2;38;65;157m⢿\033[38;2;42;70;171m⣿\033[38;2;47;67;169m⣿\033[38;2;54;65;166m⣿\033[38;2;61;61;159m⣿\033[38;2;72;60;151m⣿\033[38;2;85;61;143m⣿\033[38;2;106;68;135m⣟\033[38;2;147;89;125m⣿\033[38;2;190;95;108m⢟\033[38;2;170;69;92m⠕\033[38;2;151;64;82m⠅\033[38;2;140;65;74m⠁ \033[0m'
  $'          \033[38;2;21;28;44m⠁\033[38;2;22;32;54m⠅\033[38;2;25;47;87m⠜\033[38;2;26;56;108m⢝\033[38;2;28;68;136m⢝\033[38;2;30;76;152m⢽\033[38;2;33;88;178m⢿\033[38;2;35;91;185m⣿\033[38;2;38;95;191m⣿\033[38;2;45;99;191m⣿\033[38;2;61;106;185m⣿\033[38;2;91;106;165m⢟\033[38;2;143;86;125m⠝\033[38;2;137;65;103m⠅\033[38;2;136;61;91m⠁\033[38;2;116;54;81m⠅\033[38;2;119;52;75m⠁ \033[0m'
  $'            \033[38;2;18;23;38m⠁\033[38;2;17;28;55m⠁\033[38;2;17;32;68m⠑\033[38;2;17;34;75m⠕\033[38;2;18;41;92m⠕\033[38;2;22;52;115m⠝\033[38;2;31;64;126m⠝\033[38;2;74;80;147m⠝\033[38;2;89;78;129m⠕\033[38;2;98;63;118m⠅\033[38;2;104;61;108m⠁\033[38;2;89;54;95m⠅\033[38;2;94;53;88m⠁ \033[38;2;91;49;77m⠁ \033[0m'
  $'                \033[38;2;53;68;156m⠁\033[38;2;57;65;146m⠁\033[38;2;60;62;134m⠁\033[38;2;61;59;123m⠁\033[38;2;62;55;113m⠁ \033[38;2;64;51;98m⠁     \033[0m'
  $'                            \033[0m'
)
# END GENERATED PLANET

print_installer_welcome() {
  INSTALLER_WELCOME_SHOWN="1"
  if installer_has_tty_output && [[ "${TERM:-}" != "dumb" ]] && installer_terminal_fits_header; then
    local index=0
    local center=$(( (${#HAPPIER_INSTALLER_ART_ROWS[@]} - 1) / 2 ))
    local row_color=""
    for ((index=0; index<${#HAPPIER_INSTALLER_ART_ROWS[@]}; index++)); do
      case $(( index * 5 / ${#HAPPIER_INSTALLER_ART_ROWS[@]} )) in
        0) row_color="${COLOR_ART_YELLOW}" ;;
        1) row_color="${COLOR_ART_RED}" ;;
        2) row_color="${COLOR_ART_MAGENTA}" ;;
        3) row_color="${COLOR_ART_CYAN}" ;;
        *) row_color="${COLOR_ART_BLUE}" ;;
      esac
      if supports_color && [[ "${COLORTERM:-}" == "truecolor" || "${COLORTERM:-}" == "24bit" ]]; then
        printf '%s' "${HAPPIER_INSTALLER_ART_RGB_ROWS[index]}"
      else
        printf '%s%s%s' "${row_color}" "${HAPPIER_INSTALLER_ART_ROWS[index]}" "${COLOR_RESET}"
      fi
      if [[ "${index}" -eq $((center - 1)) ]]; then
        printf '   %sHappier%s' "${COLOR_BOLD}" "${COLOR_RESET}"
      elif [[ "${index}" -eq "${center}" ]]; then
        printf '   Start coding anywhere. Continue anywhere.'
      elif [[ "${index}" -eq $((center + 2)) ]]; then
        printf '   Download -> Verify -> Install'
      fi
      printf '\n'
    done
  else
    say "${COLOR_BOLD}Happier${COLOR_RESET}"
    say "Start coding anywhere. Continue anywhere."
    say "Download -> Verify -> Install"
  fi
  echo
}

installer_step_pending_symbol() {
  printf '%s' '..'
}

installer_step_success_symbol() {
  printf '%s' "${COLOR_GREEN}✓${COLOR_RESET}"
}

installer_step_failure_symbol() {
  printf '%s' "${COLOR_RED}x${COLOR_RESET}"
}

# Step rows match the CLI step printer (packages/cli-common/src/output/progress.ts):
# a gold Braille spinner while the step runs, then "✓ label  1.2s" or a red "x label".
# Without an animating terminal they stay plain "- [..]" / "- [✓]" lines.
INSTALLER_SPINNER_FRAMES=('⠋' '⠙' '⠹' '⠸' '⠼' '⠴' '⠦' '⠧' '⠇' '⠏')

# Tenths of a second. bash < 5 (macOS /bin/bash) has no EPOCHREALTIME, so it counts whole seconds.
installer_now_tenths() {
  if [[ -n "${EPOCHREALTIME:-}" ]]; then
    local whole="${EPOCHREALTIME%[.,]*}"
    local fraction="${EPOCHREALTIME#*[.,]}"
    printf '%s' "$((whole * 10 + 10#${fraction:0:1}))"
    return 0
  fi
  printf '%s' "$((SECONDS * 10))"
}

installer_step_elapsed() {
  local tenths=$(($(installer_now_tenths) - $1))
  printf '  %s%s.%ss%s' "${COLOR_DIM}" "$((tenths / 10))" "$((tenths % 10))" "${COLOR_RESET}"
}

# Launch in the caller shell so printf -v assigns its PID variable on Bash 3.2 too.
# Monitor mode gives the background step its own group without changing later CLI handoff.
installer_start_step_group() {
  local result_var="$1"
  shift
  set -m
  "$@" &
  local process_group_pid=$!
  set +m
  printf -v "${result_var}" '%s' "${process_group_pid}"
}

# Each step has its own process group. Background descendants can preserve ignored SIGINT
# (macOS curl does), so Ctrl-C cancels the whole step group with SIGTERM. Callers clear
# the trap (trap - INT) once the step has finished.
installer_stop_step_on_interrupt() {
  trap "kill -TERM -- -$1 2>/dev/null || true; printf '\\n' >&2; exit 130" INT
}

# Animates a background step until it exits, then prints its outcome row and returns its status.
installer_animate_step() {
  local label="$1"
  local step_pid="$2"
  local started="$3"
  local frame_index=0
  installer_stop_step_on_interrupt "${step_pid}"
  while kill -0 "${step_pid}" 2>/dev/null; do
    local frame="${INSTALLER_SPINNER_FRAMES[$((frame_index % ${#INSTALLER_SPINNER_FRAMES[@]}))]}"
    printf '\r\033[2K%s %s' "${COLOR_GOLD}${frame}${COLOR_RESET}" "${label}" >&2
    frame_index=$((frame_index + 1))
    sleep 0.08
  done

  local status=0
  wait "${step_pid}" || status=$?
  trap - INT
  if [[ "${status}" -eq 0 ]]; then
    printf '\r\033[2K%s %s%s\n' "$(installer_step_success_symbol)" "${label}" "$(installer_step_elapsed "${started}")" >&2
  else
    printf '\r\033[2K%s %s\n' "$(installer_step_failure_symbol)" "${label}" >&2
  fi
  return "${status}"
}

# Successful steps suppress tool chatter, but recovery warnings remain visible.
replay_installer_step_warnings() {
  sed -n '/^WARNING: /p' "$1" >&2
}

run_installer_step() {
  local label="$1"
  shift

  local tmp_output=""
  if [[ -n "${TMP_DIR:-}" ]]; then
    tmp_output="${TMP_DIR}/installer-step.$$.log"
  else
    tmp_output="$(mktemp)"
  fi

  local status=0
  if installer_should_animate; then
    local started
    started="$(installer_now_tenths)"
    local step_pid
    installer_start_step_group step_pid "$@" >"${tmp_output}" 2>&1
    installer_animate_step "${label}" "${step_pid}" "${started}" || status=$?
  else
    say "- [$(installer_step_pending_symbol)] ${label}"
    # A job, not "$@" || …: errexit is ignored inside a command tested by ||/if, so a failing
    # command in the step (a rejected signature) would not fail it. The animated path does the same.
    local step_pid
    installer_start_step_group step_pid "$@" >"${tmp_output}" 2>&1
    installer_stop_step_on_interrupt "${step_pid}"
    wait "${step_pid}" || status=$?
    trap - INT
    if [[ "${status}" -eq 0 ]]; then
      say "- [$(installer_step_success_symbol)] ${label}"
    else
      say "- [$(installer_step_failure_symbol)] ${label}"
    fi
  fi

  if [[ "${status}" -eq 0 ]]; then
    if [[ "${VERBOSE_MODE}" == "1" ]] && [[ -s "${tmp_output}" ]]; then
      cat "${tmp_output}"
    else
      replay_installer_step_warnings "${tmp_output}"
    fi
    rm -f "${tmp_output}" >/dev/null 2>&1 || true
    return 0
  fi
  if [[ -s "${tmp_output}" ]]; then
    cat "${tmp_output}" >&2
  fi
  rm -f "${tmp_output}" >/dev/null 2>&1 || true
  return "${status}"
}

capture_installer_step_output() {
  local label="$1"
  local __resultvar="$2"
  shift 2

  local tmp_output=""
  local tmp_error=""
  if [[ -n "${TMP_DIR:-}" ]]; then
    tmp_output="${TMP_DIR}/installer-capture.$$.out"
    tmp_error="${TMP_DIR}/installer-capture.$$.err"
  else
    tmp_output="$(mktemp)"
    tmp_error="$(mktemp)"
  fi

  local status=0
  if installer_should_animate; then
    local started
    started="$(installer_now_tenths)"
    local step_pid
    installer_start_step_group step_pid "$@" >"${tmp_output}" 2>"${tmp_error}"
    installer_animate_step "${label}" "${step_pid}" "${started}" || status=$?
  else
    say "- [$(installer_step_pending_symbol)] ${label}"
    local step_pid
    installer_start_step_group step_pid "$@" >"${tmp_output}" 2>"${tmp_error}"
    installer_stop_step_on_interrupt "${step_pid}"
    wait "${step_pid}" || status=$?
    trap - INT
    if [[ "${status}" -eq 0 ]]; then
      say "- [$(installer_step_success_symbol)] ${label}"
    else
      say "- [$(installer_step_failure_symbol)] ${label}" >&2
    fi
  fi

  if [[ "${status}" -eq 0 ]]; then
    printf -v "${__resultvar}" '%s' "$(cat "${tmp_output}")"
    if [[ "${VERBOSE_MODE}" == "1" ]] && [[ -s "${tmp_error}" ]]; then
      cat "${tmp_error}" >&2
    else
      replay_installer_step_warnings "${tmp_error}"
    fi
    rm -f "${tmp_output}" "${tmp_error}" >/dev/null 2>&1 || true
    return 0
  fi
  if [[ -s "${tmp_error}" ]]; then
    cat "${tmp_error}" >&2
  fi
  rm -f "${tmp_output}" "${tmp_error}" >/dev/null 2>&1 || true
  return 1
}

shell_command_cache_hint() {
  local shell_name
  shell_name="$(basename "${SHELL:-}")"
  if [[ "${shell_name}" == "zsh" ]]; then
    say "  rehash"
  else
    say "  hash -r"
  fi
}

detect_os() {
  case "$(uname -s)" in
    Linux) echo "linux" ;;
    Darwin) echo "darwin" ;;
    *) echo "unsupported" ;;
  esac
}

detect_arch() {
  case "$(uname -m)" in
    x86_64|amd64) echo "x64" ;;
    arm64|aarch64) echo "arm64" ;;
    *) echo "unsupported" ;;
  esac
}

release_asset_version_from_name() {
  local name="$1"
  local version=""
  if [[ "${name}" =~ ^checksums-.+-v(.+)[.]txt[.]minisig2?$ ]]; then
    version="${BASH_REMATCH[1]}"
  elif [[ "${name}" =~ ^checksums-.+-v(.+)[.]txt$ ]]; then
    version="${BASH_REMATCH[1]}"
  elif [[ "${name}" =~ ^.+-v(.+)-(linux|darwin|win32)-[^-]+[.]tar[.]gz$ ]]; then
    version="${BASH_REMATCH[1]}"
  fi
  printf '%s' "${version}"
}

release_asset_version_sort_key() {
  local name="$1"
  local version
  version="$(release_asset_version_from_name "${name}")"

  local version_without_build
  version_without_build="${version%%+*}"

  local core
  local prerelease=""
  core="${version_without_build%%-*}"
  if [[ "${version_without_build}" == *-* ]]; then
    prerelease="${version_without_build#*-}"
  fi

  local major=0
  local minor=0
  local patch=0
  IFS='.' read -r major minor patch _ <<< "${core}"
  major="${major:-0}"
  minor="${minor:-0}"
  patch="${patch:-0}"
  [[ "${major}" =~ ^[0-9]+$ ]] || major=0
  [[ "${minor}" =~ ^[0-9]+$ ]] || minor=0
  [[ "${patch}" =~ ^[0-9]+$ ]] || patch=0

  local sort_key
  sort_key="$(printf '%09d|%09d|%09d|' "${major}" "${minor}" "${patch}")"

  local prerelease_rank="1|stable|"
  if [[ -n "${prerelease}" ]]; then
    prerelease_rank="0|"
    local part
    local prerelease_parts=()
    IFS='.' read -r -a prerelease_parts <<< "${prerelease}"
    for part in "${prerelease_parts[@]}"; do
      if [[ "${part}" =~ ^[0-9]+$ ]]; then
        prerelease_rank+="$(printf '1|0|%09d|' "${part}")"
      else
        prerelease_rank+="1|1|${part}|"
      fi
    done
    prerelease_rank+="0|"
  fi

  printf '%s' "${sort_key}${prerelease_rank}${name}"
}

json_lookup_asset_url() {
  local json="$1"
  local name_regex="$2"
  local matched=""
  local matched_sort_key=""
  # GitHub API JSON is typically pretty-printed (newlines + spaces). Avoid "minifying" into one
  # giant line (which can overflow awk line-length limits on some platforms) and instead parse
  # line-by-line within the assets array. Select by semantic version instead of provider order so
  # rolling tags remain deterministic even when GitHub returns older assets last.
  while IFS=$'\t' read -r name url; do
    if [[ -z "${name}" || -z "${url}" ]]; then
      continue
    fi
    local sort_key
    sort_key="$(release_asset_version_sort_key "${name}")"
    if [[ -z "${matched}" || "${sort_key}" > "${matched_sort_key}" ]]; then
      matched="${url}"
      matched_sort_key="${sort_key}"
    fi
  done < <(printf '%s' "$json" | tr '{},' '\n\n\n' | HAPPIER_INSTALLER_AWK_ASSET_REGEX="$name_regex" awk '
    BEGIN {
      re = ENVIRON["HAPPIER_INSTALLER_AWK_ASSET_REGEX"]
      in_assets = 0
      name = ""
    }
    {
      raw = $0
      if (in_assets == 0) {
        if (raw ~ /"assets"[[:space:]]*:[[:space:]]*\[/) {
          in_assets = 1
        }
        next
      }

      # End of the assets array. The GitHub API pretty-prints `],` on its own line.
      if (raw ~ /^[[:space:]]*][[:space:]]*,?[[:space:]]*$/) {
        in_assets = 0
        next
      }

      if (raw ~ /"name"[[:space:]]*:[[:space:]]*"/) {
        v = raw
        sub(/^.*"name"[[:space:]]*:[[:space:]]*"/, "", v)
        q = index(v, "\"")
        if (q > 0) {
          name = substr(v, 1, q - 1)
        }
      }

      if (raw ~ /"browser_download_url"[[:space:]]*:[[:space:]]*"/) {
        v = raw
        sub(/^.*"browser_download_url"[[:space:]]*:[[:space:]]*"/, "", v)
        q = index(v, "\"")
        url = ""
        if (q > 0) {
          url = substr(v, 1, q - 1)
        }
        if (name ~ re && url != "") {
          printf "%s\t%s\n", name, url
        }
      }
    }
  ')
  if [[ -n "${matched}" ]]; then
    printf '%s' "${matched}"
  fi
}

find_local_release_asset_path() {
  local name_regex="$1"
  if [[ -z "${RELEASE_ASSETS_DIR}" ]]; then
    return 1
  fi
  if [[ ! -d "${RELEASE_ASSETS_DIR}" ]]; then
    echo "HAPPIER_RELEASE_ASSETS_DIR does not exist: ${RELEASE_ASSETS_DIR}" >&2
    return 1
  fi

  local matched=""
  local matched_sort_key=""
  while IFS= read -r -d '' path; do
    local name
    name="$(basename "${path}")"
    if [[ "${name}" =~ ${name_regex} ]]; then
      local sort_key
      sort_key="$(release_asset_version_sort_key "${name}")"
      if [[ -z "${matched}" || "${sort_key}" > "${matched_sort_key}" ]]; then
        matched="${path}"
        matched_sort_key="${sort_key}"
      fi
    fi
  done < <(find "${RELEASE_ASSETS_DIR}" -maxdepth 1 -type f -print0 2>/dev/null)

  if [[ -z "${matched}" ]]; then
    return 1
  fi
  printf '%s' "${matched}"
}

resolve_release_asset_source() {
  local release_json="$1"
  local name_regex="$2"
  if [[ -n "${RELEASE_ASSETS_DIR}" ]]; then
    find_local_release_asset_path "${name_regex}"
    return
  fi
  json_lookup_asset_url "${release_json}" "${name_regex}"
}

escape_regex_literal() {
  printf '%s' "$1" | sed 's/[][\\.^$*+?{}()|]/\\&/g'
}

validate_requested_install_version() {
  local version="$1"
  if [[ -z "${version}" ]]; then
    echo "Missing value for --version" >&2
    return 1
  fi
  if [[ ! "${version}" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]*$ ]]; then
    echo "Invalid install version '${version}'. Expected a release version such as 0.2.1." >&2
    return 1
  fi
  return 0
}

# Only rejected credentials trigger anonymous fallback. Buffer each response so a
# failed transfer cannot leave partial metadata in the caller's next retry.
# A failure leaves its HTTP status (000 without an answer) in GITHUB_HTTP_STATUS.
curl_auth() {
  local response=""
  local status=0
  if [[ -n "${GITHUB_TOKEN:-}" ]]; then
    if response="$(curl -fsSL --show-error --write-out $'\n%{http_code}' \
      -H "Authorization: Bearer ${GITHUB_TOKEN}" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      "$@")"; then
      printf '%s' "${response%$'\n'*}"
      return 0
    else
      status=$?
    fi
    GITHUB_HTTP_STATUS="${response##*$'\n'}"
    if [[ "${GITHUB_HTTP_STATUS}" != "401" ]]; then
      return "${status}"
    fi
    echo "WARNING: GitHub rejected GITHUB_TOKEN/HAPPIER_GITHUB_TOKEN (401); retrying without the token..." >&2
  fi
  if response="$(curl -fsSL --show-error --write-out $'\n%{http_code}' "$@")"; then
    printf '%s' "${response%$'\n'[0-9][0-9][0-9]}"
  else
    status=$?
    GITHUB_HTTP_STATUS="${response##*$'\n'}"
    return "${status}"
  fi
}

explain_release_request_failure() {
  case "${GITHUB_HTTP_STATUS}" in
    404) echo "No $(display_channel_label "${CHANNEL}") releases found for $1." ;;
    403|429) echo "GitHub limits requests from this network for now (HTTP ${GITHUB_HTTP_STATUS}), so nothing was installed. Try again later." ;;
    4??|5??) echo "GitHub answered with an error (HTTP ${GITHUB_HTTP_STATUS}), so nothing was installed. Try again later." ;;
    *) echo "GitHub could not be reached, so nothing was installed. Check the internet connection and try again later." ;;
  esac
}

fetch_release_metadata_with_retry() {
  local source="$1"
  local name="${2:-}"
  local attempts="${HAPPIER_INSTALLER_DOWNLOAD_RETRY_ATTEMPTS:-3}"
  local retry_delay="${HAPPIER_INSTALLER_DOWNLOAD_RETRY_DELAY_SECONDS:-2}"
  local attempt=1
  while true; do
    if curl_auth "${source}"; then
      return 0
    fi
    # A limit stays for a while; asking again at once doesn't help.
    if [[ "${attempt}" -ge "${attempts}" || "${GITHUB_HTTP_STATUS}" =~ ^(403|429)$ ]]; then
      explain_release_request_failure "${name}" >&2
      return 1
    fi
    attempt=$((attempt + 1))
    sleep "${retry_delay}"
  done
}

download_release_asset_with_retry() {
  local output_path="$1"
  local source="$2"
  local attempts="${HAPPIER_INSTALLER_DOWNLOAD_RETRY_ATTEMPTS:-3}"
  local retry_delay="${HAPPIER_INSTALLER_DOWNLOAD_RETRY_DELAY_SECONDS:-2}"
  local attempt=1
  while true; do
    rm -f "${output_path}"
    if curl_auth -o "${output_path}" "${source}"; then
      return 0
    fi
    if [[ "${attempt}" -ge "${attempts}" ]]; then
      return 1
    fi
    attempt=$((attempt + 1))
    sleep "${retry_delay}"
  done
}

stage_release_asset() {
  local label="$1"
  local output_path="$2"
  local source="$3"
  if [[ -f "${source}" ]]; then
    run_installer_step "${label}" cp "${source}" "${output_path}"
    return
  fi
  run_installer_step "${label}" download_release_asset_with_retry "${output_path}" "${source}"
}

resolve_exe_name() {
  if [[ "${PRODUCT}" == "server" ]]; then
    echo "happier-server"
    return
  fi
  if [[ "${PRODUCT}" == "stack" ]]; then
    echo "hstack"
    return
  fi
  echo "happier"
}

resolve_install_name() {
  if [[ "${PRODUCT}" == "server" ]]; then
    echo "Happier Server"
    return
  fi
  if [[ "${PRODUCT}" == "stack" ]]; then
    echo "Happier Stack"
    return
  else
    echo "Happier CLI"
  fi
}

resolve_shim_name() {
  if [[ "${PRODUCT}" == "cli" ]]; then
    cli_shim_name "${CHANNEL}"
    return
  fi

  local exe
  exe="$(resolve_exe_name)"
  case "${CHANNEL}" in
    stable) echo "${exe}" ;;
    preview) echo "${exe}-preview" ;;
    alpha) echo "${exe}-alpha" ;;
    publicdev) echo "${exe}-dev" ;;
    *) return 1 ;;
  esac
}

resolve_installed_binary() {
  local scope="${1:-path}"
  if [[ "${scope}" == "installation" && "${PRODUCT}" == "cli" ]]; then
    local payload="${INSTALL_DIR}/$(cli_managed_install_root "${CHANNEL}")/current/happier"
    if [[ -x "${payload}" ]]; then
      printf '%s' "${payload}"
      return 0
    fi
  fi
  local exe
  exe="$(resolve_shim_name)"
  local candidate="${INSTALL_DIR}/bin/${exe}"
  if [[ -x "${candidate}" ]]; then
    printf '%s' "${candidate}"
    return 0
  fi
  if [[ "${scope}" == "installation" ]]; then
    return 1
  fi
  local from_path
  from_path="$(command -v "${exe}" 2>/dev/null || true)"
  if [[ -n "${from_path}" ]] && [[ -x "${from_path}" ]]; then
    printf '%s' "${from_path}"
    return 0
  fi
  return 1
}

action_check() {
  local exe
  exe="$(resolve_exe_name)"
  local shim
  shim="$(resolve_shim_name)"
  local name
  name="$(resolve_install_name)"

  local ok="1"
  local binary_path="${INSTALL_DIR}/bin/${shim}"
  local shim_path="${BIN_DIR}/${shim}"

  info "${name} check"
  say "- product: ${PRODUCT}"
  say "- binary: ${binary_path}"
  say "- shim: ${shim_path}"

  if [[ ! -x "${binary_path}" ]]; then
    warn "Missing binary: ${binary_path}"
    ok="0"
  fi

  if [[ ! -e "${shim_path}" ]]; then
    warn "Missing shim: ${shim_path}"
  fi

  local resolved=""
  resolved="$(command -v "${shim}" 2>/dev/null || true)"
  if [[ -n "${resolved}" ]]; then
    say "- command: ${resolved}"
  else
    warn "Command not found on PATH: ${shim}"
  fi

  local resolved_binary=""
  resolved_binary="$(resolve_installed_binary 2>/dev/null || true)"
  if [[ -n "${resolved_binary}" ]]; then
    local version_out=""
    version_out="$("${resolved_binary}" --version 2>/dev/null || true)"
    if [[ -n "${version_out}" ]]; then
      say "- version: ${version_out}"
    else
      warn "Failed to execute: ${resolved_binary}"
      ok="0"
    fi
  fi

  if command -v file >/dev/null 2>&1 && [[ -x "${binary_path}" ]]; then
    say
    say "file:"
    file "${binary_path}" || true
  fi
  if command -v xattr >/dev/null 2>&1 && [[ -e "${binary_path}" ]]; then
    say
    say "xattr:"
    xattr -l "${binary_path}" 2>/dev/null || true
  fi

  say
  say "Shell tip (if PATH changed in this session):"
  shell_command_cache_hint

  if [[ "${ok}" == "1" ]]; then
    success "OK"
    return 0
  fi
  warn "${name} is not installed correctly."
  return 1
}

action_restart() {
  local exe
  exe="$(resolve_exe_name)"
  local name
  name="$(resolve_install_name)"

  local binary=""
  binary="$(resolve_installed_binary 2>/dev/null || true)"
  if [[ -z "${binary}" ]]; then
    warn "${name} is not installed."
    return 1
  fi
  if [[ "${PRODUCT}" != "cli" ]]; then
    warn "Restart is only supported for the CLI daemon."
    return 1
  fi

  info "Restarting background service (best-effort)..."
  if ! "${binary}" service restart >/dev/null 2>&1; then
    warn "Background service restart failed (it may not be installed)."
    warn "Try: ${binary} service install"
    return 1
  fi
  success "Background service restarted."
  return 0
}

action_uninstall() {
  local exe
  exe="$(resolve_exe_name)"
  local shim
  shim="$(resolve_shim_name)"
  local name
  name="$(resolve_install_name)"

  local cli_install_root=""
  if [[ "${PRODUCT}" == "cli" ]]; then
    local managed_root=""
    managed_root="$(cli_managed_install_root "${CHANNEL}")" || {
      echo "Unsupported CLI channel: ${CHANNEL}" >&2
      return 1
    }
    cli_install_root="${INSTALL_DIR}/${managed_root}"
    mkdir -p "${INSTALL_DIR}"
    if ! acquire_cli_payload_mutation_lock "${cli_install_root}"; then
      return 1
    fi
    trap 'release_cli_payload_mutation_lock' EXIT
  fi

  local binary=""
  binary="$(resolve_installed_binary installation 2>/dev/null || true)"
  if [[ "${PRODUCT}" == "cli" ]] && ! daemon_service_operations_are_explicitly_disabled; then
    local service_install_root="${INSTALL_DIR}"
    if [[ "${PURGE_INSTALL_DIR}" != "1" ]]; then
      service_install_root="${INSTALL_DIR}/$(cli_managed_install_root "${CHANNEL}")"
    fi
    if [[ -z "${binary}" && -d "${service_install_root}" ]]; then
      warn "The managed CLI is unavailable. Reinstall this channel before removing its background services. Installation kept."
      return 1
    fi
    if [[ -n "${binary}" ]]; then
      local uninstall_help=""
      if ! uninstall_help="$(invoke_installer_command_with_daemon_service_context "${binary}" service uninstall --help --json)" \
        || ! printf '%s' "${uninstall_help}" | grep -Fq '"--install-root"'; then
        warn "This CLI cannot safely select services belonging to this installation."
        warn "Update the CLI, or remove its services explicitly before retrying. Installation kept."
        return 1
      fi
      if ! invoke_installer_command_with_daemon_service_context "${binary}" service uninstall --all --install-root "${service_install_root}" --yes; then
        warn "Background service removal failed. Installation kept so you can repair and retry."
        return 1
      fi
    fi
  fi

  if [[ "${PRODUCT}" != "cli" || "${CHANNEL}" != "stable" ]]; then
    rm -f "${BIN_DIR}/${shim}" "${INSTALL_DIR}/bin/${shim}.new" "${INSTALL_DIR}/bin/${shim}.previous"
    rm -f "${INSTALL_DIR}/bin/${shim}"
  fi
  if [[ "${PRODUCT}" == "cli" ]]; then
    rm -rf "${cli_install_root}"
    rm -f "${cli_install_root}.desktop-ownership.json"
  elif [[ "${PRODUCT}" == "server" ]]; then
    local root=""
    root="$(server_managed_install_root "${CHANNEL}")" || {
      echo "Unsupported server channel: ${CHANNEL}" >&2
      exit 1
    }
    rm -rf "${INSTALL_DIR}/${root}"
  elif [[ "${PRODUCT}" == "stack" ]]; then
    local root=""
    root="$(stack_managed_install_root "${CHANNEL}")" || {
      echo "Unsupported stack channel: ${CHANNEL}" >&2
      exit 1
    }
    rm -rf "${INSTALL_DIR}/${root}"
  fi
  if [[ "${PRODUCT}" == "cli" ]] && cli_default_channel_matches_selected_channel; then
    local fallback_channel=""
    local fallback_root=""
    local candidate_channel=""
    for candidate_channel in stable preview publicdev; do
      local candidate_root=""
      candidate_root="$(cli_managed_install_root "${candidate_channel}")"
      if [[ -x "${INSTALL_DIR}/${candidate_root}/current/happier" ]]; then
        fallback_channel="${candidate_channel}"
        fallback_root="${candidate_root}"
        break
      fi
    done
    if [[ -n "${fallback_channel}" ]]; then
      sync_cli_payload_reversion_shim "happier" "${fallback_root}"
      write_installer_marker_file_atomic "${INSTALL_DIR}/default-cli-release-channel.json" "{\"releaseChannel\":\"${fallback_channel}\"}"
    else
      rm -f "${INSTALL_DIR}/bin/happier" "${BIN_DIR}/happier" "${INSTALL_DIR}/default-cli-release-channel.json"
    fi
  fi

  if [[ "${PURGE_INSTALL_DIR}" == "1" ]]; then
    rm -rf "${INSTALL_DIR}"
  fi
  if [[ "${PRODUCT}" == "cli" ]]; then
    release_cli_payload_mutation_lock
    trap - EXIT
  fi

  success "${name} uninstalled."
  say "Tip: if your shell still can't find changes, run:"
  shell_command_cache_hint
  return 0
}

read_installer_marker_file() {
  local path="$1"
  if [[ ! -f "${path}" ]]; then
    return 1
  fi
  local value=""
  IFS= read -r value < "${path}" || true
  printf '%s' "${value}"
}

is_valid_installer_version_id() {
  local value="$1"
  (( ${#value} <= 200 )) && [[ "${value}" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]*$ ]]
}

CLI_PAYLOAD_MUTATION_LOCK_PATH=""

release_cli_payload_mutation_lock() {
  if [[ -n "${CLI_PAYLOAD_MUTATION_LOCK_PATH}" ]]; then
    rmdir "${CLI_PAYLOAD_MUTATION_LOCK_PATH}" 2>/dev/null || true
    CLI_PAYLOAD_MUTATION_LOCK_PATH=""
  fi
}

acquire_cli_payload_mutation_lock() {
  local install_root="$1"
  local lock_path="${install_root}.mutation.lock"
  local attempt=0 holder_pid probe_error

  while ! mkdir "${lock_path}" 2>/dev/null; do
    if [[ -d "${lock_path}" ]] && [[ -n "$(find "${lock_path}" -mmin +10 -prune -print 2>/dev/null || true)" ]]; then
      rmdir "${lock_path}" 2>/dev/null || true
      continue
    fi
    if [[ -f "${lock_path}" && ! -L "${lock_path}" ]]; then
      # Released 0.2 wrote a compact JSON PID record. A denied signal probe still means held.
      holder_pid="$(sed -nE 's/^\{"pid":([1-9][0-9]*),"token":"[0-9a-f-]+","acquiredAt":[0-9]+\}$/\1/p' "${lock_path}" 2>/dev/null || true)"
      if [[ -n "$(find "${lock_path}" -type f -mmin +9 -prune -print 2>/dev/null || true)" ]] ||
        { [[ "${holder_pid}" =~ ^[1-9][0-9]{0,9}$ ]] && (( holder_pid <= 2147483647 )) &&
          probe_error="$(LC_ALL=C kill -0 "${holder_pid}" 2>&1 || true)" &&
          [[ "${probe_error}" == *"No such process" ]]; }; then
        # A concurrent 0.3 installer may already have put its directory here.
        if rm -f -- "${lock_path}" 2>/dev/null; then continue; fi
      fi
    fi
    attempt=$((attempt + 1))
    if (( attempt >= 600 )); then
      echo "Timed out waiting for first-party payload mutation lock: ${lock_path}" >&2
      return 1
    fi
    sleep 0.25
  done

  CLI_PAYLOAD_MUTATION_LOCK_PATH="${lock_path}"
}

write_installer_marker_file_atomic() {
  local path="$1"
  local value="$2"
  local temporary_path="${path}.tmp-$$-${RANDOM}"
  local backup_path="${path}.bak-$$-${RANDOM}"
  local had_existing_marker=0

  rm -f "${backup_path}" || true
  if ! (umask 077 && printf '%s\n' "${value}" > "${temporary_path}"); then
    rm -f "${temporary_path}" || true
    return 1
  fi
  if [[ -e "${path}" || -L "${path}" ]]; then
    if ! mv "${path}" "${backup_path}"; then
      rm -f "${temporary_path}" || true
      return 1
    fi
    had_existing_marker=1
  fi
  if ! mv "${temporary_path}" "${path}"; then
    rm -f "${temporary_path}" || true
    if (( had_existing_marker != 0 )); then
      mv "${backup_path}" "${path}" || true
    fi
    return 1
  fi
  if (( had_existing_marker != 0 )); then
    rm -f "${backup_path}" || true
  fi
}

sync_installer_version_pointer_atomic() {
  local pointer_path="$1"
  local relative_target="$2"
  local temporary_path="${pointer_path}.tmp-$$-${RANDOM}"
  local backup_path="${pointer_path}.bak-$$-${RANDOM}"
  local had_existing_pointer=0

  rm -rf "${temporary_path}" || true
  rm -rf "${backup_path}" || true
  if ! ln -s "${relative_target}" "${temporary_path}"; then
    rm -rf "${temporary_path}" || true
    return 1
  fi
  if [[ -e "${pointer_path}" || -L "${pointer_path}" ]]; then
    if ! mv "${pointer_path}" "${backup_path}"; then
      rm -rf "${temporary_path}" || true
      return 1
    fi
    had_existing_pointer=1
  fi
  if ! mv "${temporary_path}" "${pointer_path}"; then
    rm -rf "${temporary_path}" || true
    if (( had_existing_pointer != 0 )); then
      mv "${backup_path}" "${pointer_path}" || true
    fi
    return 1
  fi
  if (( had_existing_pointer != 0 )); then
    rm -rf "${backup_path}" || true
  fi
}

restore_cli_payload_reversion_publications() {
  local install_root="$1"
  local current_version="$2"
  local previous_version="$3"
  local legacy_current_backup_path="${4:-}"
  local restore_failed=0

  if [[ -n "${legacy_current_backup_path}" && -d "${legacy_current_backup_path}" ]]; then
    rm -rf "${install_root}/current" || restore_failed=1
    mv "${legacy_current_backup_path}" "${install_root}/current" || restore_failed=1
    rm -f "${install_root}/current.version" || restore_failed=1
  elif [[ -n "${current_version}" && -d "${install_root}/versions/${current_version}" ]]; then
    sync_installer_version_pointer_atomic "${install_root}/current" "versions/${current_version}" || restore_failed=1
    write_installer_marker_file_atomic "${install_root}/current.version" "${current_version}" || restore_failed=1
  else
    rm -rf "${install_root}/current" || restore_failed=1
    rm -f "${install_root}/current.version" || restore_failed=1
  fi

  if [[ -n "${previous_version}" && -d "${install_root}/versions/${previous_version}" ]]; then
    sync_installer_version_pointer_atomic "${install_root}/previous" "versions/${previous_version}" || restore_failed=1
    write_installer_marker_file_atomic "${install_root}/previous.version" "${previous_version}" || restore_failed=1
  else
    rm -rf "${install_root}/previous" || restore_failed=1
    rm -f "${install_root}/previous.version" || restore_failed=1
  fi

  return "${restore_failed}"
}

cli_default_channel_matches_selected_channel() {
  [[ "${CHANNEL}" != "alpha" ]] || return 1
  local state_path="${INSTALL_DIR}/default-cli-release-channel.json"
  if [[ -f "${state_path}" ]]; then
    grep -Eq "\"releaseChannel\"[[:space:]]*:[[:space:]]*\"${CHANNEL}\"" "${state_path}"
    return $?
  fi
  [[ "${CHANNEL}" == "stable" ]]
}

sync_cli_payload_reversion_shim() {
  local shim_name="$1"
  local managed_root="$2"
  local install_shim_path="${INSTALL_DIR}/bin/${shim_name}"
  local path_shim_path="${BIN_DIR}/${shim_name}"

  mkdir -p "${INSTALL_DIR}/bin" "${BIN_DIR}"
  rm -f "${install_shim_path}" || true
  ln -sfn "${INSTALL_DIR}/${managed_root}/current/happier" "${install_shim_path}"
  rm -f "${path_shim_path}" || true
  ln -sfn "${install_shim_path}" "${path_shim_path}"
}

action_payload_reversion() {
  if [[ "${PRODUCT}" != "cli" ]]; then
    echo "Payload reversion is only supported for the CLI installer." >&2
    return 1
  fi

  local managed_root=""
  managed_root="$(cli_managed_install_root "${CHANNEL}")" || {
    echo "Unsupported CLI channel: ${CHANNEL}" >&2
    return 1
  }
  local shim_name=""
  shim_name="$(cli_shim_name "${CHANNEL}")" || {
    echo "Unsupported CLI shim channel: ${CHANNEL}" >&2
    return 1
  }

  local install_root="${INSTALL_DIR}/${managed_root}"
  if [[ ! -d "${install_root}" ]]; then
    echo "No previous ${shim_name} payload is available for reversion." >&2
    return 1
  fi
  if ! acquire_cli_payload_mutation_lock "${install_root}"; then
    return 1
  fi
  trap 'release_cli_payload_mutation_lock' EXIT

  local previous_version=""
  previous_version="$(read_installer_marker_file "${install_root}/previous.version" 2>/dev/null || true)"
  if [[ -z "${previous_version}" ]]; then
    echo "No previous ${shim_name} payload is available for reversion." >&2
    release_cli_payload_mutation_lock
    trap - EXIT
    return 1
  fi
  if ! is_valid_installer_version_id "${previous_version}"; then
    echo "Payload-reversion target marker contains an invalid version id: ${previous_version}" >&2
    release_cli_payload_mutation_lock
    trap - EXIT
    return 1
  fi

  local previous_dir="${install_root}/versions/${previous_version}"
  if [[ ! -x "${previous_dir}/happier" ]]; then
    echo "Payload-reversion target is missing or incomplete: ${previous_dir}" >&2
    release_cli_payload_mutation_lock
    trap - EXIT
    return 1
  fi

  local current_version=""
  current_version="$(read_installer_marker_file "${install_root}/current.version" 2>/dev/null || true)"
  if [[ -n "${current_version}" ]] && ! is_valid_installer_version_id "${current_version}"; then
    echo "Current version marker contains an invalid version id: ${current_version}" >&2
    release_cli_payload_mutation_lock
    trap - EXIT
    return 1
  fi
  local current_dir=""
  if [[ -n "${current_version}" ]]; then
    current_dir="${install_root}/versions/${current_version}"
  fi
  local legacy_current_backup_path=""
  if [[ -z "${current_version}" && -d "${install_root}/current" && ! -L "${install_root}/current" ]]; then
    legacy_current_backup_path="${install_root}/.current.payload-reversion-$$-${RANDOM}"
  fi

  local mutation_failed=0
  if [[ -n "${legacy_current_backup_path}" ]]; then
    mv "${install_root}/current" "${legacy_current_backup_path}" || mutation_failed=1
  fi
  if (( mutation_failed == 0 )); then
    sync_installer_version_pointer_atomic "${install_root}/current" "versions/${previous_version}" || mutation_failed=1
  fi
  if (( mutation_failed == 0 )); then
    write_installer_marker_file_atomic "${install_root}/current.version" "${previous_version}" || mutation_failed=1
  fi

  if (( mutation_failed == 0 )); then
    if [[ -n "${current_version}" && -d "${current_dir}" ]]; then
      sync_installer_version_pointer_atomic "${install_root}/previous" "versions/${current_version}" || mutation_failed=1
      if (( mutation_failed == 0 )); then
        write_installer_marker_file_atomic "${install_root}/previous.version" "${current_version}" || mutation_failed=1
      fi
    else
      rm -rf "${install_root}/previous" || mutation_failed=1
      rm -f "${install_root}/previous.version" || mutation_failed=1
    fi
  fi

  if (( mutation_failed != 0 )); then
    if ! restore_cli_payload_reversion_publications "${install_root}" "${current_version}" "${previous_version}" "${legacy_current_backup_path}"; then
      echo "Payload reversion failed and the prior pointer/marker state could not be completely restored." >&2
    else
      echo "Payload reversion failed; the prior pointer/marker state was restored." >&2
    fi
    release_cli_payload_mutation_lock
    trap - EXIT
    return 1
  fi

  sync_cli_payload_reversion_shim "${shim_name}" "${managed_root}" || mutation_failed=1
  if [[ "${shim_name}" != "happier" ]] && cli_default_channel_matches_selected_channel; then
    sync_cli_payload_reversion_shim "happier" "${managed_root}" || mutation_failed=1
  fi
  if (( mutation_failed != 0 )); then
    restore_cli_payload_reversion_publications "${install_root}" "${current_version}" "${previous_version}" "${legacy_current_backup_path}" || true
    sync_cli_payload_reversion_shim "${shim_name}" "${managed_root}" || true
    if [[ "${shim_name}" != "happier" ]] && cli_default_channel_matches_selected_channel; then
      sync_cli_payload_reversion_shim "happier" "${managed_root}" || true
    fi
    release_cli_payload_mutation_lock
    trap - EXIT
    echo "Payload reversion failed while publishing CLI shims; the prior payload state was restored." >&2
    return 1
  fi

  if [[ -n "${legacy_current_backup_path}" ]]; then
    rm -rf "${legacy_current_backup_path}" || true
  fi
  release_cli_payload_mutation_lock
  trap - EXIT
  success "Selected previous ${shim_name} payload ${previous_version} for pre-activation release QA."
  say "Tip: if your shell still can't find changes, run:"
  shell_command_cache_hint
  return 0
}

tar_extract_gz() {
  local archive_path="$1"
  local dest_dir="$2"
  mkdir -p "${dest_dir}"
  # GNU tar on Linux emits noisy, non-actionable warnings when extracting archives created by bsdtar/libarchive:
  #   "Ignoring unknown extended header keyword 'LIBARCHIVE.xattr...'"
  # GNU tar run as root restores archive owners unless told not to. BSD tar
  # (the macOS implementation) does not restore them unless -p is requested and
  # rejects GNU's --no-same-owner flag, so select only the flavor-specific flag.
  if tar --version 2>/dev/null | grep -qi 'gnu tar'; then
    if [[ "${VERBOSE_MODE}" == "1" ]]; then
      tar --no-same-owner -xzf "${archive_path}" -C "${dest_dir}"
      return
    fi
    tar --no-same-owner -xzf "${archive_path}" -C "${dest_dir}" 2> >(grep -v -E "^tar: Ignoring unknown extended header keyword" >&2 || true)
    return
  fi
  # The warning filter is only needed for GNU tar. Keeping BSD tar on its
  # native invocation also avoids process-substitution differences in Bash 3.2.
  tar -xzf "${archive_path}" -C "${dest_dir}"
}

normalize_channel() {
  local raw="${1:-}"
  case "${raw}" in
    ""|stable) echo "stable" ;;
    preview) echo "preview" ;;
    alpha) echo "alpha" ;;
    publicdev|dev) echo "publicdev" ;;
    *) echo "${raw}" ;;
  esac
}

rolling_suffix_for_channel() {
  case "$1" in
    stable) echo "stable" ;;
    preview) echo "preview" ;;
    alpha) echo "alpha" ;;
    publicdev) echo "dev" ;;
    *) return 1 ;;
  esac
}

default_release_asset_version_regex() {
  case "$1" in
    preview) printf '%s' '[^-]+-preview([.][0-9A-Za-z.+-]+)?' ;;
    alpha) printf '%s' '[^-]+-alpha([.][0-9A-Za-z.+-]+)?' ;;
    publicdev) printf '%s' '[^-]+-dev([.][0-9A-Za-z.+-]+)?' ;;
    *) printf '%s' '[^-]+' ;;
  esac
}

display_channel_label() {
  case "$1" in
    publicdev|dev) echo "dev" ;;
    *) echo "$1" ;;
  esac
}

normalize_installer_boolean() {
  local raw
  raw="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  case "${raw}" in
    1|true|yes|on) echo "1" ;;
    0|false|no|off|'') echo "0" ;;
    *)
      echo "Invalid boolean value '${1}' for background service installation. Expected 0/1, true/false, yes/no, or on/off." >&2
      exit 1
      ;;
  esac
}

is_folder_of_another_happier() {
  local folder="$1"
  [[ -n "${folder}" ]] || return 1
  [[ -e "${folder}/cli/current" || -e "${folder}/cli-preview/current" || -e "${folder}/cli-dev/current" ]] \
    || grep -q '"machineIdByServerId' "${folder}/settings.json" 2>/dev/null
}

default_daemon_install_choice() {
  if [[ "${NONINTERACTIVE}" == "1" ]]; then
    echo "0"
    return
  fi
  # Beside an installed service only stable suggests changing what starts automatically.
  # Alpha's service is always its own, so it never replaces another one.
  if [[ "${1:-0}" == "1" && "${CHANNEL}" != "stable" ]]; then
    echo "0"
    return
  fi
  echo "1"
}

prompt_for_daemon_install_choice() {
  local default_choice="$1"
  local has_existing_services="${2:-0}"

  if ! installer_can_prompt; then
    echo "0"
    return
  fi

  local channel_label
  channel_label="$(display_channel_label "${CHANNEL}")"
  local default_hint="y/N"
  local recommended_note="recommended: no"
  if [[ "${default_choice}" == "1" ]]; then
    default_hint="Y/n"
    recommended_note="recommended: yes"
  fi

  while true; do
    local prompt_text=""
    if [[ "${has_existing_services}" == "1" ]]; then
      prompt_text="Update background service startup after installing the ${channel_label} release-channel CLI?"
    else
      prompt_text="Install background service for automatic startup on the ${channel_label} release-channel?"
    fi
    printf '%s [%s] (%s) ' \
      "${prompt_text}" \
      "${default_hint}" \
      "${recommended_note}" >/dev/tty
    local answer=""
    if ! IFS= read -r answer </dev/tty; then
      echo "0"
      return
    fi
    answer="$(printf '%s' "${answer}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
    case "${answer}" in
      '')
        echo "${default_choice}"
        return
        ;;
      y|yes)
        echo "1"
        return
        ;;
      n|no)
        echo "0"
        return
        ;;
    esac
    warn "Please answer yes or no."
  done
}

resolve_with_daemon_choice() {
  local services_json="${1:-}"

  if [[ "${PRODUCT}" != "cli" ]] || [[ "${ACTION}" != "install" ]]; then
    echo "0"
    return
  fi

  if [[ "${WITH_DAEMON_EXPLICIT}" == "1" ]]; then
    normalize_installer_boolean "${WITH_DAEMON}"
    return
  fi

  local has_existing_services="0"
  if background_service_inventory_is_supported "${services_json}" && ! background_service_inventory_is_empty "${services_json}"; then
    has_existing_services="1"
  fi
  local default_choice
  default_choice="$(default_daemon_install_choice "${has_existing_services}")"

  if [[ "${NONINTERACTIVE}" == "1" ]]; then
    if [[ "${has_existing_services}" == "1" ]]; then
      echo "1"
      return
    fi
    echo "${default_choice}"
    return
  fi

  if [[ "${has_existing_services}" == "1" ]] && background_service_inventory_has_matching_default_following "${services_json}"; then
    echo "0"
    return
  fi

  prompt_for_daemon_install_choice "${default_choice}" "${has_existing_services}"
}

invoke_installer_command_with_daemon_service_context() {
  local cli_bin="$1"
  shift

  local channel_label=""
  channel_label="$(display_channel_label "${CHANNEL}")"
  local installer_strategy="${HAPPIER_INSTALLER_DAEMON_SERVICE_STRATEGY:-}"

  local -a env_cmd=(env
    "HAPPIER_PUBLIC_RELEASE_CHANNEL=${channel_label}"
    "HAPPIER_DAEMON_SERVICE_CHANNEL=${channel_label}"
    ${installer_strategy:+"HAPPIER_INSTALLER_DAEMON_SERVICE_STRATEGY=${installer_strategy}"}
  )
  if [[ "${CHANNEL}" != "alpha" || -n "${HAPPIER_HOME_DIR:-}" ]]; then
    env_cmd+=("HAPPIER_HOME_DIR=${STATE_HOME_DIR}")
  fi
  if [[ -n "${HAPPIER_NONINTERACTIVE:-}" ]]; then
    env_cmd+=("HAPPIER_NONINTERACTIVE=${HAPPIER_NONINTERACTIVE}")
  fi
  env_cmd+=("${cli_bin}")
  if [[ $# -gt 0 ]]; then
    env_cmd+=("$@")
  fi

  "${env_cmd[@]}"
}

read_installed_background_service_inventory_json() {
  local cli_bin="$1"
  invoke_installer_command_with_daemon_service_context "${cli_bin}" service list --json 2>/dev/null || true
}

doctor_repair_preflight_looks_like_plain_doctor_report() {
  local output="${1:-}"
  printf '%s' "${output}" | grep -Eq 'Happier CLI Doctor'
}

read_background_service_preflight_json() {
  local cli_bin="$1"
  local repair_json=""
  local repair_error=""
  local repair_status=0
  local repair_error_path=""

  DOCTOR_REPAIR_PREFLIGHT_SUPPORTED="0"
  repair_error_path="$(mktemp)"
  set +e
  repair_json="$(invoke_installer_command_with_daemon_service_context "${cli_bin}" doctor repair --json 2>"${repair_error_path}")"
  repair_status=$?
  set -e
  repair_error="$(cat "${repair_error_path}" 2>/dev/null || true)"
  rm -f "${repair_error_path}" >/dev/null 2>&1 || true

  if doctor_repair_preflight_looks_like_plain_doctor_report "${repair_json}" \
    || doctor_repair_preflight_looks_like_plain_doctor_report "${repair_error}"; then
    read_installed_background_service_inventory_json "${cli_bin}"
    return
  fi

  if [[ "${repair_status}" -ne 0 ]] && installer_command_failure_looks_unsupported "${repair_error}"; then
    read_installed_background_service_inventory_json "${cli_bin}"
    return
  fi

  if background_service_inventory_json_is_supported "${repair_json}"; then
    DOCTOR_REPAIR_PREFLIGHT_SUPPORTED="1"
    printf '%s' "${repair_json}"
    return
  fi

  read_installed_background_service_inventory_json "${cli_bin}"
}

print_background_service_report_text_if_supported() {
  local cli_bin="$1"

  if [[ "${DOCTOR_REPAIR_PREFLIGHT_SUPPORTED:-0}" != "1" ]]; then
    return
  fi

  # When the installer has a controlling tty (even if stdin is a pipe from
  # `curl | bash`), hand off to the CLI's interactive `doctor repair` with
  # stdin redirected from /dev/tty so it can render the report AND prompt the
  # user for each finding. Otherwise fall back to the read-only report, which
  # prints the CTA `To handle these interactively: happier doctor repair`
  # footer so the user still knows the next step.
  if installer_can_prompt; then
    invoke_installer_command_with_daemon_service_context "${cli_bin}" doctor repair </dev/tty || true
  else
    invoke_installer_command_with_daemon_service_context "${cli_bin}" doctor repair --report-only 2>/dev/null || true
  fi
}

installer_command_failure_looks_unsupported() {
  local output="${1:-}"
  printf '%s' "${output}" | grep -Eqi "unknown (option|command|subcommand)|invalid option|usage: happier <command>|does not support"
}

background_service_install_manual_command() {
  local cli_bin="$1"
  printf '%s service install' "${cli_bin}"
}

run_background_service_install_compatibly() {
  local cli_bin="$1"
  local tmp_output=""
  tmp_output="$(mktemp)"
  if invoke_installer_command_with_daemon_service_context "${cli_bin}" service install --yes >"${tmp_output}" 2>&1; then
    rm -f "${tmp_output}" >/dev/null 2>&1 || true
    return 0
  fi

  local install_output=""
  install_output="$(cat "${tmp_output}" 2>/dev/null || true)"
  if installer_command_failure_looks_unsupported "${install_output}"; then
    if invoke_installer_command_with_daemon_service_context "${cli_bin}" service install >"${tmp_output}" 2>&1; then
      rm -f "${tmp_output}" >/dev/null 2>&1 || true
      return 0
    fi
    install_output="$(cat "${tmp_output}" 2>/dev/null || true)"
  fi

  printf '%s\n' "${install_output}" >&2
  rm -f "${tmp_output}" >/dev/null 2>&1 || true
  return 1
}

run_background_service_repair_if_supported() {
  local cli_bin="$1"
  if [[ "${DOCTOR_REPAIR_PREFLIGHT_SUPPORTED:-0}" != "1" ]]; then
    return 2
  fi
  local tmp_output=""
  tmp_output="$(mktemp)"
  if invoke_installer_command_with_daemon_service_context "${cli_bin}" doctor repair --yes >"${tmp_output}" 2>&1; then
    rm -f "${tmp_output}" >/dev/null 2>&1 || true
    return 0
  fi

  local repair_output=""
  repair_output="$(cat "${tmp_output}" 2>/dev/null || true)"
  rm -f "${tmp_output}" >/dev/null 2>&1 || true
  if installer_command_failure_looks_unsupported "${repair_output}"; then
    return 2
  fi

  printf '%s' "${repair_output}" >&2
  return 1
}

daemon_service_operations_are_explicitly_disabled() {
  if [[ "${WITH_DAEMON_EXPLICIT}" != "1" ]]; then
    return 1
  fi

  local daemon_choice
  daemon_choice="$(normalize_installer_boolean "${WITH_DAEMON}")"
  [[ "${daemon_choice}" == "0" ]]
}

should_read_background_service_preflight() {
  if [[ "${PRODUCT}" != "cli" ]] || [[ "${ACTION}" != "install" ]]; then
    return 1
  fi

  # The legacy preflight inventories every namespace. Alpha's service
  # installation goes through its own CLI, with no shared-default prompt.
  if [[ "${CHANNEL}" == "alpha" ]] || daemon_service_operations_are_explicitly_disabled; then
    return 1
  fi

  return 0
}

background_service_inventory_is_supported() {
  local services_json="$1"
  background_service_inventory_json_is_supported "${services_json}"
}

background_service_inventory_json_is_supported() {
  local services_json="$1"
  if [[ -z "${services_json}" ]]; then
    return 1
  fi

  # Fail closed: the preflight must be a single JSON object emitted on stdout.
  # Older CLIs can interpret `doctor repair ...` as `doctor ...` and print a large
  # report that includes JSON fragments; don't treat that as supported.
  local trimmed=""
  trimmed="$(trim_installer_text "${services_json}")"
  if [[ -z "${trimmed}" ]]; then
    return 1
  fi
  [[ "${trimmed}" == \{* ]] || return 1
  [[ "${trimmed}" == *\} ]] || return 1

  printf '%s' "${trimmed}" | grep -Eq '"(entries|services|existingServices)"[[:space:]]*:'
}

background_service_inventory_is_empty() {
  local services_json="$1"
  background_service_inventory_json_is_empty "${services_json}"
}

doctor_repair_report_is_expected_guided_setup_state() {
  local services_json="$1"
  background_service_inventory_is_empty "${services_json}" || return 1

  local compact_json=""
  compact_json="$(printf '%s' "${services_json}" | tr '\n' ' ')"
  printf '%s' "${compact_json}" | grep -Eq '"report"[[:space:]]*:' || return 1
  printf '%s' "${compact_json}" | grep -Eq '"findings"[[:space:]]*:' || return 1
  printf '%s' "${compact_json}" | grep -Eq '"manualWarnings"[[:space:]]*:[[:space:]]*\[[[:space:]]*"' && return 1

  local saw_guided_setup_finding="0"
  local kind=""
  local kinds=""
  kinds="$(printf '%s' "${compact_json}" | grep -oE '"kind"[[:space:]]*:[[:space:]]*"[^"]+"' | sed -E 's/.*"([^"]+)"[[:space:]]*$/\1/' || true)"
  while IFS= read -r kind; do
    [[ -n "${kind}" ]] || continue
    case "${kind}" in
      no_active_stack_yet|no_servers_configured|auth_missing_for_profile|machine_not_registered_for_profile)
        saw_guided_setup_finding="1"
        ;;
      automatic_startup_missing|run-setup|run-auth-login|register-machine|background-service-plan|install-default-following-service)
        ;;
      *)
        return 1
        ;;
    esac
  done <<< "${kinds}"

  [[ "${saw_guided_setup_finding}" == "1" ]]
}

background_service_inventory_json_is_empty() {
  local services_json="$1"
  if [[ -z "${services_json}" ]]; then
    return 0
  fi
  local trimmed=""
  trimmed="$(trim_installer_text "${services_json}")"
  [[ -z "${trimmed}" ]] || printf '%s' "${trimmed}" | grep -Eq '"(entries|services|existingServices)"[[:space:]]*:[[:space:]]*\[[[:space:]]*\]'
}

background_service_inventory_has_default_following() {
  local services_json="$1"
  background_service_inventory_json_has_default_following "${services_json}"
}

background_service_inventory_json_has_default_following() {
  local services_json="$1"
  printf '%s' "${services_json}" | grep -Eq '"targetMode"[[:space:]]*:[[:space:]]*"default-following"'
}

background_service_inventory_daemon_is_running() {
  local services_json="$1"
  printf '%s' "${services_json}" | grep -Eq '"daemonRunning"[[:space:]]*:[[:space:]]*true'
}

background_service_inventory_default_following_channel() {
  local services_json="$1"
  local compact_json=""
  compact_json="$(printf '%s' "${services_json}" | tr '\n' ' ')"
  local entry_jsons=""
  entry_jsons="$(printf '%s' "${compact_json}" | grep -oE '\{[^{}]*"targetMode"[[:space:]]*:[[:space:]]*"default-following"[^{}]*\}' || true)"
  while IFS= read -r entry_json; do
    if [[ -z "${entry_json}" ]]; then
      continue
    fi
    local service_channel=""
    service_channel="$(json_first_string_value "${entry_json}" 'releaseChannel')"
    if [[ -n "${service_channel}" ]]; then
      display_channel_label "${service_channel}"
      return
    fi
  done <<< "${entry_jsons}"
}

background_service_inventory_has_matching_default_following() {
  local services_json="$1"

  # Prefer the explicit boolean computed by `doctor repair --json` when available, as
  # parsing nested JSON reliably in pure shell is brittle.
  local repair_match=""
  repair_match="$(json_first_boolean_value "${services_json}" 'defaultFollowingMatchesSelectedReleaseChannel')"
  if [[ "${repair_match}" == "true" ]]; then
    return 0
  fi
  if [[ "${repair_match}" == "false" ]]; then
    return 1
  fi

  local current_channel_label=""
  current_channel_label="$(display_channel_label "${CHANNEL}")"
  local default_channel_label=""
  default_channel_label="$(background_service_inventory_default_following_channel "${services_json}")"
  [[ -n "${default_channel_label}" ]] && [[ "${default_channel_label}" == "${current_channel_label}" ]]
}

background_service_inventory_has_system_services() {
  local services_json="$1"
  background_service_inventory_json_has_system_services "${services_json}"
}

background_service_inventory_json_has_system_services() {
  local services_json="$1"
  printf '%s' "${services_json}" | grep -Eq '"mode"[[:space:]]*:[[:space:]]*"system"'
}

background_service_repair_requires_sudo() {
  local services_json="$1"
  if [[ "$(detect_os)" != "linux" ]]; then
    return 1
  fi
  if [[ "$(id -u)" -eq 0 ]]; then
    return 1
  fi
  background_service_inventory_has_system_services "${services_json}"
}

background_service_repair_manual_command() {
  local cli_bin="$1"
  local services_json="$2"
  if background_service_repair_requires_sudo "${services_json}"; then
    printf 'sudo %s doctor repair --yes' "${cli_bin}"
    return
  fi
  printf '%s doctor repair --yes' "${cli_bin}"
}

json_first_string_value() {
  local json="$1"
  local key="$2"
  printf '%s' "${json}" | sed -nE "s/.*\"${key}\"[[:space:]]*:[[:space:]]*\"([^\"]*)\".*/\\1/p" | head -n 1
}

json_first_boolean_value() {
  local json="$1"
  local key="$2"
  printf '%s' "${json}" | sed -nE "s/.*\"${key}\"[[:space:]]*:[[:space:]]*(true|false|null).*/\\1/p" | head -n 1
}

trim_installer_text() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "${value}"
}

installer_has_controlling_tty() {
  if [[ ! -t 0 && ! -t 1 && ! -t 2 ]]; then
    return 1
  fi
  # Keep the probe's descriptors and stderr redirection out of the parent shell.
  if (exec 3<>/dev/tty) 2>/dev/null; then
    return 0
  fi
  return 1
}

# Single gate for every prompt the installer owns. `--yes`/`--non-interactive`
# (HAPPIER_NONINTERACTIVE=1) and a missing controlling tty both mean "do not
# ask"; callers then take the documented default, which never creates
# background-service state the user did not ask for.
installer_can_prompt() {
  if [[ "${NONINTERACTIVE}" == "1" ]]; then
    return 1
  fi
  installer_has_controlling_tty
}

resolve_existing_background_service_install_strategy() {
  local services_json="$1"

  if [[ "${PRODUCT}" != "cli" ]] || [[ "${ACTION}" != "install" ]]; then
    echo ""
    return
  fi

  if [[ "${NONINTERACTIVE}" == "1" ]]; then
    echo ""
    return
  fi

  if background_service_inventory_is_empty "${services_json}"; then
    echo ""
    return
  fi

  if ! installer_can_prompt; then
    echo "skip"
    return
  fi

  local replace_prompt="Existing background services detected. Replace them with this installation?"
  if background_service_inventory_has_default_following "${services_json}"; then
    replace_prompt="A default background service is already installed. Switch the managed default background service to this release-channel?"
  fi

  while true; do
    printf '%s [Y/n] (recommended: yes) ' "${replace_prompt}" >/dev/tty
    local replace_answer=""
    if ! IFS= read -r replace_answer </dev/tty; then
      echo ""
      return
    fi
    replace_answer="$(printf '%s' "${replace_answer}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
    case "${replace_answer}" in
      ''|y|yes)
        echo "replace-all"
        return
        ;;
      n|no)
        break
        ;;
    esac
    warn "Please answer yes or no."
  done

  if background_service_inventory_has_default_following "${services_json}"; then
    echo "skip"
    return
  fi

  while true; do
    printf 'Install an additional background service alongside the existing one(s)? [y/N] (recommended: no) ' >/dev/tty
    local add_answer=""
    if ! IFS= read -r add_answer </dev/tty; then
      echo "skip"
      return
    fi
    add_answer="$(printf '%s' "${add_answer}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
    case "${add_answer}" in
      y|yes)
        echo "add"
        return
        ;;
      ''|n|no)
        echo "skip"
        return
        ;;
    esac
    warn "Please answer yes or no."
  done
}

resolve_release_tag() {
  local product="$1"
  local channel="$2"
  local version="${3:-}"
  if [[ -n "${version}" ]]; then
    case "${product}" in
      cli|server|stack) echo "${product}-v${version}" ;;
      *) return 1 ;;
    esac
    return
  fi
  local suffix=""
  suffix="$(rolling_suffix_for_channel "${channel}")" || return 1
  case "${product}" in
    cli) echo "cli-${suffix}" ;;
    server) echo "server-${suffix}" ;;
    stack) echo "stack-${suffix}" ;;
    *) return 1 ;;
  esac
}

cli_managed_install_root() {
  case "$1" in
    stable) echo "cli" ;;
    preview) echo "cli-preview" ;;
    alpha) echo "cli-alpha" ;;
    publicdev) echo "cli-dev" ;;
    *) return 1 ;;
  esac
}

cli_shim_name() {
  case "$1" in
    stable) echo "happier" ;;
    preview) echo "hprev" ;;
    alpha) echo "halpha" ;;
    publicdev) echo "hdev" ;;
    *) return 1 ;;
  esac
}

server_managed_install_root() {
  case "$1" in
    stable) echo "server" ;;
    preview) echo "server-preview" ;;
    alpha) echo "server-alpha" ;;
    publicdev) echo "server-dev" ;;
    *) return 1 ;;
  esac
}

stack_managed_install_root() {
  case "$1" in
    stable) echo "stack" ;;
    preview) echo "stack-preview" ;;
    alpha) echo "stack-alpha" ;;
    publicdev) echo "stack-dev" ;;
    *) return 1 ;;
  esac
}

action_version() {
  local name
  name="$(resolve_install_name)"

  if [[ "${CHANNEL}" != "stable" && "${CHANNEL}" != "preview" && "${CHANNEL}" != "publicdev" && "${CHANNEL}" != "alpha" ]]; then
    echo "Invalid HAPPIER_CHANNEL='${CHANNEL}'. Expected stable, preview, dev, or alpha." >&2
    return 1
  fi

  local os=""
  local arch=""
  os="$(detect_os)"
  arch="$(detect_arch)"
  if [[ "${os}" == "unsupported" || "${arch}" == "unsupported" ]]; then
    echo "Unsupported platform: $(uname -s)/$(uname -m)" >&2
    return 1
  fi

  local tag=""
  local default_version_regex=""
  default_version_regex="$(default_release_asset_version_regex "${CHANNEL}")"
  local version_prefix="happier-v"
  local checksums_prefix="checksums-happier-v"
  if [[ "${PRODUCT}" == "server" ]]; then
    version_prefix="happier-server-v"
    checksums_prefix="checksums-happier-server-v"
  fi
  if [[ "${PRODUCT}" == "stack" ]]; then
    version_prefix="hstack-v"
    checksums_prefix="checksums-hstack-v"
  fi
  local checksums_regex="^${checksums_prefix}${default_version_regex}[.]txt$"
  if [[ -n "${INSTALL_VERSION}" ]]; then
    local requested_version_regex=""
    requested_version_regex="$(escape_regex_literal "${INSTALL_VERSION}")"
    checksums_regex="^${checksums_prefix}${requested_version_regex}[.]txt$"
  fi
  tag="$(resolve_release_tag "${PRODUCT}" "${CHANNEL}" "${INSTALL_VERSION}")" || {
    echo "Unsupported product/channel combination: ${PRODUCT}/${CHANNEL}" >&2
    return 1
  }

  local api_url="https://api.github.com/repos/${GITHUB_REPO}/releases/tags/${tag}"
  local release_json=""
  if [[ -z "${RELEASE_ASSETS_DIR}" ]]; then
    info "Fetching ${tag} release metadata..."
    if ! release_json="$(fetch_release_metadata_with_retry "${api_url}" "${name}")"; then
      return 1
    fi
  fi
  local checksums_source=""
  checksums_source="$(resolve_release_asset_source "${release_json}" "${checksums_regex}" || true)"
  if [[ -z "${checksums_source}" ]]; then
    echo "Unable to locate release assets for ${os}-${arch} on tag ${tag}." >&2
    return 1
  fi
  local checksums_name=""
  checksums_name="$(basename "${checksums_source}")"
  local version=""
  version="${checksums_name#"${checksums_prefix}"}"
  version="${version%.txt}"
  if [[ -z "${version}" || "${version}" == "${checksums_name}" ]]; then
    echo "Failed to infer release version from checksum asset: ${checksums_name}" >&2
    return 1
  fi
  local version_regex=""
  version_regex="$(escape_regex_literal "${version}")"
  local versioned_asset_regex="^${version_prefix}${version_regex}-${os}-${arch}[.]tar[.]gz$"
  local asset_source=""
  if [[ -z "${INSTALL_VERSION}" && ( "${CHANNEL}" == "stable" || "${CHANNEL}" == "preview" || "${CHANNEL}" == "alpha" ) ]]; then
    local rolling_prefix="${version_prefix%v}"
    local rolling_asset_regex="^${rolling_prefix}${os}-${arch}[.]tar[.]gz$"
    asset_source="$(resolve_release_asset_source "${release_json}" "${rolling_asset_regex}" || true)"
  fi
  if [[ -z "${asset_source}" ]]; then
    asset_source="$(resolve_release_asset_source "${release_json}" "${versioned_asset_regex}" || true)"
  fi
  if [[ -z "${asset_source}" ]]; then
    echo "Unable to locate release assets for ${os}-${arch} on tag ${tag}." >&2
    return 1
  fi

  say "${name} installer version check"
  say "- channel: $(display_channel_label "${CHANNEL}")"
  say "- product: ${PRODUCT}"
  say "- platform: ${os}-${arch}"
  say "- version: ${version}"
  return 0
}

usage() {
  cat <<'EOF'
Usage:
  curl -fsSL https://happier.dev/install | bash

Preview channel:
  curl -fsSL https://happier.dev/install | bash -s -- --channel preview
  curl -fsSL https://happier.dev/install | HAPPIER_CHANNEL=preview bash
  curl -fsSL https://happier.dev/install-preview | bash

Dev channel:
  curl -fsSL https://happier.dev/install | bash -s -- --channel dev
  curl -fsSL https://happier.dev/install | HAPPIER_CHANNEL=dev bash
  curl -fsSL https://happier.dev/install-dev | bash

Install alpha:
  curl -fsSL https://next.happier.dev/install-alpha | bash

Personal Home (0.3 preview; install the CLI, then create your Home interactively):
  curl -fsSL https://happier.dev/install | bash -s -- --channel preview
  hprev home create

Advanced/operator generic server runtime deployment (released compatibility):
  curl -fsSL https://happier.dev/install | bash -s -- --setup-relay
  curl -fsSL https://happier.dev/install | bash -s -- --channel dev --setup-relay

Unattended install (CI or scripted; never prompts, declines optional automatic startup):
  curl -fsSL https://happier.dev/install | bash -s -- --yes
  curl -fsSL https://happier.dev/install | HAPPIER_NONINTERACTIVE=1 bash

Options:
  --channel <stable|preview|dev|alpha>
  --stable
  --preview
  --dev
  --run <setup-relay|setup|auth-login|service-install|providers-setup>
  --setup-relay                 Advanced/operator generic server runtime deployment
  --with-daemon
  --without-daemon
  --check
  --version [version]
  --reinstall
  --restart
  --uninstall [--purge]
  --reset
  --yes, --non-interactive   (same as HAPPIER_NONINTERACTIVE=1)
  --verbose
  --debug
  -h, --help
EOF
}

RUN_ACTION_DEFAULT_ARGS=()
RUN_ACTION_ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --channel)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Missing value for --channel" >&2
        usage >&2
        exit 1
      fi
      CHANNEL="${2}"
      shift 2
      ;;
    --channel=*)
      CHANNEL="${1#*=}"
      if [[ -z "${CHANNEL}" ]]; then
        echo "Missing value for --channel" >&2
        usage >&2
        exit 1
      fi
      shift 1
      ;;
    --stable)
      CHANNEL="stable"
      shift 1
      ;;
    --preview)
      CHANNEL="preview"
      shift 1
      ;;
    --dev)
      CHANNEL="dev"
      shift 1
      ;;
    --with-daemon)
      WITH_DAEMON="1"
      WITH_DAEMON_EXPLICIT=1
      shift 1
      ;;
    --without-daemon)
      WITH_DAEMON="0"
      WITH_DAEMON_EXPLICIT=1
      shift 1
      ;;
    --run)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Missing value for --run" >&2
        usage >&2
        exit 1
      fi
      RUN_ACTION="${2}"
      shift 2
      ;;
    --run=*)
      RUN_ACTION="${1#*=}"
      if [[ -z "${RUN_ACTION}" ]]; then
        echo "Missing value for --run" >&2
        usage >&2
        exit 1
      fi
      shift 1
      ;;
    --setup-relay)
      RUN_ACTION="setup-relay"
      SETUP_RELAY_SHORTCUT="1"
      shift 1
      ;;
    --check)
      ACTION="check"
      shift 1
      ;;
    --version)
      if [[ $# -ge 2 && -n "${2:-}" && "${2}" != --* ]]; then
        INSTALL_VERSION="${2}"
        ACTION="install"
        shift 2
      else
        ACTION="version"
        shift 1
      fi
      ;;
    --version=*)
      INSTALL_VERSION="${1#*=}"
      ACTION="install"
      shift 1
      ;;
    --reinstall)
      ACTION="install"
      shift 1
      ;;
    --restart)
      ACTION="restart"
      shift 1
      ;;
    --uninstall)
      ACTION="uninstall"
      shift 1
      ;;
    --reset)
      ACTION="uninstall"
      PURGE_INSTALL_DIR="1"
      shift 1
      ;;
    --purge)
      PURGE_INSTALL_DIR="1"
      shift 1
      ;;
    -y|--yes|--non-interactive|--noninteractive)
      # Same switch as HAPPIER_NONINTERACTIVE=1. Keep the shell variable and the
      # environment variable in agreement so the installer AND every `happier`
      # command it invokes stay non-interactive.
      NONINTERACTIVE="1"
      export HAPPIER_NONINTERACTIVE="1"
      shift 1
      ;;
    --verbose)
      VERBOSE_MODE="1"
      shift 1
      ;;
    --debug)
      DEBUG_MODE="1"
      VERBOSE_MODE="1"
      shift 1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    --)
      shift 1
      RUN_ACTION_ARGS+=("$@")
      break
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

case "${ACTION}" in
  reinstall)
    ACTION="install"
    ;;
  install|version|check|restart|uninstall|payload-reversion)
    ;;
  *)
    echo "Unsupported HAPPIER_INSTALLER_ACTION '${ACTION}' for install.sh. Expected install, reinstall, version, check, restart, uninstall, or payload-reversion." >&2
    exit 1
    ;;
esac

CHANNEL="$(normalize_channel "${CHANNEL}")"
DEFAULT_INSTALL_DIR="$HOME/.happier"
if [[ "${CHANNEL}" == "alpha" ]]; then
  DEFAULT_INSTALL_DIR="$HOME/.happier-alpha"
  # Stable writes a folder of the person's choice into the shell. The alpha never shares it
  # (same signs as readHappierHomeDirOverride in cli-common).
  if is_folder_of_another_happier "${HAPPIER_HOME_DIR:-}"; then
    if [[ "${ACTION}" == "install" ]]; then
      echo "Another Happier uses ${HAPPIER_HOME_DIR}. The alpha keeps its own data in ${DEFAULT_INSTALL_DIR}." >&2
    fi
    unset HAPPIER_HOME_DIR
  fi
fi
INSTALL_DIR="${HAPPIER_INSTALL_DIR:-${DEFAULT_INSTALL_DIR}}"
STATE_HOME_DIR="${HAPPIER_HOME_DIR:-${INSTALL_DIR}}"

if [[ -n "${INSTALL_VERSION}" ]]; then
  validate_requested_install_version "${INSTALL_VERSION}" || {
    usage >&2
    exit 1
  }
fi

if [[ "${RUN_ACTION}" == "setup-relay" && ${#RUN_ACTION_DEFAULT_ARGS[@]} -eq 0 ]]; then
  RUN_ACTION_DEFAULT_ARGS=(--mode user --yes --channel "$(display_channel_label "${CHANNEL}")" --preserve-active-server)
fi

if [[ "${DEBUG_MODE}" == "1" ]]; then
  VERBOSE_MODE="1"
  set -x
fi

if [[ "${PRODUCT}" != "cli" && "${PRODUCT}" != "server" && "${PRODUCT}" != "stack" ]]; then
  echo "Invalid HAPPIER_PRODUCT='${PRODUCT}'. Expected cli, server, or stack." >&2
  exit 1
fi

resolve_installed_cli_invoker_for_channel() {
  local channel="$1"
  local shim_name=""
  shim_name="$(cli_shim_name "${channel}" 2>/dev/null || true)"
  if [[ -z "${shim_name}" ]]; then
    return 1
  fi

  local managed_root=""
  managed_root="$(cli_managed_install_root "${channel}" 2>/dev/null || true)"
  if [[ -n "${managed_root}" ]]; then
    local managed_bin="${INSTALL_DIR}/${managed_root}/current/happier"
    if [[ -x "${managed_bin}" ]]; then
      printf '%s' "${managed_bin}"
      return 0
    fi
  fi

  local installed_shim="${INSTALL_DIR}/bin/${shim_name}"
  if [[ -x "${installed_shim}" ]]; then
    printf '%s' "${installed_shim}"
    return 0
  fi

  local global_shim="${BIN_DIR}/${shim_name}"
  if [[ -x "${global_shim}" ]]; then
    printf '%s' "${global_shim}"
    return 0
  fi

  local from_path=""
  from_path="$(command -v "${shim_name}" 2>/dev/null || true)"
  if [[ -n "${from_path}" ]] && [[ -x "${from_path}" ]]; then
    printf '%s' "${from_path}"
    return 0
  fi

  return 1
}

setup_relay_install_flag_supported_by_help() {
  local help_output="$1"
  local flag="$2"
  printf '%s\n' "${help_output}" | grep -Fq -- "${flag}"
}

filter_supported_setup_relay_default_args() {
  local cli_bin="$1"
  shift

  local help_output=""
  help_output="$("${cli_bin}" relay host install --help 2>/dev/null || true)"
  if [[ -z "${help_output}" ]]; then
    printf '%s\n' "$@"
    return 0
  fi

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --mode|--channel)
        local flag="$1"
        local value="${2:-}"
        if setup_relay_install_flag_supported_by_help "${help_output}" "${flag}"; then
          printf '%s\n' "${flag}"
          printf '%s\n' "${value}"
        fi
        shift 2
        ;;
      --yes|--preserve-active-server)
        if setup_relay_install_flag_supported_by_help "${help_output}" "$1"; then
          printf '%s\n' "$1"
        fi
        shift 1
        ;;
      *)
        printf '%s\n' "$1"
        shift 1
        ;;
    esac
  done
}

# Root help is asked for once per surface check; a real CLI start-up is slow
# enough that repeating it on the first-run path is worth avoiding.
INSTALLED_CLI_ROOT_HELP_BIN=""
INSTALLED_CLI_ROOT_HELP=""

installed_cli_root_help() {
  local cli_bin="$1"
  if [[ "${INSTALLED_CLI_ROOT_HELP_BIN}" != "${cli_bin}" ]]; then
    INSTALLED_CLI_ROOT_HELP="$("${cli_bin}" --help 2>/dev/null || true)"
    INSTALLED_CLI_ROOT_HELP_BIN="${cli_bin}"
  fi
  printf '%s\n' "${INSTALLED_CLI_ROOT_HELP}"
}

# Single owner for "does the installed CLI actually expose this command surface?".
# Older CLI builds let an unknown subcommand fall through into the default
# "start a session" path, which can prompt for authentication, so every
# installer-initiated invocation checks the CLI's own help first.
installed_cli_supports_command_surface() {
  local cli_bin="$1"
  local required_subcommand="$2"

  local help_output=""
  if [[ "${required_subcommand}" == "relay" ]]; then
    help_output="$("${cli_bin}" relay --help 2>/dev/null || true)"
  else
    help_output="$(installed_cli_root_help "${cli_bin}")"
  fi

  local help_prefix=""
  help_prefix="$(basename "${cli_bin}" 2>/dev/null || true)"
  if [[ -z "${help_prefix}" ]]; then
    help_prefix="happier"
  fi

  printf '%s\n' "${help_output}" | grep -Eq "^[[:space:]]*(${help_prefix}|happier)[[:space:]]+${required_subcommand}\\b"
}

run_post_install_action() {
  local cli_bin="$1"

  if [[ "${PRODUCT}" != "cli" ]]; then
    echo "--run is only supported when installing the CLI." >&2
    return 1
  fi

  local op="${RUN_ACTION}"
  local -a cmd=()
  local required_subcommand=""
  case "${op}" in
    home-create)
      cmd=(home create)
      required_subcommand="home"
      ;;
    machine-enroll)
      cmd=(machine enroll)
      required_subcommand="machine"
      ;;
    setup-relay|relay-host-install)
      cmd=(relay host install)
      required_subcommand="relay"
      ;;
    setup)
      cmd=(setup)
      required_subcommand="setup"
      ;;
    auth-login)
      cmd=(auth login)
      required_subcommand="auth"
      ;;
    service-install|daemon-install)
      cmd=(service install)
      required_subcommand="service"
      ;;
    providers-setup)
      cmd=(providers setup)
      required_subcommand="providers"
      ;;
    *)
      echo "Unknown --run action: ${op}" >&2
      echo "Expected one of: home-create, machine-enroll, setup-relay, setup, auth-login, service-install, providers-setup" >&2
      return 1
      ;;
  esac

  if [[ -n "${required_subcommand}" ]]; then
    if ! installed_cli_supports_command_surface "${cli_bin}" "${required_subcommand}"; then
      echo "Installed Happier CLI does not support the '${required_subcommand}' command surface required for --run ${op}." >&2
      echo "Update your Happier CLI (or switch installer channel) and try again." >&2
      return 1
    fi
  fi

  local -a args=()
  if [[ ${#RUN_ACTION_DEFAULT_ARGS[@]} -gt 0 ]]; then
    if [[ "${op}" == "setup-relay" ]]; then
      while IFS= read -r arg; do
        args+=("${arg}")
      done < <(filter_supported_setup_relay_default_args "${cli_bin}" "${RUN_ACTION_DEFAULT_ARGS[@]}")
    else
      args+=("${RUN_ACTION_DEFAULT_ARGS[@]}")
    fi
  fi
  if [[ ${#RUN_ACTION_ARGS[@]} -gt 0 ]]; then
    args+=("${RUN_ACTION_ARGS[@]}")
  fi

  local -a command_args=("${cmd[@]}")
  if [[ ${#args[@]} -gt 0 ]]; then
    command_args+=("${args[@]}")
  fi

  # After the installer's own welcome, setup continues the planet instead of
  # replaying its intro. The prefix assignment scopes the marker to this child.
  if [[ "${op}" == "setup" ]] && [[ "${INSTALLER_WELCOME_SHOWN}" == "1" ]]; then
    HAPPIER_INSTALLER_WELCOME_SHOWN="1" invoke_installer_command_with_daemon_service_context "${cli_bin}" "${command_args[@]}"
    return
  fi
  invoke_installer_command_with_daemon_service_context "${cli_bin}" "${command_args[@]}"
}

# `happier setup` is the CLI's own guided first run. The installer hands off to
# it after the binary is ready; every question a first run needs to ask belongs
# to the CLI. These helpers decide only whether to hand off and what to leave on
# screen.

# Whether this computer already has an account on its active server. Ask the CLI
# instead of re-deriving credential paths here: which credential file counts
# depends on the active server profile, and that is the CLI's to own.
POST_INSTALL_MACHINE_IS_CONFIGURED="0"
# Whether guided setup has already been completed during this installer run.
POST_INSTALL_SETUP_IS_DONE="0"

read_post_install_machine_configuration_state() {
  local cli_bin="$1"

  POST_INSTALL_MACHINE_IS_CONFIGURED="0"
  if [[ "${PRODUCT}" != "cli" ]] || [[ "${ACTION}" != "install" ]]; then
    return 0
  fi
  if ! installed_cli_supports_command_surface "${cli_bin}" "auth"; then
    return 0
  fi

  local status_json=""
  status_json="$(invoke_installer_command_with_daemon_service_context "${cli_bin}" auth status --json 2>/dev/null || true)"
  if printf '%s' "${status_json}" | grep -Eq '"authenticated"[[:space:]]*:[[:space:]]*true' \
    && printf '%s' "${status_json}" | grep -Eq '"machineRegistered"[[:space:]]*:[[:space:]]*true'; then
    POST_INSTALL_MACHINE_IS_CONFIGURED="1"
  fi
  return 0
}

# Hand off only when a person is actually watching. `--yes`,
# `--non-interactive`, HAPPIER_NONINTERACTIVE=1 and a missing controlling tty
# all mean "decline optional setup", exactly like the background-service prompt.
# An already-configured machine is left alone: a re-install is not a first run,
# and `happier setup` would walk it through daemon and agent setup again.
should_hand_off_to_guided_setup() {
  local cli_bin="$1"

  [[ "${PRODUCT}" == "cli" ]] || return 1
  [[ "${ACTION}" == "install" ]] || return 1
  [[ "${POST_INSTALL_MACHINE_IS_CONFIGURED}" != "1" ]] || return 1
  installer_can_prompt || return 1
  installed_cli_supports_command_surface "${cli_bin}" "setup"
}

# Guided setup chooses the Home and then installs the background service for it. Until then the service has no Home
# to serve and the CLI refuses it. A service that is already here keeps its own update path.
guided_setup_installs_background_service() {
  local cli_bin="$1"
  local services_json="$2"

  if background_service_inventory_is_supported "${services_json}" && ! background_service_inventory_is_empty "${services_json}"; then
    return 1
  fi
  read_post_install_machine_configuration_state "${cli_bin}"
  [[ "${POST_INSTALL_MACHINE_IS_CONFIGURED}" != "1" ]] || return 1
  if [[ -n "${RUN_ACTION}" ]]; then
    [[ "${RUN_ACTION}" == "setup" ]]
    return
  fi
  should_hand_off_to_guided_setup "${cli_bin}"
}

# The one-liner must never end on a version string. Name the commands that take
# the user forward from wherever this install actually left them -- and never
# point an already-configured machine back at setup.
print_post_install_get_started() {
  local cli_name="$1"

  echo
  say "${COLOR_BOLD}Get started${COLOR_RESET}"
  if [[ "${POST_INSTALL_SETUP_IS_DONE}" != "1" ]]; then
    printf '  %-20s %s\n' "${cli_name} setup" "Connect this computer and sign in"
  fi
  say "  In the app, browser or phone: New session"
  say "  Choose this computer and a project. Keep this computer running."
  printf '  %-20s %s\n' "${cli_name}" "Start from this terminal"
  printf '  %-20s %s\n' "${cli_name} status" "Check this computer's connection"
}

if [[ "${ACTION}" == "check" ]]; then
  action_check
  exit $?
fi
if [[ "${ACTION}" == "version" ]]; then
  action_version
  exit $?
fi
if [[ "${ACTION}" == "restart" ]]; then
  action_restart
  exit $?
fi
if [[ "${ACTION}" == "uninstall" ]]; then
  action_uninstall
  exit $?
fi
if [[ "${ACTION}" == "payload-reversion" ]]; then
  action_payload_reversion
  exit $?
fi

if [[ -n "${RUN_ACTION}" ]]; then
  if [[ "${PRODUCT}" != "cli" ]]; then
    echo "--run is only supported when installing the CLI." >&2
    exit 1
  fi
  if [[ "${ACTION}" != "install" ]]; then
    echo "--run cannot be combined with installer actions like --check/--version/--uninstall." >&2
    exit 1
  fi
  INSTALLED_CLI_BIN="$(resolve_installed_cli_invoker_for_channel "${CHANNEL}" 2>/dev/null || true)"
  if [[ -n "${INSTALLED_CLI_BIN}" && ! ( "${SETUP_RELAY_SHORTCUT}" == "1" && "${RUN_ACTION}" == "setup-relay" ) ]]; then
    run_post_install_action "${INSTALLED_CLI_BIN}"
    exit $?
  fi
fi

if [[ "${CHANNEL}" != "stable" && "${CHANNEL}" != "preview" && "${CHANNEL}" != "publicdev" && "${CHANNEL}" != "alpha" ]]; then
  echo "Invalid HAPPIER_CHANNEL='${CHANNEL}'. Expected stable, preview, dev, or alpha." >&2
  exit 1
fi

sha256_file() {
  local path="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$path" | awk '{print $1}'
    return
  fi
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$path" | awk '{print $1}'
    return
  fi
  echo "Neither sha256sum nor shasum is available." >&2
  exit 1
}

# Earlier versions can't check a .minisig2 file.
is_minisign_2() {
  [[ "$("$1" -v 2>/dev/null || true)" =~ ^minisign[[:space:]]([0-9]+)[.] ]] && (( BASH_REMATCH[1] >= 2 ))
}

ensure_minisign() {
  if command -v minisign >/dev/null 2>&1 && { [[ "${SIGNATURE_EXTENSION}" == "minisig" ]] || is_minisign_2 minisign; }; then
    MINISIGN_BIN="minisign"
    return 0
  fi

  # Self-contained fallback: download a known minisign release asset into TMP_DIR.
  # We pin checksums to avoid relying on OS package managers.
  local minisign_version="0.12"
  local os="$(detect_os)"
  local asset=""
  local expected_sha=""

  if [[ "${os}" == "linux" ]]; then
    asset="minisign-${minisign_version}-linux.tar.gz"
    expected_sha="9a599b48ba6eb7b1e80f12f36b94ceca7c00b7a5173c95c3efc88d9822957e73"
  elif [[ "${os}" == "darwin" ]]; then
    # 0.12's macOS binary is arm64-only; 0.11 is universal (x86_64 + arm64).
    minisign_version="0.11"
    asset="minisign-${minisign_version}-macos.zip"
    expected_sha="e7c410ae8b8960d7087392472b040bda9b2f307c76df0384ac37f9ad103fc893"
  else
    return 1
  fi
  if [[ "${SIGNATURE_EXTENSION}" == "minisig2" ]]; then
    minisign_version="2.0.1"
    if [[ "${os}" == "linux" ]]; then
      asset="minisign-${minisign_version}-linux.tar.gz"
      expected_sha="a6e6f0eb5affcd13b730fcd04acc0537c9260ef03eee0b510af2c35255c4273d"
    else
      asset="minisign-${minisign_version}-macos.zip"
      expected_sha="ee31659a00637be255009ebfe056a3cd99d7fce08bc4e48dfdabf7e89c95aea6"
    fi
  fi

  local url_base="https://github.com/jedisct1/minisign/releases/download/${minisign_version}"
  local archive_path="${TMP_DIR}/${asset}"
  curl -fsSL "${url_base}/${asset}" -o "${archive_path}"
  local actual_sha
  actual_sha="$(sha256_file "${archive_path}")"
  if [[ "${actual_sha}" != "${expected_sha}" ]]; then
    echo "minisign bootstrap checksum mismatch (expected ${expected_sha}, got ${actual_sha})." >&2
    return 1
  fi

  local extract_dir="${TMP_DIR}/minisign-extract"
  mkdir -p "${extract_dir}"
  if [[ "${asset}" == *.tar.gz ]]; then
    tar_extract_gz "${archive_path}" "${extract_dir}"
  else
    # Prefer built-in macOS tooling to avoid requiring unzip.
    if command -v ditto >/dev/null 2>&1; then
      if ! ditto -x -k "${archive_path}" "${extract_dir}" >/dev/null 2>&1; then
        echo "ditto failed to extract minisign archive; falling back to unzip if available." >&2
      fi
    fi
    local extracted_bin=""
    extracted_bin="$(find "${extract_dir}" -type f -name minisign 2>/dev/null | head -n 1 || true)"
    if [[ -n "${extracted_bin}" ]]; then
      chmod +x "${extracted_bin}" || true
    fi
    if [[ -z "${extracted_bin}" ]] || [[ ! -x "${extracted_bin}" ]]; then
      if ! command -v unzip >/dev/null 2>&1; then
        echo "Failed to bootstrap minisign on macOS: ditto failed and unzip is not available." >&2
        return 1
      fi
      unzip -q "${archive_path}" -d "${extract_dir}"
    fi
  fi

  local bin_path=""
  if [[ "${os}" == "linux" ]]; then
    local minisign_arch=""
    case "$(uname -m)" in
      x86_64|amd64) minisign_arch="x86_64" ;;
      arm64|aarch64) minisign_arch="aarch64" ;;
      *) minisign_arch="" ;;
    esac
    if [[ -n "${minisign_arch}" ]]; then
      bin_path="$(find "${extract_dir}" -type f -path "*/minisign-linux/${minisign_arch}/minisign" 2>/dev/null | head -n 1 || true)"
    fi
  fi
  if [[ -z "${bin_path}" ]]; then
    bin_path="$(find "${extract_dir}" -type f -name minisign 2>/dev/null | head -n 1 || true)"
  fi
  if [[ -n "${bin_path}" ]]; then
    chmod +x "${bin_path}" || true
  fi
  if [[ -z "${bin_path}" ]] || [[ ! -x "${bin_path}" ]]; then
    echo "Failed to locate minisign binary in bootstrap archive." >&2
    return 1
  fi
  if [[ "${SIGNATURE_EXTENSION}" == "minisig2" ]] && ! is_minisign_2 "${bin_path}"; then
    echo "The downloaded minisign doesn't run on this computer." >&2
    return 1
  fi
  MINISIGN_BIN="${bin_path}"
  return 0
}

write_minisign_public_key() {
  local target_path="$1"
  if [[ -n "${MINISIGN_PUBKEY}" ]]; then
    printf '%s\n' "${MINISIGN_PUBKEY}" > "${target_path}"
    return
  fi
  if [[ -z "${MINISIGN_PUBKEY_URL}" ]]; then
    echo "HAPPIER_MINISIGN_PUBKEY_URL is empty; cannot fetch minisign public key." >&2
    exit 1
  fi
  curl -fsSL "${MINISIGN_PUBKEY_URL}" -o "${target_path}"
}

verify_archive_checksum() {
  local expected_sha=""
  expected_sha="$(HAPPIER_INSTALLER_CHECKSUM_ASSET_NAME="${CHECKSUM_ASSET_NAME}" awk '
    substr($0, 67) == ENVIRON["HAPPIER_INSTALLER_CHECKSUM_ASSET_NAME"] && substr($0, 65, 2) == "  " {
      print substr($0, 1, 64)
      exit
    }
  ' "${CHECKSUMS_PATH}")"
  if [[ -z "${expected_sha}" ]]; then
    echo "Failed to resolve checksum for ${CHECKSUM_ASSET_NAME}" >&2
    return 1
  fi

  local actual_sha=""
  actual_sha="$(sha256_file "${ARCHIVE_PATH}")"
  printf 'Expected SHA-256: %s\n' "${expected_sha}"
  printf 'Actual SHA-256:   %s\n' "${actual_sha}"
  if [[ "${expected_sha}" != "${actual_sha}" ]]; then
    echo "Checksum verification failed." >&2
    return 1
  fi
}

refuse_release_signature() {
  echo "The release signature of ${INSTALL_NAME} ${VERSION} is missing or not valid, so nothing was installed." >&2
}

verify_release_signature() {
  if ! ensure_minisign; then
    if [[ "${SIGNATURE_EXTENSION}" == "minisig2" ]]; then
      echo "${INSTALL_NAME} ${VERSION} needs minisign 2 or newer to check its release signature, so nothing was installed. Install minisign (https://github.com/jedisct1/minisign#installation) and run this again." >&2
      return 1
    fi
    echo "minisign is required for installer signature verification." >&2
    echo "Install minisign manually and rerun, or set HAPPIER_MINISIGN_PUBKEY with a trusted key." >&2
    return 1
  fi

  write_minisign_public_key "${PUBKEY_PATH}"
  if [[ "${SIGNATURE_EXTENSION}" == "minisig2" ]]; then
    "${MINISIGN_BIN}" -Vm "${CHECKSUMS_PATH}" -x "${SIG_PATH}" -p "${PUBKEY_PATH}" >/dev/null 2>&1 || {
      refuse_release_signature
      return 1
    }
  else
    "${MINISIGN_BIN}" -Vm "${CHECKSUMS_PATH}" -x "${SIG_PATH}" -p "${PUBKEY_PATH}" >/dev/null
  fi
  say "minisign verification passed."
}

PATH_CONFIG_UPDATED="0"
PATH_RELOAD_FILE=""

append_path_hint() {
  if [[ "${NO_PATH_UPDATE}" == "1" ]]; then
    return
  fi
  shell_single_quote_literal() {
    local value="$1"
    printf "'%s'" "$(printf '%s' "${value}" | sed "s/'/'\"'\"'/g")"
  }
  upsert_shell_export_line() {
    local rc_file="$1"
    local export_key="$2"
    local export_line="$3"
    local tmp_file="${rc_file}.happier-tmp.$$"

    if [[ ! -f "${rc_file}" ]]; then
      printf '\n%s\n' "${export_line}" >> "${rc_file}"
      return
    fi

    awk -v export_key="${export_key}" -v export_line="${export_line}" '
      BEGIN {
        replaced = 0
      }
      $0 ~ ("^[[:space:]]*export[[:space:]]+" export_key "=") {
        if (replaced == 0) {
          print export_line
          replaced = 1
        }
        next
      }
      {
        print
      }
      END {
        if (replaced == 0) {
          print ""
          print export_line
        }
      }
    ' "${rc_file}" > "${tmp_file}"
    mv "${tmp_file}" "${rc_file}"
  }
  remove_shell_export_line() {
    local rc_file="$1"
    local export_key="$2"
    local tmp_file="${rc_file}.happier-tmp.$$"

    if [[ ! -f "${rc_file}" ]]; then
      return
    fi

    awk -v export_key="${export_key}" '
      $0 ~ ("^[[:space:]]*export[[:space:]]+" export_key "=") {
        next
      }
      {
        print
      }
    ' "${rc_file}" > "${tmp_file}"
    mv "${tmp_file}" "${rc_file}"
  }
  local shell_name
  shell_name="$(basename "${SHELL:-}")"
  local export_line="export PATH=\"${BIN_DIR}:\$PATH\""
  local home_export_line=""
  local home_export_value=""
  local default_install_dir="${HOME}/.happier"
  if [[ "${STATE_HOME_DIR}" != "${default_install_dir}" ]]; then
    home_export_value="$(shell_single_quote_literal "${STATE_HOME_DIR}")"
    home_export_line="export HAPPIER_HOME_DIR=${home_export_value}"
  fi
  local rc_files=()
  case "${shell_name}" in
    zsh)
      rc_files+=("$HOME/.zshrc")
      rc_files+=("$HOME/.zprofile")
      PATH_RELOAD_FILE="$HOME/.zshrc"
      ;;
    bash)
      rc_files+=("$HOME/.bashrc")
      PATH_RELOAD_FILE="$HOME/.bashrc"
      if [[ -f "$HOME/.bash_profile" ]]; then
        rc_files+=("$HOME/.bash_profile")
      else
        rc_files+=("$HOME/.profile")
      fi
      ;;
    *)
      rc_files+=("$HOME/.profile")
      PATH_RELOAD_FILE="$HOME/.profile"
      ;;
  esac

  local updated=0
  for rc_file in "${rc_files[@]}"; do
    if [[ ! -f "${rc_file}" ]] || ! grep -Fq "${export_line}" "${rc_file}"; then
      printf '\n%s\n' "${export_line}" >> "${rc_file}"
      updated=1
    fi
    if [[ "${CHANNEL}" == "alpha" ]]; then
      continue
    fi
    if [[ -n "${home_export_line}" ]]; then
      if [[ ! -f "${rc_file}" ]] || ! grep -Eq "^[[:space:]]*export[[:space:]]+HAPPIER_HOME_DIR=" "${rc_file}"; then
        printf '\n%s\n' "${home_export_line}" >> "${rc_file}"
        updated=1
      elif ! grep -Fxq "${home_export_line}" "${rc_file}" || [[ "$(grep -Ec "^[[:space:]]*export[[:space:]]+HAPPIER_HOME_DIR=" "${rc_file}")" -ne 1 ]]; then
        upsert_shell_export_line "${rc_file}" "HAPPIER_HOME_DIR" "${home_export_line}"
        updated=1
      fi
    elif [[ -f "${rc_file}" ]] && grep -Eq "^[[:space:]]*export[[:space:]]+HAPPIER_HOME_DIR=" "${rc_file}"; then
      remove_shell_export_line "${rc_file}" "HAPPIER_HOME_DIR"
      updated=1
    fi
  done

  PATH_CONFIG_UPDATED="${updated}"
}

print_path_guidance() {
  if [[ "${NO_PATH_UPDATE}" == "1" ]]; then
    section "PATH"
    say "PATH updates were skipped. Run the installed command directly:"
    say "  ${DISPLAY_SHIM_PATH}"
    return
  fi

  if [[ ":${PATH}:" == *":${BIN_DIR}:"* ]] && [[ "${PATH_CONFIG_UPDATED}" != "1" ]]; then
    return
  fi

  section "PATH"
  say "Reload this shell to use $(basename "${DISPLAY_SHIM_PATH}"):"
  say "  source \"${PATH_RELOAD_FILE}\""
  say "Or open a new terminal."
}

OS="$(detect_os)"
ARCH="$(detect_arch)"
if [[ "${OS}" == "unsupported" || "${ARCH}" == "unsupported" ]]; then
  echo "Unsupported platform: $(uname -s)/$(uname -m)" >&2
  if [[ "${PRODUCT}" == "cli" ]]; then
    echo "Fallback: npm install -g @happier-dev/cli" >&2
  elif [[ "${PRODUCT}" == "stack" ]]; then
    echo "Fallback: npx --yes -p @happier-dev/stack@latest hstack --help" >&2
  else
    echo "Fallback: npx --yes --package @happier-dev/relay-server happier-server --help" >&2
  fi
  exit 1
fi

TAG=""
DEFAULT_VERSION_REGEX="$(default_release_asset_version_regex "${CHANNEL}")"
CHECKSUMS_REGEX="^checksums-happier-v${DEFAULT_VERSION_REGEX}[.]txt$"
EXE_NAME="happier"
INSTALL_NAME="Happier CLI"
VERSION_PREFIX="happier-v"
CHECKSUMS_PREFIX="checksums-happier-v"

if [[ "${PRODUCT}" == "server" ]]; then
  CHECKSUMS_REGEX="^checksums-happier-server-v${DEFAULT_VERSION_REGEX}[.]txt$"
  EXE_NAME="happier-server"
  INSTALL_NAME="Happier Server"
  VERSION_PREFIX="happier-server-v"
  CHECKSUMS_PREFIX="checksums-happier-server-v"
fi

if [[ "${PRODUCT}" == "stack" ]]; then
  CHECKSUMS_REGEX="^checksums-hstack-v${DEFAULT_VERSION_REGEX}[.]txt$"
  EXE_NAME="hstack"
  INSTALL_NAME="Happier Stack"
  VERSION_PREFIX="hstack-v"
  CHECKSUMS_PREFIX="checksums-hstack-v"
fi

if [[ -n "${INSTALL_VERSION}" ]]; then
  REQUESTED_VERSION_REGEX="$(escape_regex_literal "${INSTALL_VERSION}")"
  CHECKSUMS_REGEX="^${CHECKSUMS_PREFIX}${REQUESTED_VERSION_REGEX}[.]txt$"
fi

TAG="$(resolve_release_tag "${PRODUCT}" "${CHANNEL}" "${INSTALL_VERSION}")" || {
  echo "Unsupported product/channel combination: ${PRODUCT}/${CHANNEL}" >&2
  exit 1
}

print_installer_welcome

API_URL="https://api.github.com/repos/${GITHUB_REPO}/releases/tags/${TAG}"
RELEASE_JSON=""
if [[ -z "${RELEASE_ASSETS_DIR}" ]]; then
  if ! capture_installer_step_output "Fetching ${TAG} release metadata" RELEASE_JSON fetch_release_metadata_with_retry "${API_URL}" "${INSTALL_NAME}"; then
    exit 1
  fi
fi

CHECKSUMS_SOURCE="$(resolve_release_asset_source "${RELEASE_JSON}" "${CHECKSUMS_REGEX}" || true)"
if [[ -z "${CHECKSUMS_SOURCE}" ]]; then
  echo "Unable to locate release assets for ${OS}-${ARCH} on tag ${TAG}." >&2
  exit 1
fi
CHECKSUMS_NAME="$(basename "${CHECKSUMS_SOURCE}")"
VERSION="${CHECKSUMS_NAME#"${CHECKSUMS_PREFIX}"}"
VERSION="${VERSION%.txt}"
if [[ -z "${VERSION}" || "${VERSION}" == "${CHECKSUMS_NAME}" ]]; then
  echo "Failed to infer release version from checksum asset: ${CHECKSUMS_NAME}" >&2
  exit 1
fi

# Happier 0.3 and later is signed with minisign 2 and its own key.
if [[ ! "${VERSION}" =~ ^0[.][0-2][.] ]]; then
  SIGNATURE_EXTENSION="minisig2"
  MINISIGN_PUBKEY="${HAPPIER_MINISIGN_PUBKEY:-${DEFAULT_MINISIGN2_PUBKEY}}"
fi

VERSION_REGEX="$(escape_regex_literal "${VERSION}")"
CHECKSUM_ASSET_NAME="${VERSION_PREFIX}${VERSION}-${OS}-${ARCH}.tar.gz"
VERSIONED_ASSET_REGEX="^${VERSION_PREFIX}${VERSION_REGEX}-${OS}-${ARCH}[.]tar[.]gz$"
ASSET_SOURCE=""
if [[ -z "${INSTALL_VERSION}" && ( "${CHANNEL}" == "stable" || "${CHANNEL}" == "preview" || "${CHANNEL}" == "alpha" ) ]]; then
  ROLLING_PREFIX="${VERSION_PREFIX%v}"
  ROLLING_ASSET_REGEX="^${ROLLING_PREFIX}${OS}-${ARCH}[.]tar[.]gz$"
  ASSET_SOURCE="$(resolve_release_asset_source "${RELEASE_JSON}" "${ROLLING_ASSET_REGEX}" || true)"
fi
if [[ -z "${ASSET_SOURCE}" ]]; then
  ASSET_SOURCE="$(resolve_release_asset_source "${RELEASE_JSON}" "${VERSIONED_ASSET_REGEX}" || true)"
fi
SIG_REGEX="^${CHECKSUMS_PREFIX}${VERSION_REGEX}[.]txt[.]${SIGNATURE_EXTENSION}$"
SIG_SOURCE="$(resolve_release_asset_source "${RELEASE_JSON}" "${SIG_REGEX}" || true)"
if [[ -n "${ASSET_SOURCE}" && -z "${SIG_SOURCE}" && "${SIGNATURE_EXTENSION}" == "minisig2" ]]; then
  refuse_release_signature
  exit 1
fi
if [[ -z "${ASSET_SOURCE}" || -z "${SIG_SOURCE}" ]]; then
  echo "Unable to locate release assets for ${OS}-${ARCH} on tag ${TAG}." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
cleanup() {
  if [[ "${DEBUG_MODE}" == "1" || "${VERBOSE_MODE}" == "1" ]]; then
    return
  fi
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

ARCHIVE_PATH="${TMP_DIR}/happier.tar.gz"
CHECKSUMS_PATH="${TMP_DIR}/checksums.txt"
stage_release_asset "Downloading release archive" "${ARCHIVE_PATH}" "${ASSET_SOURCE}"
stage_release_asset "Downloading checksums" "${CHECKSUMS_PATH}" "${CHECKSUMS_SOURCE}"

PUBKEY_PATH="${TMP_DIR}/minisign.pub"
SIG_PATH="${TMP_DIR}/checksums.txt.${SIGNATURE_EXTENSION}"
stage_release_asset "Downloading minisign signature" "${SIG_PATH}" "${SIG_SOURCE}"

section "Verify"
run_installer_step "Verifying archive checksum" verify_archive_checksum
run_installer_step "Verifying release signature" verify_release_signature

# Happier's Linux binary needs libatomic, which minimal servers leave out. Without this the first run ends in the
# loader's own error.
ensure_linux_libatomic() {
  [[ "${OS}" == "linux" ]] || return 0
  # Read whole: with pipefail, a grep that stops at its match can end ldd early and hide the missing library.
  [[ "$(LC_ALL=C ldd "$1" 2>/dev/null || true)" == *'libatomic.so.1 => not found'* ]] || return 0
  local command=""
  if command -v apt-get >/dev/null 2>&1; then
    command="apt-get update && apt-get install -y libatomic1"
  elif command -v dnf >/dev/null 2>&1; then
    command="dnf install -y libatomic"
  elif command -v yum >/dev/null 2>&1; then
    command="yum install -y libatomic"
  elif command -v zypper >/dev/null 2>&1; then
    command="zypper --non-interactive install libatomic1"
  fi
  if [[ -n "${command}" && "$(id -u)" == "0" ]]; then
    run_installer_step "Installing libatomic" bash -c "${command}"
    return 0
  fi
  echo "Happier needs the system library libatomic, which this machine doesn't have." >&2
  if [[ -n "${command}" ]]; then
    echo "Install it, then run this installer again:" >&2
    echo "  sudo sh -c '${command}'" >&2
  else
    echo "Install libatomic with your system's package manager, then run this installer again." >&2
  fi
  exit 1
}

section "Install"
EXTRACT_DIR="${TMP_DIR}/extract"
mkdir -p "${EXTRACT_DIR}"
run_installer_step "Extracting payload" tar_extract_gz "${ARCHIVE_PATH}" "${EXTRACT_DIR}"

PAYLOAD_ROOT="${EXTRACT_DIR}/${VERSION_PREFIX}${VERSION}-${OS}-${ARCH}"
if [[ ! -d "${PAYLOAD_ROOT}" ]]; then
  echo "Failed to find extracted payload root: ${PAYLOAD_ROOT}" >&2
  exit 1
fi

PAYLOAD_BINARY_PATH="${PAYLOAD_ROOT}/${EXE_NAME}"
if [[ ! -x "${PAYLOAD_BINARY_PATH}" ]]; then
  echo "Failed to find extracted ${EXE_NAME} binary." >&2
  exit 1
fi

ensure_linux_libatomic "${PAYLOAD_BINARY_PATH}"

mkdir -p "${INSTALL_DIR}/bin" "${BIN_DIR}"
TARGET_BIN="${INSTALL_DIR}/bin/${EXE_NAME}"
DISPLAY_BINARY_PATH="${TARGET_BIN}"
DISPLAY_VERSION="${VERSION}"
DISPLAY_SHIM_PATH="${BIN_DIR}/${EXE_NAME}"
INSTALL_SHIM_PATH="${TARGET_BIN}"
CLI_USED_LEGACY_FALLBACK="0"

if [[ "${PRODUCT}" == "cli" ]]; then
  CLI_MANAGED_ROOT="$(cli_managed_install_root "${CHANNEL}")" || {
    echo "Unsupported CLI channel: ${CHANNEL}" >&2
    exit 1
  }
  CLI_SHIM_NAME="$(cli_shim_name "${CHANNEL}")" || {
    echo "Unsupported CLI shim channel: ${CHANNEL}" >&2
    exit 1
  }
  DISPLAY_BINARY_PATH="${INSTALL_DIR}/${CLI_MANAGED_ROOT}/current/${EXE_NAME}"
  DISPLAY_SHIM_PATH="${BIN_DIR}/${CLI_SHIM_NAME}"
  CLI_VERSION_INTENT_FLAG=""
  if [[ -n "${INSTALL_VERSION}" ]]; then
    CLI_VERSION_INTENT_FLAG="--version-explicit"
  fi
  PROMOTION_OUTPUT=""
  if ! PROMOTION_OUTPUT="$(
    HAPPIER_HOME_DIR="${INSTALL_DIR}" "${PAYLOAD_BINARY_PATH}" self __install-payload \
      --component happier-cli \
      --payload-root "${PAYLOAD_ROOT}" \
      --version "${VERSION}" \
      --channel "${CHANNEL}" ${CLI_VERSION_INTENT_FLAG:+"$CLI_VERSION_INTENT_FLAG"} \
      2>&1
  )"; then
    if printf '%s' "${PROMOTION_OUTPUT}" | grep -Eq 'Unknown self subcommand: __install-payload'; then
      warn "Falling back to legacy binary install because the extracted CLI does not support payload promotion."
      CLI_USED_LEGACY_FALLBACK="1"
      DISPLAY_BINARY_PATH="${TARGET_BIN}"
    else
      printf '%s\n' "${PROMOTION_OUTPUT}" >&2
      exit 1
    fi
    STAGED_BIN="${TARGET_BIN}.new"
    PREVIOUS_BIN="${TARGET_BIN}.previous"
    cp "${PAYLOAD_BINARY_PATH}" "${STAGED_BIN}"
    chmod +x "${STAGED_BIN}"
    if [[ -f "${TARGET_BIN}" ]]; then
      cp "${TARGET_BIN}" "${PREVIOUS_BIN}" >/dev/null 2>&1 || true
      chmod +x "${PREVIOUS_BIN}" >/dev/null 2>&1 || true
    fi
    mv -f "${STAGED_BIN}" "${TARGET_BIN}"
    chmod +x "${TARGET_BIN}"
  elif [[ -n "${PROMOTION_OUTPUT}" ]]; then
    printf '%s\n' "${PROMOTION_OUTPUT}"
  fi
  installed_version="$("${DISPLAY_BINARY_PATH}" --version 2>/dev/null || true)"
  DISPLAY_VERSION="${installed_version:-${VERSION}}"
  # An explicit terminal install takes responsibility for this channel, including older payloads
  # whose internal installer predates Desktop creation tracking.
  rm -f "${INSTALL_DIR}/${CLI_MANAGED_ROOT}.desktop-ownership.json"
else
  SHIM_NAME="$(resolve_shim_name)" || {
    echo "Unsupported channel: ${CHANNEL}" >&2
    exit 1
  }
  DISPLAY_SHIM_PATH="${BIN_DIR}/${SHIM_NAME}"
  INSTALL_SHIM_PATH="${INSTALL_DIR}/bin/${SHIM_NAME}"

  if [[ "${PRODUCT}" == "server" || "${PRODUCT}" == "stack" ]]; then
    MANAGED_ROOT=""
    if [[ "${PRODUCT}" == "server" ]]; then
      MANAGED_ROOT="$(server_managed_install_root "${CHANNEL}")" || {
        echo "Unsupported server channel: ${CHANNEL}" >&2
        exit 1
      }
    else
      MANAGED_ROOT="$(stack_managed_install_root "${CHANNEL}")" || {
        echo "Unsupported stack channel: ${CHANNEL}" >&2
        exit 1
      }
    fi

    VERSION_DIR="${INSTALL_DIR}/${MANAGED_ROOT}/versions/${VERSION}"
    mkdir -p "${VERSION_DIR}"
    PAYLOAD_DIRNAME="$(basename "${PAYLOAD_ROOT}")"
    PAYLOAD_DEST="${VERSION_DIR}/${PAYLOAD_DIRNAME}"
    rm -rf "${PAYLOAD_DEST}" || true
    cp -R "${PAYLOAD_ROOT}" "${VERSION_DIR}/"

    mkdir -p "${INSTALL_DIR}/${MANAGED_ROOT}"
    ln -sfn "${PAYLOAD_DEST}" "${INSTALL_DIR}/${MANAGED_ROOT}/current"

    DISPLAY_BINARY_PATH="${INSTALL_DIR}/${MANAGED_ROOT}/current/${EXE_NAME}"

    cat > "${INSTALL_SHIM_PATH}" <<EOF
#!/usr/bin/env bash
set -euo pipefail
cd "${INSTALL_DIR}/${MANAGED_ROOT}/current"
exec "./${EXE_NAME}" "\$@"
EOF
    chmod +x "${INSTALL_SHIM_PATH}"
  else
    STAGED_BIN="${TARGET_BIN}.new"
    PREVIOUS_BIN="${TARGET_BIN}.previous"
    cp "${PAYLOAD_BINARY_PATH}" "${STAGED_BIN}"
    chmod +x "${STAGED_BIN}"
    if [[ -f "${TARGET_BIN}" ]]; then
      cp "${TARGET_BIN}" "${PREVIOUS_BIN}" >/dev/null 2>&1 || true
      chmod +x "${PREVIOUS_BIN}" >/dev/null 2>&1 || true
    fi
    # Avoid ETXTBSY when replacing a running executable: swap the directory entry atomically.
    mv -f "${STAGED_BIN}" "${TARGET_BIN}"
    chmod +x "${TARGET_BIN}"
    INSTALL_SHIM_PATH="${TARGET_BIN}"
  fi
fi

if [[ "${PRODUCT}" == "cli" && "${CLI_USED_LEGACY_FALLBACK}" != "1" ]]; then
  CLI_INSTALLED_SHIM_PATH="${INSTALL_DIR}/bin/${CLI_SHIM_NAME}"
  if [[ -x "${CLI_INSTALLED_SHIM_PATH}" ]]; then
    ln -sf "${CLI_INSTALLED_SHIM_PATH}" "${DISPLAY_SHIM_PATH}"
  else
    ln -sf "${DISPLAY_BINARY_PATH}" "${DISPLAY_SHIM_PATH}"
  fi
else
  ln -sf "${INSTALL_SHIM_PATH}" "${DISPLAY_SHIM_PATH}"
fi

append_path_hint

services_json=""
if should_read_background_service_preflight; then
  tmp_services_json="$(mktemp)"
  read_background_service_preflight_json "${DISPLAY_SHIM_PATH}" >"${tmp_services_json}" 2>/dev/null || true
  services_json="$(cat "${tmp_services_json}" 2>/dev/null || true)"
  rm -f "${tmp_services_json}" >/dev/null 2>&1 || true
  # `doctor repair --json` preflight can include additional inventory such as daemon status.
  if background_service_inventory_is_supported "${services_json}"; then
    DAEMON_RUNNING_FROM_PREFLIGHT="0"
    if background_service_inventory_daemon_is_running "${services_json}"; then
      DAEMON_RUNNING_FROM_PREFLIGHT="1"
    fi
  fi
  if [[ "${NONINTERACTIVE}" != "1" ]] && ! doctor_repair_report_is_expected_guided_setup_state "${services_json}"; then
    print_background_service_report_text_if_supported "${DISPLAY_SHIM_PATH}"
  fi
fi

WITH_DAEMON="$(resolve_with_daemon_choice "${services_json}")"
if [[ "${WITH_DAEMON}" == "1" ]] && guided_setup_installs_background_service "${DISPLAY_SHIM_PATH}" "${services_json}"; then
  WITH_DAEMON="0"
fi

if [[ "${PRODUCT}" == "cli" && "${WITH_DAEMON}" == "1" ]]; then
  if [[ "${CHANNEL}" == "alpha" ]]; then
    info "Setting up automatic startup (user-mode)..."
    if ! run_background_service_install_compatibly "${DISPLAY_SHIM_PATH}"; then
      echo "Warning: background service install failed. You can retry manually:" >&2
      echo "  $(background_service_install_manual_command "${DISPLAY_SHIM_PATH}")" >&2
    fi
  elif background_service_inventory_is_supported "${services_json}"; then
    install_strategy="$(resolve_existing_background_service_install_strategy "${services_json}")"
    skip_background_service_install="0"
    echo
    repair_command="$(background_service_repair_manual_command "${DISPLAY_SHIM_PATH}" "${services_json}")"
    install_command="$(background_service_install_manual_command "${DISPLAY_SHIM_PATH}")"
    case "${install_strategy}" in
      replace-all)
        if HAPPIER_INSTALLER_DAEMON_SERVICE_STRATEGY=replace-all run_background_service_repair_if_supported "${DISPLAY_SHIM_PATH}"; then
          info "Updating automatic startup to this release channel..."
        else
          repair_status=$?
          if [[ "${repair_status}" == "2" ]]; then
            info "Setting up automatic startup (user-mode)..."
            if ! run_background_service_install_compatibly "${DISPLAY_SHIM_PATH}"; then
              echo "Warning: background service install failed. You can retry manually:" >&2
              echo "  ${install_command}" >&2
            fi
          elif background_service_repair_requires_sudo "${services_json}"; then
            echo "Warning: system background services require sudo to repair or switch:" >&2
            echo "  ${repair_command}" >&2
            skip_background_service_install="1"
          else
            echo "Warning: background service install failed. You can retry manually:" >&2
            echo "  ${repair_command}" >&2
          fi
        fi
        ;;
      add)
        info "Setting up automatic startup (additional service, user-mode)..."
        if ! run_background_service_install_compatibly "${DISPLAY_SHIM_PATH}"; then
          echo "Warning: background service install failed. You can retry manually:" >&2
          echo "  ${install_command}" >&2
        fi
        ;;
      skip)
        info "Keeping existing background services unchanged."
        ;;
      *)
        if [[ "${NONINTERACTIVE}" == "1" ]]; then
          if background_service_repair_requires_sudo "${services_json}"; then
            echo "Warning: system background services require sudo to repair or switch:" >&2
            echo "  ${repair_command}" >&2
            echo
            skip_background_service_install="1"
          else
            if run_background_service_repair_if_supported "${DISPLAY_SHIM_PATH}"; then
              info "Repairing automatic startup (best-effort)..."
              echo
            else
              repair_status=$?
              if [[ "${repair_status}" == "2" ]]; then
                skip_background_service_install="0"
              else
                info "Repairing automatic startup (best-effort)..."
                echo "Warning: background service repair failed. You can retry manually:" >&2
                echo "  ${repair_command}" >&2
                echo
                skip_background_service_install="1"
              fi
            fi
          fi
        fi
        if [[ "${skip_background_service_install}" != "1" ]]; then
          info "Setting up automatic startup (user-mode)..."
          if ! run_background_service_install_compatibly "${DISPLAY_SHIM_PATH}"; then
            echo "Warning: background service install failed. You can retry manually:" >&2
            echo "  ${install_command}" >&2
          fi
        fi
        ;;
    esac
  fi
fi

echo
echo "${INSTALL_NAME} installed:"
echo "  binary: ${DISPLAY_BINARY_PATH}"
echo "  shim:   ${DISPLAY_SHIM_PATH}"
echo "  version: ${DISPLAY_VERSION}"
echo
if [[ "${NONINTERACTIVE}" != "1" ]]; then
  if [[ "${PRODUCT}" == "server" ]]; then
    "${DISPLAY_BINARY_PATH}" --help >/dev/null 2>&1 || true
  elif [[ "${PRODUCT}" != "cli" ]]; then
    "${DISPLAY_BINARY_PATH}" --version >/dev/null 2>&1 || true
  fi
fi

if [[ "${PRODUCT}" == "cli" && "${ACTION}" == "install" ]]; then
  read_post_install_machine_configuration_state "${DISPLAY_SHIM_PATH}"
fi
POST_INSTALL_SETUP_IS_DONE="${POST_INSTALL_MACHINE_IS_CONFIGURED}"

POST_INSTALL_RUN_STATUS=0
if [[ -n "${RUN_ACTION}" ]]; then
  echo
  run_post_install_action "${DISPLAY_SHIM_PATH}" || POST_INSTALL_RUN_STATUS=$?
  if [[ "${RUN_ACTION}" == "setup" && "${POST_INSTALL_RUN_STATUS}" == "0" ]]; then
    POST_INSTALL_SETUP_IS_DONE="1"
  fi
elif should_hand_off_to_guided_setup "${DISPLAY_SHIM_PATH}"; then
  echo
  RUN_ACTION="setup"
  RUN_ACTION_DEFAULT_ARGS=()
  RUN_ACTION_ARGS=()
  # `curl ... | bash` leaves stdin on the exhausted pipe, so the CLI's own
  # prompts have to read the controlling terminal -- the same redirection
  # `doctor repair` already uses. should_hand_off_to_guided_setup proved
  # /dev/tty is there. A declined or failed setup does not fail the install.
  if run_post_install_action "${DISPLAY_SHIM_PATH}" </dev/tty; then
    POST_INSTALL_SETUP_IS_DONE="1"
  fi
fi

print_path_guidance

if [[ "${PRODUCT}" == "cli" && "${ACTION}" == "install" ]]; then
  print_post_install_get_started "$(basename "${DISPLAY_SHIM_PATH}")"
fi

exit "${POST_INSTALL_RUN_STATUS}"
