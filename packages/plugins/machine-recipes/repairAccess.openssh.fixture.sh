#!/bin/sh
set -eu
if [ "${1-}" != inside-disposable-container ]; then
  fixture=$(mktemp -d)
  trap 'rc=$?; rm -rf "$fixture" || printf "%s\n" "Failed to remove OpenSSH fixture directory" >&2; exit "$rc"' EXIT
  cp "$0" "$fixture/test.sh"
  cp "$(dirname "$0")/repairAccess.openssh.fixture.mjs" "$fixture/apply.mjs"
  cp src/applyManagedSshRepairAccess.ts src/repairAccess.ts src/repairSshPolicy.ts "$fixture/"
  for source in applyManagedSshRepairAccess repairAccess repairSshPolicy; do
    ln -s "$source.ts" "$fixture/$source.js"
  done
  runtime=$(node -p 'process.execPath')
  for service_user in ubuntu happier; do
    docker run --rm --volume "$fixture:/repair-fixture:ro" --volume "$runtime:/usr/local/bin/node:ro" \
      debian:bookworm-slim sh /repair-fixture/test.sh inside-disposable-container "$service_user"
  done
  exit
fi

apt-get update -qq >/tmp/repair-apt.log 2>&1
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server sudo libatomic1 >>/tmp/repair-apt.log 2>&1
mkdir -p /run/sshd /run/repair-fixture
service_user=$2
case "$service_user" in
  ubuntu) useradd --no-create-home --user-group "$service_user" ;;
  happier) useradd --system --no-create-home --user-group "$service_user" ;;
esac
printf '%s\n' "$service_user" >/tmp/repair-service-user
printf 'Testing OpenSSH with the %s service account (UID %s)\n' "$service_user" "$(id -u "$service_user")"
useradd --create-home --shell /bin/sh fixture-admin
install -o fixture-admin -g fixture-admin -m 0700 -d /home/fixture-admin/.ssh
ssh-keygen -q -t ed25519 -N '' -f /tmp/repair-admin
ssh-keygen -q -t ed25519 -N '' -f /tmp/repair-client
ssh-keygen -q -t ed25519 -N '' -f /tmp/repair-other-client
ssh-keygen -q -t ed25519 -N '' -f /tmp/repair-host
ssh-keygen -q -t ed25519 -N '' -f /tmp/repair-other-host
install -o fixture-admin -g fixture-admin -m 0600 /tmp/repair-admin.pub /home/fixture-admin/.ssh/authorized_keys
{ printf '[127.0.0.1]:2222 '; cat /tmp/repair-host.pub; } >/tmp/repair-known
cat >/etc/ssh/sshd_config <<'SSHD'
ListenAddress 127.0.0.1
Port 2222
UsePAM yes
UseDNS no
PidFile /tmp/repair-sshd.pid
HostKey /tmp/repair-host
PasswordAuthentication no
KbdInteractiveAuthentication no
AllowUsers fixture-admin happier-repair
AcceptEnv LANG LC_* COLORTERM NO_COLOR
SSHD
cp /etc/ssh/sshd_config /tmp/repair-original-sshd.conf

# The service has a dedicated UID and the user manager interface is the only
# fixture replacement. All account, ownership, sudo and transport effects are real.
cat > /usr/bin/systemctl <<'MANAGER'
#!/bin/sh
set -eu
[ "${SYSTEMD_PAGER-}" = '' ]
if [ "$*" = '--system --no-ask-password reboot' ]; then
  [ "$(id -u)" = '0' ]
  printf 'reboot\n' >> /run/repair-fixture/effects
  exit 0
