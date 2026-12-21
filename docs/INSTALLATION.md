# Installing Simple Manager

Download the file for your system from the [releases page](https://github.com/fleetwoodjohnr/simple-manager/releases).
From 1.0.0 releases are stable; betas (such as `v1.1.0-rc.1`) are marked as pre-releases.

## Which file

| System | File | Install with |
|---|---|---|
| Fedora, RHEL, openSUSE | `simple-manager-<version>.x86_64.rpm` (ARM: `.aarch64.rpm`) | `sudo dnf install ./simple-manager-*.rpm` |
| Ubuntu, Debian, Mint, Pop!_OS | `simple-manager_<version>_amd64.deb` (ARM: `_arm64.deb`) | `sudo apt install ./simple-manager_*.deb` |
| Any Linux | `Simple-Manager-<version>.AppImage` | `chmod +x` it, then run it |
| Windows 10/11 | `Simple-Manager-Setup-<version>.exe` | Run it. SmartScreen: **More info → Run anyway** (the builds aren't code-signed) |
| macOS | `Simple-Manager-<version>-arm64.dmg` (Intel: without `-arm64`) | Drag it to Applications. The first time: **System Settings → Privacy & Security → Open Anyway** |

Linux is what Simple Manager is built and tested on. Windows and macOS are **experimental**: their builds pass CI on
GitHub's machines, but nobody has used them on a real computer yet ([PLATFORM_COMPATIBILITY.md](PLATFORM_COMPATIBILITY.md)).

### Check the download

Each release has a `SHA256SUMS` file:

```sh
sha256sum -c SHA256SUMS --ignore-missing
```

`release-meta.json.sig` signs `release-meta.json`, which lists the same hashes with a key that never leaves the
maintainer's computer ([UPDATE_SECURITY.md](UPDATE_SECURITY.md)).

## What each one can change

| | rpm or deb | AppImage | Windows, macOS |
|---|---|---|---|
| Look at everything (system, apps, firewall, storage…) | yes | yes | yes |
| Remove apps and install updates (your system asks for your password) | yes | yes | Windows: winget |
| Firewall, DNS, SSH, restore points: changes made through the administrator helper | yes | no: view only | no |
| Desktop widgets and the GNOME Shell extension | yes | no | no |

The rpm and deb put these on your system, and remove them when you uninstall:

- the app, in `/opt/Simple Manager`;
- the administrator helper, `/usr/libexec/simple-manager/simple-manager-helper`, with its polkit policy
  `/usr/share/polkit-1/actions/app.simplemanager.helper.policy`. It runs only fixed, checked operations, and only after
  your password ([PRIVILEGE_MODEL.md](PRIVILEGE_MODEL.md));
- the desktop widget service, `/usr/lib/systemd/user/simple-manager-widgets.service` (off until you turn widgets on);
- the GNOME Shell extension, in `/usr/share/gnome-shell/extensions/simple-manager@fleetwoodjohnr.github.io`.

The app itself never runs as administrator. Don't start it with `sudo`.

## First start

1. Open **Simple Manager** from your app menu.
2. On GNOME, **log out and back in once** after installing or upgrading. GNOME loads its extensions when you log in,
   so the desktop features (widgets, panels, desktop icons) wait until then. The app tells you when it's needed.
3. If you used Fedora Firewall GUI or Desktop Studio, Simple Manager offers to take over their settings and then
   remove them. Nothing changes until you say so ([MIGRATION.md](MIGRATION.md)).
4. **Overview** shows what Simple Manager found. **System Checkup** runs every check once and lists what needs you.

## Upgrading

Simple Manager checks GitHub for new versions (**Settings → Simple Manager updates**). It installs one only if it
matches the signed release information. You can also install the new rpm or deb the same way as the first time: it
replaces the old version and its helper.

Each release is tested by upgrading from the release before it in throwaway Fedora and Debian containers
(`scripts/test-lifecycle-container.sh`, results in [TESTING.md](TESTING.md)).

## Repairing

If the helper is missing or changed ("The administrator helper is from another version. Reinstall Simple Manager"):

```sh
sudo dnf reinstall simple-manager        # Fedora
sudo apt install --reinstall simple-manager   # Debian, Ubuntu
```

## Uninstalling

```sh
sudo dnf remove simple-manager      # Fedora
sudo apt remove simple-manager      # Debian, Ubuntu
```

This removes the app, the helper, its policy, the widget service and the extension. It keeps what is yours:

- `~/.config/Simple Manager/` (settings, history, the GitHub apps you follow);
- `~/.config/simple-manager-desktop/` and `~/.local/share/simple-manager-desktop/` (widgets and their notes);
- the desktop icons you added, in `~/Desktop`;
- changes you made with it (firewall rules, DNS, desktop settings) stay as they are. Undo them in the app first if
  you want them gone; [RECOVERY_AND_ROLLBACK.md](RECOVERY_AND_ROLLBACK.md) says how for each.

Delete those folders yourself if you won't use Simple Manager again. For an AppImage, delete the file.
