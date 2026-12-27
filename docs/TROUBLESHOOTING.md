# Troubleshooting

The app's own **Troubleshooting** page walks through common problems (no internet, no sound, a full disk…) on your
computer. This page covers problems with Simple Manager itself.

## "Log out and back in first"

GNOME loads Shell extensions only when you log in, and on Wayland it can't reload one while you're logged in. After
installing or upgrading Simple Manager, its extension (widgets, panels, desktop icons, the firewall indicator) is the
old one, or none, until you log out and back in. Changes that need it wait and say so; nothing is half-done.

**Window snapping doesn't work after updating to 1.0.2.** Snapping and Super + Left/Right are fixed in the extension,
so they work only after you log out and back in; until then Desktop & Customization says "Log out and back in to finish
the update".

## Desktop

**A preset changes nothing.** Its button says **Matches your desktop now**: your desktop already looks like it (1.0.1
showed the profile you last kept as **In use**, even after other changes). Try another, or change a setting first.

**Windows go back to their place when I snap them.** In 1.0.1 a tiled window couldn't be snapped: tiling put it back.
1.0.2 takes the window out of the tiles while it is snapped. Log out and back in after updating.

**My TV isn't in the Cast list.** Open its Screen Mirroring, Smart View or Wireless Display page and keep it open: most TVs
can only be found while it shows. Then press **Search again**. A Chromecast has to be on the same network as this computer,
not on a guest network. The card says when this computer's Wi-Fi has no Wi-Fi Direct, which Miracast needs. Apple TV and
other AirPlay-only screens can't be used from Linux.

**It stays at Connecting, or says that the TV didn't connect.** Look at the TV: it may ask whether to allow this computer.
Close the GNOME Network Displays app if it is open: it keeps searching, and a search cancels a Wi-Fi Direct connection.
Check the name too: the list also shows your neighbours' TVs. In a building full of Wi-Fi networks the TV may miss the
computer's answer: try again closer to the TV, or press **Find them too** if the list offers it. Many TVs also take the picture
over your home network, which is steadier.

**The picture stutters or comes late.** With Google Cast (Chromecast and Google TV) the picture is a few seconds behind: GNOME
Network Displays sends it as a film, and the device's player stores some of it first. It suits films and slides, not games. Stuttering usually means that the processor has to compress the picture. A graphics chip can do that, but
Fedora leaves it out of its driver: with RPM Fusion switched on, `sudo dnf install mesa-va-drivers-freeworld` adds it for AMD
graphics. If the processor is still as busy when you cast again, remove the folder `~/.cache/gstreamer-1.0`: it remembers which
encoders there were, and is made anew.

**A TV is listed twice.** It can be reached in more than one way. Take **home network** or **Wi-Fi Direct** before **Google
Cast**: with some LG TVs, Google Cast from GNOME Network Displays is reported to freeze until the TV is restarted.

**Casting ends right away.** Some TVs, among them some from LG and Roku, refuse GNOME Network Displays; Simple Manager can't
change that. With a Chromecast, allow the firewall question when it comes. A VPN with a kill switch can block devices on your
own network: turn the VPN off while you cast.

**The Terminal widget says it couldn't start.** It needs VTE for GTK 4 (`vte291-gtk4` on Fedora, `gir1.2-vte-3.91` on
Debian and Ubuntu) and the rpm or deb (the AppImage's files aren't at a fixed place for GNOME to start). Until 1.0.2 it
was started by Desktop Studio's program, so it stopped after Desktop Studio was removed.

## "The administrator helper is from another version"

