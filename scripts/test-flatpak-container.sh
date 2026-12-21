#!/bin/sh
# A system-wide Flatpak update as an ordinary user, the way Simple Manager runs it, inside a throwaway Fedora container
# (never on the host: docs/TESTING.md; FUSE is passed in because the system helper mounts revokefs). Flatpak's system
# helper refuses a pinned commit from anyone but root, which is what 1.0.0 asked for ("Can't update to a specific commit
# without root permissions", on a real laptop): this shows 1.0.0's command failing that way, then 1.0.1's command
# (src/main/updates.ts flatpakCommand) installing exactly the reviewed commit, checked the way Simple Manager checks it
# afterwards.
#   scripts/test-flatpak-container.sh
set -eu
podman run --rm --network private --device /dev/fuse --cap-add SYS_ADMIN registry.fedoraproject.org/fedora:45 sh -euc '
  dnf install -y -q flatpak polkit dbus-daemon gnupg2 util-linux > /dev/null 2>&1
  arch=$(uname -m)
  export GNUPGHOME=/root/gnupg && mkdir -m 700 $GNUPGHOME
  gpg --batch --quiet --pinentry-mode loopback --passphrase "" --quick-gen-key sm-test ed25519 sign never
  key=$(gpg --list-keys --with-colons | awk -F: "/^fpr:/ {print \$10; exit}")
  gpg --export "$key" > /root/key.gpg
  sign="--gpg-sign=$key --gpg-homedir=$GNUPGHOME"
  build() {  # folder, metadata
    mkdir -p "$1/files/bin" "$1/usr" && printf "%s" "$2" > "$1/metadata" && printf "#!/bin/sh\n" > "$1/files/bin/app" && chmod +x "$1/files/bin/app"
  }
  build /b/rt "[Runtime]
name=org.smtest.Platform
runtime=org.smtest.Platform/$arch/1
sdk=org.smtest.Platform/$arch/1
"
  flatpak build-export $sign --runtime /repo /b/rt 1 > /dev/null
  app() {  # version
    build /b/app$1 "[Application]
name=org.smtest.SystemApp
runtime=org.smtest.Platform/$arch/1
sdk=org.smtest.Platform/$arch/1
"
    echo $1 > /b/app$1/files/bin/version
    flatpak build-finish /b/app$1 --command=app > /dev/null
    flatpak build-export $sign /repo /b/app$1 stable > /dev/null
  }
  app 1
  flatpak remote-add --system --gpg-import=/root/key.gpg smtest /repo
  flatpak install --system -y --noninteractive smtest org.smtest.SystemApp > /dev/null
  app 2
  flatpak build-update-repo $sign /repo > /dev/null

  # The system bus, polkit and the Flatpak system helper, as on a desktop; polkit lets the test user act (an
  # administrator answering the password prompt), so what is tested is Flatpak, not polkit
  mkdir -p /run/dbus && dbus-daemon --system --fork
  /usr/lib/polkit-1/polkitd --no-debug > /dev/null 2>&1 &
  useradd -m tester
  printf "polkit.addRule(function (action, subject) { if (action.id.indexOf(\"org.freedesktop.Flatpak.\") == 0 && subject.user == \"tester\") return polkit.Result.YES; });\n" > /etc/polkit-1/rules.d/50-test.rules
  /usr/libexec/flatpak-system-helper --no-idle-exit > /dev/null 2>&1 &
  sleep 2
  ref=app/org.smtest.SystemApp/$arch/stable
  as() { setpriv --reuid=tester --regid=tester --init-groups env HOME=/home/tester "$@"; }

  reviewed=$(as flatpak remote-info --system --show-commit -- smtest $ref)
  before=$(as flatpak info --system --show-commit -- $ref)
  [ "$reviewed" != "$before" ] || { echo "FAIL: no update to test"; exit 1; }
  echo "== 1.0.0: flatpak update --system --commit=<reviewed>"
  if out=$(as flatpak update -y --noninteractive --system --commit=$reviewed -- $ref 2>&1); then echo "FAIL: a pinned system update was accepted: $out"; exit 1; fi
  echo "$out" | grep -q "without root permissions" || { echo "FAIL: another error: $out"; exit 1; }
  echo "refused, as on the laptop: $(echo "$out" | tail -1)"
  [ "$(as flatpak info --system --show-commit -- $ref)" = "$before" ] || { echo "FAIL: it changed anyway"; exit 1; }

  echo "== 1.0.1: asked again just before, then flatpak update --system (no --commit), then the installed commit"
  [ "$(as flatpak remote-info --system --show-commit -- smtest $ref)" = "$reviewed" ] || { echo "FAIL: the remote changed"; exit 1; }
  as flatpak update -y --noninteractive --system -- $ref > /dev/null
  [ "$(as flatpak info --system --show-commit -- $ref)" = "$reviewed" ] || { echo "FAIL: not the reviewed commit"; exit 1; }
  [ "$(cat /var/lib/flatpak/app/org.smtest.SystemApp/current/active/files/bin/version)" = 2 ] || { echo "FAIL: version 2 not deployed"; exit 1; }
  echo "installed the reviewed commit ${reviewed%"${reviewed#????????????}"} as tester"
  echo "PASS"
'