fi
[ "$(id -un)" = "$(cat /tmp/repair-service-user)" ]
[ "$XDG_RUNTIME_DIR" = "/run/user/$(id -u)" ]
[ "$DBUS_SESSION_BUS_ADDRESS" = "unix:path=$XDG_RUNTIME_DIR/bus" ]
[ "$1" = --user ] && [ "$2" = --no-ask-password ]
shift 2
case "$1" in
  show)
    [ "$*" = 'show --no-pager --property=LoadState,ActiveState,InvocationID -- happier-daemon.fixture.service' ]
    cat /tmp/repair-state ;;
  restart)
    [ "$*" = 'restart -- happier-daemon.fixture.service' ]
    printf 'restart\n' >> /run/repair-fixture/effects
    if [ "$(cat /tmp/repair-mode)" = fail ]; then
      printf 'LoadState=loaded\nActiveState=failed\nInvocationID=33333333333333333333333333333333\n' > /tmp/repair-state
      exit 1
    fi
    printf 'LoadState=loaded\nActiveState=active\nInvocationID=22222222222222222222222222222222\n' > /tmp/repair-state ;;
  *) exit 99 ;;
esac
MANAGER
chmod 0755 /usr/bin/systemctl
printf 'LoadState=loaded\nActiveState=active\nInvocationID=11111111111111111111111111111111\n' >/tmp/repair-state
printf 'ready\n' >/tmp/repair-mode
: >/run/repair-fixture/effects
chown "$service_user:$service_user" /tmp/repair-state /run/repair-fixture/effects

sshd=/usr/sbin/sshd
"$sshd" -t
"$sshd" -D -e >/tmp/repair-sshd.log 2>&1 &
sshd_pid=$!
trap 'kill "$sshd_pid" 2>/dev/null || :; wait "$sshd_pid" || :' EXIT

client() {
  identity=$1
  shift
  timeout 12 ssh -F /dev/null -p 2222 -i "$identity" -o IdentitiesOnly=yes -o BatchMode=yes \
    -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/tmp/repair-known "$@" 2>/tmp/repair-client.err
}
admin() {
  test "$(client /tmp/repair-admin fixture-admin@127.0.0.1 'printf admin-ok')" = admin-ok
}
repair() {
  client /tmp/repair-client "$@"
}
as_root() {
  sh -ec "$1"
}
apply() {
  node /repair-fixture/apply.mjs "$@" "$service_user"
}
expect_status() {
  expected=$1
  label=$2
  shift 2
  code=0
  repair "$@" >/tmp/repair-client.out || code=$?
  if [ "$code" -ne "$expected" ]; then
    printf 'OpenSSH case %s expected status %s, received %s\n' "$label" "$expected" "$code" >&2
    exit 1
  fi
}

for attempt in 1 2 3 4 5; do
  if admin; then break; fi
  sleep 1
done
admin
apply install invalid invalid_repair_public_key
for entry in 'accept_env:AcceptEnv L*' 'force_command:ForceCommand internal-sftp' 'allow_users:DenyUsers happier-repair' 'match:Match User fixture-admin'; do
  printf '%s\n' "${entry#*:}" >>/etc/ssh/sshd_config
  apply install valid "unsupported_sshd_configuration:${entry%%:*}"
  ! getent passwd happier-repair >/dev/null
  cp /tmp/repair-original-sshd.conf /etc/ssh/sshd_config
done
apply install valid installed
# Check enrollment against files from an earlier installer.
as_root '
  command=/usr/local/libexec/happier-repair
  rule=/etc/sudoers.d/happier-ssh-repair
  cp -p "$command" /tmp/repair-current-command
  cp -p "$rule" /tmp/repair-current-rule
  sed "2a\# Previous repair command" /tmp/repair-current-command > "$command"
  cp "$command" /tmp/repair-previous-command
  prefix="happier-repair ALL=(root) NOPASSWD: NOSETENV: $command"
  printf "%s\n" "$prefix reboot" "$prefix status, $command restart" > "$rule"
  cp "$rule" /tmp/repair-previous-rule
'
apply install valid installed
as_root '
  cmp -s /tmp/repair-current-command /usr/local/libexec/happier-repair
  cmp -s /tmp/repair-current-rule /etc/sudoers.d/happier-ssh-repair
'
printf '%s\n' 'Reinstall upgraded the older managed command and sudo rule'

as_root '
  printf "%s\n" "#!/bin/sh" "# Administrator command" "exit 126" > /usr/local/libexec/happier-repair
  cp /usr/local/libexec/happier-repair /tmp/repair-foreign-command