The helper in `/usr/libexec/simple-manager/` didn't come with this version of the app: an upgrade was interrupted, or
the AppImage is running next to an older rpm or deb. Reinstall the package
([INSTALLATION.md](INSTALLATION.md#repairing)). The AppImage never uses the helper.

## Updates

**"Another program was using the package database"**. dnf and apt let one program change packages at a time.
dnf-automatic and GNOME Software install updates on their own, sometimes for many minutes. Simple Manager waits up to
ten minutes for them, then stops without changing anything. Try again later, or see what's running:
`systemctl status dnf5-automatic.service`.

**"Can't update to a specific commit without root permissions"** (Brave, the GNOME runtime). Fixed in 1.0.1. Flatpak
lets only root ask for one exact version of a Flatpak installed for everyone, which is how 1.0.0 asked. Simple Manager
now updates those to the newest build, after asking the remote just before that it is still the one you reviewed, and
checks the installed build afterwards.

**A Flatpak from Fedora's own registry keeps coming back, or says "not the one reviewed"** (Thunderbird,
`org.fedoraproject.Platform`). Fedora's Flatpaks come from a container registry, and Flatpak gives each one a
different id on every computer. Since 1.0.1 Simple Manager compares the registry's own id for the build, which
`flatpak info` shows as **Alt-id**, instead of build dates.

**A Simple Suite app isn't offered** (Simple Budget, Simple Connect, Simple Share…). Fixed in 0.9.1: their packages
are recognized by name. A package installed from a repository is updated by that repository, not from GitHub.
Updates show only for packages installed from a downloaded file (dnf records `@commandline`) or with `rpm` itself.

**Your own GitHub app isn't offered.** Since 1.0.1, an rpm installed from a downloaded file, or an AppImage, is
checked by itself when its package names its GitHub project (`rpm -q --qf '%{URL}\n' <name>`). Otherwise add it under
**Updates → GitHub apps** (deb packages always need this: apt doesn't record that a package came from a file). Its
installed version must be known, and the release must publish a checksum (GitHub's digest or a checksum file).
Without one, Simple Manager can't check the file and won't install it.

## Folder colours

**"Could not read saved folder colors"** (Desktop Icons → Folder colours, and Remove Desktop Studio stopping there).
Fixed in 1.0.1. Desktop Studio's records name its icons through `~/.local/share/desktop-forge`, its old name, which is
a link to its folder; 1.0.0 didn't follow the link. If Remove Desktop Studio stopped there, press it again in 1.0.1:
your data was already copied, and it goes on from the colours.

## SELinux alerts

**snapperd**, "SELinux is preventing snapperd from create access on the unix_dgram_socket". Fedora's SELinux policy
doesn't let snapper's service create a kind of socket it asks for. snapper still works; the alert is harmless, but it
appears each time snapper's service starts.

- Since 0.9.1, Simple Manager no longer starts snapper's service to show the Backup page or run System Checkup: it
  reads `/etc/sysconfig/snapper` instead.
- Asking for the list of restore points ("Show them…") or making one still starts it, so each of those gives one
  alert. That's Fedora's to fix. A bug report you can file at <https://bugzilla.redhat.com> (product Fedora,
  component selinux-policy):

  > **Summary:** snapperd_t denied unix_dgram_socket create
  >
  > **Description:** Every time snapperd is started over D-Bus (for example `snapper list` run by root, or by a
  > program through D-Bus), SELinux denies it: "SELinux is preventing snapperd from create access on the
  > unix_dgram_socket labeled snapperd_t." snapper works regardless. audit2allow suggests
  > `allow snapperd_t self:unix_dgram_socket create;`.
  >
  > **Versions:** selinux-policy-45.33-1.fc45, snapper-0.13.0-5.fc45.
  >
  > **Steps:** `sudo snapper list`, then `journalctl -t setroubleshoot`.

  Attach the alert's full text from **SELinux Alert Browser** (`sealert -b`), or from
  `sudo ausearch -m avc -c snapperd`.

**Other programs** in the alert list are not Simple Manager: systemd-hostnamed (your network naming the computer),
Xorg or xrdp, and so on. To check which program an alert is about, open it in SELinux Alert Browser.

## ClamAV's version

Fedora ships **ClamAV 1.4**, ClamAV's long-term release. It gets fixes until August 2027 and definitions until
August 2028 ([ClamAV's support policy](https://docs.clamav.net/faq/faq-eol.html)), and Fedora updates it with your
system updates. clamav.net's front page shows the newest feature release (1.5), which isn't needed for protection.

To use the newest anyway, install clamav.net's own package. It goes into `/usr/local`, and Simple Manager uses it
before Fedora's: the Malware Scanner says which copy runs, and where its settings and definitions are. Your system's
updates don't update it: install each new version from clamav.net yourself.

Don't remove Fedora's `clamav` package to make room: clamav.net's rpm has the same name, so `dnf remove clamav` can
remove that one instead.

## DNS and VPN

Simple Manager sets DNS on your Wi-Fi and wired connections, never on VPN connections: a VPN keeps its own DNS, so
it doesn't leak. If a VPN stops resolving names after a change, reconnect it. If that doesn't help, open
**Network & Internet → Choose DNS for all networks…** and choose **Automatic — whatever the network gives you**: each
connection gets back the DNS its network offers. The **Websites won't load by name** check on the Troubleshooting page
shows which servers each connection asks, and the VPN's.

## "Simple Manager is not responding"

**After moving a lot to the Trash, or during updates (0.10.0).** Fixed in 1.0.0. In 0.10.0 Simple Manager moved files
to the Trash through GNOME's file services (GVFS). After a large cleanup (Rust `target` folders and npm or Cargo
caches can hold a million files), GVFS's metadata service stays busy for minutes, and each call to it waited 25
seconds, so the window froze. You may see `Error: Timeout was reached` in the journal (`journalctl --user -t simple-manager`),
and the desktop icons can freeze for a while too. Since 1.0.0 Simple Manager moves files to the Trash itself, deletes
caches and build folders instead of trashing them, and doesn't use GVFS in its main process. Wait for
`gvfsd-metadata` to finish (it shows in System Monitor), or log out and back in.

**The Trash couldn't be emptied (0.10.0).** Fixed in 1.0.0: a Trash of more than 50,000 files and folders was refused
without a reason. **Empty the Trash…** now checks a Trash of any size first (up to 5 million entries), and names
anything it leaves.

If the window still stops responding, Simple Manager writes one line to the journal saying for how long and what it
was doing: `journalctl --user -t simple-manager.desktop | grep blocked`. Please attach it to a report.

## Where to look

| What | Where |
|---|---|
| Everything Simple Manager did, with results | **Activity & History** (export as CSV or JSON) |
| The app's own messages | `journalctl --user -t simple-manager.desktop -t simple-manager`, or start it from a terminal: `"/opt/Simple Manager/simple-manager"` |
| Desktop widgets | `journalctl --user -u simple-manager-widgets` |
| Package removals and updates | `journalctl -u packagekit` |
| SELinux | `journalctl -t setroubleshoot`, or SELinux Alert Browser |

Reporting a problem: <https://github.com/fleetwoodjohnr/simple-manager/issues>. Attach the history export. Passwords,
keys and tokens are removed from it before anything is written.

## A system update offers another program with the same name

Fedora's `simple-mail` is a library for developers, not the app Simple Mail. Simple Manager marks it and won't install it
over the app, but `sudo dnf upgrade` in a terminal, or GNOME Software, would replace the app with it. To keep Fedora's
package out for good:

```sh
sudo dnf config-manager setopt fedora.excludepkgs=simple-mail updates.excludepkgs=simple-mail
```

New versions of the app from its own release files still install (checked in a Fedora 45 container). To undo it, run
`sudo dnf config-manager unsetopt fedora.excludepkgs updates.excludepkgs`. If you already exclude other packages from
those repositories, add their names to the same list.
