"""The terminal widget's window (Desktop Studio's terminal.py, vendored), started by Simple Manager's GNOME extension
(studio/terminalHost.js): python3 -I -B terminal_widget.py <light|dark|system> <widget id>."""
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "vendor"))


if __name__ == "__main__":
    if os.geteuid() == 0:
        sys.exit("The terminal widget runs in a user session.")
    from desktop_studio.terminal import main
    sys.exit(main())
