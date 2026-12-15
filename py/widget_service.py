"""Simple Manager session service. Executed with python3 -I by systemd."""
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "vendor"))


if __name__ == "__main__":
    if os.geteuid() == 0:
        sys.exit("Widget data must run in a user session.")
    os.umask(0o077)
    from desktop_studio.daemon.service import main
    sys.exit(main())
