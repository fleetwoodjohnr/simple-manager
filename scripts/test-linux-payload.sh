#!/bin/sh
# Pass the root of an extracted DEB or RPM, or run in a throwaway installed system.
set -eu
root=${1:-}
unit="$root/usr/lib/systemd/user/simple-manager-widgets.service"
py="$root/opt/Simple Manager/resources/py"
test -f "$unit"
grep -Fxq 'ExecStart=/usr/bin/python3 -I -B "/opt/Simple Manager/resources/py/widget_service.py"' "$unit"
grep -Fxq 'Conflicts=desktop-studiod.service' "$unit"
for file in widget_service.py clive_insights.py home_trash.py sm_py.py; do
    test -f "$py/$file"
done
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp" XDG_CONFIG_HOME="$tmp/.config" XDG_DATA_HOME="$tmp/.local/share"
export GSETTINGS_BACKEND=memory DBUS_SESSION_BUS_ADDRESS="unix:path=$tmp/absent"
python3 -I -B - "$py" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
import widget_service
import clive_insights
from desktop_studio.daemon import service
from desktop_studio.customize.slideshow import Slideshow

assert service.provider_class("system")
assert Slideshow().tick() is None
assert not clive_insights.MANAGER.writes
PY
printf '%s\n' '{"id":1,"method":"clive.inspect","params":{"tool":"system","context":{}}}' |
    python3 -I -B "$py/sm_py.py" | grep -q '"kind":"system"'
python3 -I -B "$py/home_trash.py" | grep -q '"items": 0'
echo 'Verified widget, slideshow, CLIVE and Trash payloads'