'
apply install valid repair_access_conflict
apply remove no-key repair_access_conflict
as_root '
  cmp -s /tmp/repair-foreign-command /usr/local/libexec/happier-repair
  cat /tmp/repair-previous-command > /usr/local/libexec/happier-repair
  printf "%s\n" "happier-repair ALL=(root) NOPASSWD: NOSETENV: /usr/bin/true" > /etc/sudoers.d/happier-ssh-repair
  cp /etc/sudoers.d/happier-ssh-repair /tmp/repair-foreign-rule
'
apply install valid repair_access_conflict
apply remove no-key repair_access_conflict
as_root '
  cmp -s /tmp/repair-foreign-rule /etc/sudoers.d/happier-ssh-repair
  cat /tmp/repair-previous-rule > /etc/sudoers.d/happier-ssh-repair
'
printf '%s\n' 'Install and removal preserved the foreign command and sudo rule'

apply remove no-key removed
as_root '
  test ! -e /usr/local/libexec/happier-repair
  test ! -e /etc/sudoers.d/happier-ssh-repair
'
printf '%s\n' 'Removal deleted the older managed command and sudo rule'
apply install valid installed
admin
cmp /etc/ssh/sshd_config /tmp/repair-original-sshd.conf
expect_status 0 status -o SetEnv=SYSTEMD_PAGER=fixture happier-repair@127.0.0.1 status
expect_status 0 restart happier-repair@127.0.0.1 restart
grep -Eq '^BOOTED_AT=[1-9][0-9]+000$' /tmp/repair-client.out
printf 'fail\n' >/tmp/repair-mode
expect_status 40 failed-start happier-repair@127.0.0.1 restart
grep -Eq '^BOOTED_AT=[1-9][0-9]+000$' /tmp/repair-client.out
expect_status 42 failed-status happier-repair@127.0.0.1 status
expect_status 0 reboot happier-repair@127.0.0.1 reboot
grep -Eq '^BOOTED_AT=[1-9][0-9]+000$' /tmp/repair-client.out
expect_status 126 extra-words happier-repair@127.0.0.1 'status extra'
expect_status 126 shell -T happier-repair@127.0.0.1
expect_status 255 direct-forwarding -W 127.0.0.1:2222 happier-repair@127.0.0.1
expect_status 255 reverse-forwarding -o ExitOnForwardFailure=yes -N -R 0:127.0.0.1:2222 happier-repair@127.0.0.1
if runuser -u happier-repair -- sudo -n -- /usr/local/libexec/happier-repair reboot now >/dev/null 2>&1; then
  printf 'The sudo policy admitted an extra argument\n' >&2
  exit 1
fi
{ printf '[127.0.0.1]:2222 '; cat /tmp/repair-other-host.pub; } >/tmp/repair-known
expect_status 255 changed-host-key happier-repair@127.0.0.1 reboot
grep -q 'Host key verification failed' /tmp/repair-client.err
{ printf '[127.0.0.1]:2222 '; cat /tmp/repair-host.pub; } >/tmp/repair-known
printf 'restart\nrestart\nreboot\n' >/tmp/repair-expected-effects
cmp -s /tmp/repair-expected-effects /run/repair-fixture/effects
apply install other installed
expect_status 255 replaced-key happier-repair@127.0.0.1 status
code=0
client /tmp/repair-other-client happier-repair@127.0.0.1 status >/dev/null || code=$?
test "$code" -eq 42
key_file=/var/lib/happier-ssh-repair/.ssh/authorized_keys
mv "$key_file" /tmp/repair-managed-key
install -m 0644 /tmp/repair-other-client.pub "$key_file"
apply remove no-key repair_access_conflict
cmp -s "$key_file" /tmp/repair-other-client.pub
mv /tmp/repair-managed-key "$key_file"
apply remove no-key removed
apply remove no-key removed
code=0
client /tmp/repair-other-client happier-repair@127.0.0.1 status >/dev/null || code=$?
test "$code" -eq 255
expect_status 255 removed happier-repair@127.0.0.1 status
admin
cmp /etc/ssh/sshd_config /tmp/repair-original-sshd.conf
printf '%s\n' 'OpenSSH native validated installation, proved admin access before install, after install and after removal, and refused alternate repair paths.'
