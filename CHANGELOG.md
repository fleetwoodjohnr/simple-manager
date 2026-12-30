# Changelog

## 1.5.0 — 2026-12-29

**Storage & Cleanup finds more, and says what really happened.** It was compared with a cleanup of the same laptop by
hand, and this release adds most of what it had missed there.

- **Fixed: the Trash kept folders with a socket or pipe in them**, which programs often leave in their folders, and
  folders that are read-only. One such file kept back 3.3 GB. Only device files are still refused.
- **Fixed: "All 25 items deleted" was said when one had stayed.** The result now counts and names what is left, and why.
- **Fixed: "About 0 MB freed" after cleaning system logs or packages.** On btrfs, Fedora's usual filesystem, the drive's
  free space changes only later. The sizes of the files themselves are now added up.
- **New: large folders git ignores, whatever their name.** Until now only names such as `build` and `dist` were known. A
  folder of 1 GB or more that your project's git ignores is listed under **Requires your review** with the biggest things
  in it. It is never recommended, and it goes to the Trash.
- **New: what Podman leaves behind**: layers no image uses any more, containers of interrupted builds, and unused volumes
  without a name. Volumes can hold a database, so they are one item that is never recommended, with a warning. Volumes
  you named are never offered.
- **New: old versions of Claude Code and Codex.** Both keep earlier versions when they update themselves. The one in use
  and anything newer stays.
- **New under System leftovers** (rpm and deb): earlier versions of snaps, and installers that GNOME Software and other
  apps downloaded through dnf's background service.
- **Before you clean up, the review says which of the chosen things you used in the last week.** Those would soon be
  downloaded or built again. **Leave them out** takes them off the list.
- **Worth knowing** now also shows offline mail, and AI tools with their models.

Nothing new is removed by the automatic cleanup.

## 1.4.0 — 2026-12-27

Your screen on a TV or projector, without a cable, and a tidier modern look. **Log out and back in after updating**: the
new parts are in Simple Manager's GNOME extension, which GNOME loads at login.

- **Cast to a TV or projector.** Set it up once under **Desktop & Customization → Cast to a TV or projector**. Then pick
  the TV in the island's new **Cast** tab or with the **Cast** button in quick settings. GNOME asks what to show: a whole
  screen, one app's window, or a virtual monitor that makes the TV an extra screen. Sound goes to the TV and comes back
  afterwards. **Stop casting** is in the same places.
- Works with Miracast screens (most smart TVs and wireless projectors) and with Chromecast and Google TV. **Apple TV and
  other AirPlay-only screens can't be used**: there is no program for that on Linux.
- **Chromecast and Google TV show the picture about half a second later**, as they do for a browser: Simple Manager sends it
  the same way, encrypted. Your firewall stays as it is for that. If it hides Chromecasts altogether, the Cast list says so
  and **Find them too** lets screens on your home network be found for five minutes. This way of sending was tested
  against a stand-in device, **not yet on a real Chromecast, TV or projector**. If yours doesn't show the picture, please
  open an issue with what `journalctl --user -u simple-manager-cast` says, without names and addresses.
- Miracast is done by GNOME Network Displays. Setting up installs it from your system's own repositories, after showing what
  that brings. When a TV takes Miracast over your home network and your firewall would refuse it, you are asked for your
  password, and only that one TV may connect, for five minutes.
- **Fixed: several notifications from one app were printed over each other** in the calendar menu, with the modern look.
  The newest now covers the others; click the pile to see them all.
- **Quick controls in the island are low rows now**, icon and name side by side, instead of big tiles: about twelve fit
  without scrolling. GNOME's own quick settings menu is slimmer too, and the buttons at its top are round again.
- **Fixed: tray icons were spread out in the dock.** Those of apps that started later came after the Wi-Fi and battery
  icons. Now all of them are side by side, before those.
- **Fixed: the sign that your screen is shared was far too big in the dock.** It is now as small as the icons next to it.
- **Fixed: custom firewall rules were never counted.** A port that only such a rule opens was shown as refused. The
  Firewall page now names zones with custom rules, and says when it can't tell.
- **Fixed: a phone hotspot's and virtual machines' firewall zone was called open to everyone.** It refuses what isn't
  listed.

## 1.3.4 — 2026-12-25

The dock no longer flashes over a maximized window. **Log out and back in after updating**: the fix is in Simple
Manager's GNOME extension, which GNOME loads at login.

- **Fixed: the dock flashed over a maximized window, with Auto-hide and with Intelligent hide.** It was out, but GNOME
  didn't draw it. The modern look takes the top bar away, so a maximized window covers the whole display, and GNOME may
  put such a window straight on the screen, without the dock over it. It drew the dock only while something moved.
  1.3.1, 1.3.2 and 1.3.3 changed when the dock hides, which was not the cause of this. Now GNOME draws the dock for as
  long as it is out.
- **Fixed: the same for the island's thin line and its volume display** over a maximized window.
- Full-screen videos and games still go straight to the screen while neither the dock nor the island is over them.

## 1.3.3 — 2026-12-25

The dock no longer drops and comes back under the pointer. **Log out and back in after updating**: the fix is in Simple
Manager's GNOME extension, which GNOME loads at login.

- **Fixed: with Auto-hide, the dock flashed when the pointer slipped past one of its ends.** Dash to Dock hid it although
  it had been asked to stay, and the next push brought it back.
- **Fixed: the dock on a second display flashed the same way, with Auto-hide and with Intelligent hide.** Only the main
  display's dock was held.
- On every display the dock now stays while the pointer is along the bottom under it or one of its menus is open, and
  goes a moment after you leave.

## 1.3.2 — 2026-12-24

The dock over windows that fill the screen, this time for every way of getting onto it. **Log out and back in after
updating**, then open Simple Manager once.

- **Fixed: the dock flashed, and left while you were on it.** 1.3.1 held it only when the pointer had pushed it up. A dock
  that was already there when an app filled the screen still left as soon as the pointer slipped off it, and closing one of
  its menus hid it and showed it again. Now it stays while the pointer is on it or in its menus, comes once and goes once.
- **Fixed: the dock was still hard to bring up after updating to 1.3.1.** The light push and the dock over full-screen apps
  needed **Use this look** pressed once more. Now a modern look that is on gets new settings by itself when Simple Manager
  starts. What you set yourself stays, and **Put my old desktop back** still restores everything.

## 1.3.1 — 2026-12-24

The dock and the island over windows that fill the screen, and desktop icons as close together as you like. **Log out and back in after
updating**: they are in Simple Manager's GNOME extension, which GNOME loads at login. If the modern look is already on,
press **Use this look** once more: it brings the two new dock settings.

- **Fixed: the hidden dock hardly came up.** Dash to Dock wanted a hard shove against the bottom edge; with the modern
  look a light push is enough now. **Push needed to bring it up**, under Dock, sets it.
- **Fixed: the dock went away while you were using it.** It stays for as long as the pointer is along the bottom of the
  screen, also beside its ends, and goes a moment after you leave.
- **The dock comes up over full-screen apps too**: videos, games and F11 pages. With the modern look this is on; **Show
  over full-screen apps**, under Dock, turns it off.
- **Fixed: the island at the top was hard to open over a maximized window.** Only its thin line reacted; now twice that
  width does, and it opens as before.
- **The island opens over full-screen apps too**: push the pointer against the middle of the top edge. Nothing of it shows
  until then. **Open it over full-screen apps**, under Top Bar, turns it off.
- **Desktop icons closer together**: on the Desktop Icons page, **Space between them** is Normal, Closer or Much closer.
  With small icons, Much closer takes at least a quarter less room. Every icon keeps its row and column, and Normal puts them back.
  It needs Desktop Icons NG, whose own files stay as they are; if a new version of it can't do this, the icons simply
  have their normal spacing.

## 1.3.0 — 2026-12-24

One button for a whole modern desktop, in your colors. **Log out and back in after updating**: most of it is in Simple
Manager's GNOME extension, which GNOME loads at login. Updating changes nothing on your desktop by itself.

- **Modern look**, a card at the top of Desktop & Customization: pick Dusk, Ocean, Forest, Rose or Graphite, your own two
  colors, or take them from your wallpaper, then press **Use this look**. **Put my old desktop back** returns everything
  as it was, wallpaper included. Your desktop is saved before the first change.
- **One dock with everything**: search, your apps, tray icons, Wi-Fi, sound and battery, and the clock. The top bar goes
  away and your windows get its space. The menus are GNOME's own and open above the dock. The dock steps aside for a
  maximized window; push the pointer against the bottom edge to bring it back. It needs Dash to Dock at the bottom of the
  screen; without it the normal bar returns. The Applications and Places menus go away with the bar.
- **Matching app icons**: a logo gets a rounded tile in its own color, an icon that already is a tile is sized to match.
- **Clearer glass in one color** for the island, dock, menus, widgets and overview, with thin outline icons in the
  island. Text stays readable on any color you pick. High contrast still gets solid surfaces.
- **App windows in your colors**: Files, Settings and other GNOME apps, after you reopen them. Apps with their own design
  and most Flatpak apps keep theirs.
- **The hills wallpaper in your colors**, light and dark.
- **Fixed: the app didn't say that you had to log out after an update.** Overview and Desktop & Customization now show it
  with a **Log out…** button, one notification says it too, and a look chosen before that is kept for the next login
  instead of going back after 20 seconds.
- Fixed: the dock's corners didn't match its glass after some presets.
- Fixed: while a song played, the island stayed as low as its Music tab when you picked another tab, so the lower part of
  that tab was cut off.

## 1.2.0 — 2026-12-24

The dynamic island. **Log out and back in after updating**: it is in Simple Manager's GNOME extension, which GNOME loads
at login. If you already use the Island look, the island appears by itself then.

- **A dynamic island at the top of the screen**, in place of the clock: a small notch with the time, or the song that is
  playing. Point at it and it opens; move away and it closes. **Super+I** opens it from the keyboard, Escape closes it.
- **Fifteen tabs in it**: music with a bar to jump in the song and the app's own volume; search for apps, files and
  settings; AI assistants, opened in your browser; calendar with reminders in your own words ("call mum 6pm"); notes;
  to-do; weather, drives and a timer; wallpapers, with a new one every day if you like; screenshots and converting files;
  a file shelf; task manager; screen time; clipboard; notifications; and quick controls. Each can be switched off.
- **Drag files onto it** to put them aside, then copy or move them all to another folder or app.
- **Notifications, volume and brightness show in it** for a moment.
- It becomes a thin line over a maximized window, and is gone in fullscreen. High contrast gives it a solid background.
- What it remembers stays on this computer: notes, the shelf, pinned copies and screen time, in a folder only you can
  read. Copies you don't pin are gone after you log out, and passwords from a password manager are never kept.
- The **Island** preset now uses it. It replaces the setting "Three separate islands".

## 1.1.0 — 2026-12-23

A glass desktop, a cleanup that removes what development tools leave behind, and GitHub apps you can see being checked.
**Log out and back in after updating**: the new look is in Simple Manager's GNOME extension, which GNOME loads at login.

- **Island, a new preset** under Desktop & Customization: three floating glass islands instead of a bar, a floating glass
  dock with a bar under the app you are using, and dark glass menus with one highlight color. The song that is playing
  shows beside the clock. Each part is also its own switch. High contrast turns the glass off.
- **Island hills**, Simple Manager's own wallpaper in light and dark, in the studio's Wallpaper section.
- **Cleanup removes what development tools leave behind**: Rust toolchains, stopped containers and unused images,
  `node_modules`, build folders, downloaded tools and old caches. Each says when it was last used and what you lose.
  Nothing used in the last 30 days is recommended, and the nightly cleanup never touches them.
- **System leftovers**: old system logs, old crash dumps and downloaded packages, with your administrator password (rpm
  and deb).
- **Fixed: the automatic cleanup could delete a Python environment** whose folder isn't called `venv` or `.venv`. An
  environment of any name is now never offered.
- **Every GitHub app is listed** under Updates with its version, the newest release and its state, also when it is up to
  date. New releases show within the hour while Simple Manager is open, and an app that is up to date no longer uses
  up GitHub's hourly limit.
- **Fixed: another program with the same name.** Fedora's simple-mail is a library; it was offered as an update of the app
  Simple Mail, which it would have replaced, and kept that app's own updates away.
- Simple Files, Simple ID and Simple Mail updates are checked by their projects' signing keys; Simple Games is recognized.
- Fixed: the dock opacity in presets, notification banner opacity after the first banner, and the bar's colors after
  switching between light and dark.

## 1.0.2 — 2026-12-21

Desktop & Customization fixed: window snapping, presets that change what they say, and desktop icon styles. **Log out
and back in after updating**: the snapping fixes are in Simple Manager's GNOME extension, which GNOME loads at login.

- **Window snapping works with tiling on.** In 1.0.1 a tiled window (the Productivity preset tiles) couldn't be
  snapped: dragging it to an edge put it back in its tile or swapped it with another, and Super + Left/Right were
  GNOME's own keys, so tiling pulled the window back to a random-looking place. Now a window dragged to an edge or
  corner, or moved with **Super + Left** or **Super + Right**, leaves the tiles and snaps to that half or quarter with
  the gaps; the other windows close up. Drag it off the edge, press the same key again, or **Super + Down**, and it gets
  its size back and rejoins the tiles. Dropping a tiled window on another, away from the edges, still swaps the two.
- **Presets show what they would change.** Each one's button says **Try (N changes)**; the one your desktop already
  looks like says **Matches your desktop now** and is **In use**. 1.0.1 kept showing the profile you last kept as in
  use, so trying the one you were already using changed nothing. The bar for a preset being tried stays at the top of
  the page and names what changed.
- **Every preset checked in a real GNOME Shell** (51, in a container): the top bar, animations, notification banners,
  window corners and borders, tiling and Dash to Dock read back after Try and Keep. Found and fixed: the floating top
  bar of Glass and Hyprland-inspired went back to the screen's edges whenever GNOME reloaded its style.
- **How icons look** on Desktop Icons: size, glass behind each icon (solid, frosted, liquid) with its tint and
  strength, pictures in colour or black and white, the colour of the names, and the icon theme, as in Desktop Studio.
  The style you made there shows and can be changed.
- **The Terminal widget starts again after Desktop Studio was removed.** It was started by Desktop Studio's program;
  Simple Manager now has its own copy (rpm and deb).
- Productivity's description says how to snap.

## 1.0.1 — 2026-12-21

Fixes from the first day with 1.0.0, and Automation on the days and at the time you choose.

- **Folder colours work with colours made in Desktop Studio.** Its records name the icons through
  `~/.local/share/desktop-forge`, Desktop Studio's old name for its folder. 1.0.0 didn't follow that link, so the list
  and every colour change failed with "Could not read saved folder colors", and **Remove Desktop Studio's files…**
  stopped there after copying your data. Press it again: it goes on from the colours, and also removes the
  desktop-forge links.
- **Flatpaks installed for everyone update.** Flatpak lets only root ask for one exact version, which 1.0.0 did ("Can't
  update to a specific commit without root permissions"). Simple Manager now asks the remote just before updating that
  the build is still the one you reviewed, updates, and checks the installed build afterwards.
- **Flatpaks from Fedora's registry** (Thunderbird, the Fedora runtimes) are compared by the registry's own id for the
  build (Alt-id) instead of its date, which could differ for the same build ("not the one reviewed").
- **GitHub apps are checked by themselves.** Any rpm installed from a downloaded file, or AppImage, whose package names
  its GitHub project is now checked like the Suite apps (Etcher, for example). The file is checked against GitHub's
  checksum or the release's checksum list, and must have the same package name.
- **Automation runs on the days and at the time you choose**, instead of daily or weekly at a random time. A run missed
  while the computer was off happens when it next starts. Existing schedules read as midnight.
- **Automation lists what each check found, with what to do**: a **Fix…** where the System Checkup has one (it runs
  only when you press it) and a button to the page that deals with it. Clicking a check's notification opens
  Automation.
- **"Keeps crashing" only for installed programs.** Crashes of copies inside your home folder, such as programs you
  build, are information. sm-native, Simple Manager's app scanner, no longer leaves a crash record when Simple Manager
  closes during a scan.
- Safe maintenance and the Checkup's cleanup fix say what they do since 1.0.0: caches and build folders are deleted,
  Simple Manager's own leftovers go to the Trash.

## 1.0.0 — 2026-12-21

The first full release, for Linux (Fedora, Debian and Ubuntu, with GNOME for the desktop features). Windows and macOS
stay Experimental: tested only on CI runners. What hasn't been run against a real install is listed in
[PLATFORM_COMPATIBILITY](docs/PLATFORM_COMPATIBILITY.md).

- **No more freezes after a large cleanup.** 0.10.0 moved files to the Trash through GNOME's file services, which
  stall for 25 seconds per call when they are busy (after a million files went to the Trash), so the window stopped
  responding. Simple Manager now moves files to the Trash itself, as the freedesktop specification says, and doesn't
  use those services in its main process. If the window is ever blocked for more than two seconds, one line in the
  journal says what it was doing.
- **Caches and build folders are deleted, not moved to the Trash.** Their programs make them again, and they only
  filled the Trash. The review says which items are deleted and which go to the Trash; your own files still go to the
  Trash.
- **A Trash of any size can be emptied.** 0.10.0 refused one of more than 50,000 files and folders without saying why.
  **Empty the Trash…** now checks it first, in the background with progress (you can leave the page), and anything
  that changed since, or can't be checked safely, stays and is named.
- **The cleanup review's button is always in reach**, however long the list: every dialog now scrolls its contents and
  keeps its buttons in view.
- **Updates go on while you use other pages.** Close the review while it runs; a spinner beside Updates shows it's
  going, and Updates shows how each source went when you come back. Each source is checked and recorded as soon as it
  finishes, instead of after a full check of everything.
- **Folder colours and folder shortcuts**, as in Desktop Studio: Desktop Icons → **Folder colours** gives a folder one
  of nine colours or your own (its icon in Files and on the desktop), puts a shortcut to it on the desktop, and resets
  it. Colours you gave folders in Desktop Studio are listed, and **Remove Desktop Studio's files…** carries them over
  with your widgets, profiles, reminders and to-dos.

## 0.10.0 — 2026-12-20 (beta)

- **A change you didn't keep in time is undone even if Simple Manager closes first.** Firewall, DNS and other changes that could cut a connection go back after 60 seconds unless you press Keep. Quitting now undoes them first, and after a crash the next start does.
- **Desktop profiles on a schedule**: **Schedule…** on a profile switches to it every day at a time you choose (Work at 9:00, Evening at 19:00), as Try and then Keep would. A day missed while the computer was off is skipped. Needs the installed rpm or deb, or the AppImage.
- **Packages nothing needs** can now be removed from the card: untick any to keep, review, and they go together with one password. Only packages still on the list, and nothing else: if it would take another package, it's refused.
- **Storage**: each of the largest files has **Open**, **Show in folder** and **Trash…** (checked first: a file that changed since the scan isn't moved, and a program isn't opened from here). A cleanup can be stopped between items.
- **Troubleshooting** offers the fix in place when it's one safe step: **Unmute**, **Set the volume to 50%**, **Restart the sound system**, **Turn Wi-Fi on**, then checks again.
- **Widgets**: when the widget service stops with an error, Background services says so, shows what it logged last, and offers **Restart**.
- **Restore points with Timeshift**, when snapper isn't set up for the system and Timeshift has a backup device. The administrator helper is protocol 5: install 0.10.0's rpm or deb for it.
- For developers: idle CPU and memory budgets checked in CI; more attack-style tests (emptying the Trash with links in the way, crafted profile files).

## 0.9.1 — 2026-12-20 (beta)

- **Desktop Icons has its own place in the sidebar**, and opens on a grid of your apps: click one to put it on the desktop. Your own program, and the icons on the desktop now, are below. **Applications** has **Add to desktop** for an app with a menu entry, or an AppImage. In the command palette: “add to desktop”, “desktop shortcut”.
- **Removing an app says what it changes**: your apps that go with it, its programs running now, its services and login items, about how much space it frees, what it uses that stays and what nothing needs afterwards (for a Flatpak, its runtime and whether another app uses it), and your settings and data folders it leaves behind, with their size.
- **Updates for Simple Budget, Simple Connect and Simple Share** now show. Simple Suite packages are recognized by name (their packages name no project page), and one installed with `rpm` itself counts like one installed from a file. Simple Connect and Simple Share are checked against their own update signatures, with the keys pinned from their projects; the file and version they sign must match.
- **Flatpaks from Fedora's registry** (Thunderbird, the org.fedoraproject.Platform runtimes) are no longer offered for ever and no longer fail with “the installed version is not the one reviewed”: Flatpak gives their builds different ids on every computer, so they're compared by build date.
- **Updates and removals wait up to ten minutes** for another program installing updates (dnf-automatic, GNOME Software), instead of one minute.
- **ClamAV, said plainly**: the Malware Scanner says which ClamAV runs and what it is (Fedora's 1.4 is ClamAV's long-term release, fixed until August 2027), with its FreshClam settings and definitions folder. ClamAV's own build from clamav.net, in `/usr/local`, is used first when installed.
- **Fewer SELinux alerts**: the Backup page and System Checkup no longer start snapper's service (Fedora's policy refuses it a socket each time it starts); they read `/etc/sysconfig/snapper`. Asking for restore points or making one still starts it: [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) has a bug report for Fedora.
- The red Remove button is darker, for contrast (white text on it was 4.4:1; now 5.4:1).
- New guides: [installation](docs/INSTALLATION.md), [troubleshooting](docs/TROUBLESHOOTING.md) and [development](docs/DEVELOPMENT.md).

## 0.9.0 — 2026-12-20 (beta)

- **Desktop icons** (Desktop & Customization → Desktop icons): put any installed app on the desktop, or make an icon for a program, script or AppImage you choose, with your own name and picture; it can open in a terminal. Take icons off again (they go to the Trash). If GNOME's desktop icons are off, one switch turns them on. Nothing is run when you add an icon, and a program's permissions are never changed.
- **Apps Simple Manager replaced** (Settings): take over Fedora Firewall GUI's settings and move its settings file to the Trash; remove Desktop Studio and CLIVE: its services are stopped and switched off, its extension taken off GNOME's list and its files moved to the Trash (they stay there until you empty it). Your widgets, reminders, to-dos, desktop settings, profiles and desktop-icon style are kept. Removing either app's package goes through Applications' review, with one password. Your own source folders are never touched.
- **Desktop data moves** to Simple Manager's own folders (`~/.config/simple-manager-desktop`, `~/.local/share/simple-manager-desktop`) when Desktop Studio is removed; until then both apps use Desktop Studio's.
- **Profiles**: copy, rename, export to a file, import one (checked: only known settings in range; nothing is applied until you choose to), and compare one with your desktop now.
- **Widgets**: copy a widget, lock it in place, bring it to the front or send it to the back, and export or import your widgets as a file (checked: only kinds and options offered here; your weather place stays out).
- **Keyboard map**: a keyboard drawn on screen for the modifier keys you choose, showing which keys are GNOME's, the desktop's, yours, kept by GNOME or apps, or used twice. Click a key in use to change it.
- **Window rules**: size a rule's window by dragging its corner on a picture of your screen, and a warning on a rule that never applies because a rule above it already catches the same windows.
- **System Checkup** says how sure each finding is: read from this computer just now, or an estimate to check before acting on it.
- **Applications → Runtimes no app uses**: Flatpak runtimes left behind by apps you removed, as Flatpak itself decides, removed after you choose them (each checked again just before; ones installed for everyone ask for your password).
- **Performance** shows how much memory and processor time the widget service uses, with advice when it's a lot. The desktop extension runs inside GNOME Shell and can't be measured on its own; the page says so.
- **Malware Scanner**: choose the largest file to scan (25 MB to 2 GB). Folders are now scanned 64 levels deep; ClamAV's default of 15 left deeper ones out without saying.
- **Restore points** (Backup & Recovery, Linux with snapper): list snapper's snapshots of the system and make one, each with your password; **Fix recommended** offers to make one before changing the system, and changes nothing if it can't. Going back to one stays with the boot menu or snapper. The administrator helper is protocol 4: install 0.9.0's rpm or deb for it.
- **Packages nothing needs** (Applications; dnf5 and apt): what autoremove would take, with sizes on dnf, and the kernels installed with the one running now. Shown only, with the command that removes them and the one that keeps a package.
- **Storage**: the 200 largest files of the last scan, narrowed by size or by how long since they changed. On Linux, **What uses the space** can also scan another drive (choose it in the list); cleanup suggestions still come only from your home folder.

## 0.8.0 — 2026-12-15 (beta)

- **DNS for all your networks**: one choice (Quad9, Cloudflare and the others, or each network's own) is saved with every Wi-Fi and wired network, so it stays when you move between them. A VPN is never changed, nor the extra connections VPN apps make for their kill switch and leak protection: choosing DNS on Proton VPN's leak protection could break the VPN, and Proton deletes that connection, so the choice disappeared. While a VPN is connected the page says it is answering lookups, and your choice applies after it disconnects.
- **Updates ask for your password once**: apps installed from GitHub (the Simple Suite's packages) now install together, instead of one password prompt per app.
- **Cleanup**: Select recommended, Select all and Clear, and a checkbox for each group.
- **Malware Scanner**: scan quick locations, chosen files, a folder or a drive with ClamAV, and schedule a quick scan (on AC power only). A flagged file can be moved to **quarantine**, where it can't run, after ClamAV checks it once more; restore it with a warning, or delete it for good. The engine card says how old the definitions are and whether FreshClam keeps them current. Not real-time protection.
- **Scan exclusions**: cleanup's **Never suggest** for a file or folder, and the Malware Scanner's **Skip a folder…**, kept apart and listed where you can undo them.
- **System Checkup** suggests caches and leftovers that can go (from your last home scan), and **Fix recommended** can move them to the Trash.
- **Troubleshooting**: four more read-only checks: websites won't load by name, running out of space, something failed to start, and an app keeps crashing.
- **Activity & History** is a day-by-day timeline with an area filter, and **Undo** on changes that can still be undone.
- **Security Center → Known vulnerabilities**: waiting updates whose advisories name CVEs, with the ones CISA has seen used in attacks first.
- **Automation**: a security audit and a cleanup scan can run by themselves too; the cleanup scan can also move caches and leftovers to the Trash if you turn on safe maintenance.
- Sketch changes in Desktop Studio inside Simple Manager, review them together and try a timed GNOME preview. Arrange and resize widgets on the layout canvas.
- Choose pictures for the wallpaper gallery or select a slideshow folder. The experimental Linux widget service can take over background updates from Desktop Studio. Read the [migration guide](docs/MIGRATION.md) before switching.
- **CLIVE removed**: Desktop Studio's assistant stays in Desktop Studio. Simple Manager no longer has a CLIVE page, and its extension no longer draws the CLIVE card.
- See critical findings, evidence, coverage limits and elapsed time in System Checkup. Administrator actions require individual selection. Supported fixes check the active setting again.
- Linux cleanup rechecks directory identities and cache markers. Permanent Trash confirmation expires when the reviewed tree changes. The app no longer reports estimated allocation as freed space.
- **System Checkup**: one list of what needs attention from every part of the app (Security Center findings, updates waiting, nearly full drives, failing drives and worn batteries, temperatures at their limit, failed services, slow-computer causes, no snapshots or backups), most important first, with where to look. It also says what it could not check. **Fix recommended** bundles the fixes the Security Center already offers: you read what each does, tick the ones you want, and they are done one after the other and can be undone afterwards. A fix that could cut a connection (and so reverts by itself unless kept) is never part of the bundle.
- **Troubleshooting**: read-only checks for *No internet* (link, route, name lookup, direct connection: tells a dead connection from a DNS problem), *Wi-Fi problems*, *No sound*, *Slow computer* and *Overheating*. Each shows its steps and a plain verdict. Only the internet check reaches outside, and the page says so: one name lookup and one connection to 1.1.1.1.
- **Backup & Recovery**: which snapshot and backup tools are set up and how recent the last snapshot is (snapper, Timeshift, Déjà Dup on Linux; Time Machine on macOS and System Restore on Windows, experimental), and every change made from Simple Manager that can be undone. It makes and restores no snapshots itself.
- **Automation** (Linux): *System Checkup*, *Look for updates* and a *Quick malware scan* (on AC power only) can run by themselves every day or week as systemd user timers, off until you turn them on. They only look and tell you; they never install or change anything, and only tell you when something new needs attention. Windows (Task Scheduler) and macOS (launchd) come later.
- Not yet: running checks on battery or idle only; scheduled cleanup; a restore test for backups.


## 0.7.2 — 2026-12-15 (beta)

- **Window rules** (Desktop & Customization → Window rules), GNOME: say what happens to a window when it opens: float or tile it, put it on a workspace or display, give it a size, centre or maximise it, keep it on top, show it on every workspace, make it see-through, or turn off window effects for it. Pick the app (or give a window class or part of the title, or a pattern); the rule higher in the list wins; any rule can be switched off. A rule that can't work is explained and nothing is saved.
- **Widgets** (Desktop & Customization → Widgets): add, hide, show and remove the clock, weather, stocks, calendar, reminders, to-do, news, system monitor, terminal and CLIVE widgets, choose their display, and set each one up in plain words (12-hour clock; place, units and update time for weather, with a place search; symbols; news topics and feeds; which disk and temperatures the system monitor shows). **Move them on the desktop** starts dragging them into place. How all widgets look (glass, opacity, roundness, blur, text size, colours), and saved arrangements you can use again.
- **CLIVE** (Desktop & Customization → CLIVE assistant): chat with Desktop Studio's assistant from Simple Manager, see its plan and approve it, answer its questions before it acts, stop it, and open earlier conversations. It still runs as Desktop Studio's own service, with the models, keys and app access you set there. Simple Manager sends nothing else to it, and the activity log records that you sent a message or answered a question, never what was said.
- **Background services**: the services Desktop Studio runs for the desktop (widget data, CLIVE, CLIVE's local model) are listed with whether they run, and can be started, stopped and restarted from the Widgets and CLIVE pages.
- Not yet: CLIVE using Simple Manager's own read-only information (that needs a change inside CLIVE), and Desktop Studio's wallpaper slideshow (its service does that; keep it running).

## 0.7.1 — 2026-12-15 (beta)

- **Keyboard shortcuts** (Desktop & Customization → Keyboard shortcuts), GNOME. Change the shortcuts for tiling, snapping and the scratchpad, for windows, workspaces and displays, and for GNOME itself. Press the keys, or pick them with switches (Super, Ctrl, Alt, Shift) and a key list, which works for combinations GNOME takes before this window sees them, such as Super + Left. If the combination is already used, you are told by what, and nothing changes until you say to use it for the new one; one that would stop a key working in apps (a bare letter) is explained and refused. Reset puts one back.
- **Shortcuts that run a command** (open an app, run a script): add, change or remove. They run as you whenever the keys are pressed, so the page says to enter only a command you trust.
- Needs nothing new installed: key combinations are read inside Simple Manager, and the tiling shortcuts are found in Simple Manager's extension or Desktop Studio's, whichever is installed.
- Still in Desktop Studio for now: widget layout and widget settings, window rules, CLIVE, and the weather, news and calendar service the widgets use.

## 0.7.0 — 2026-12-15 (beta)

- **Desktop & Customization** (GNOME): Desktop Studio's settings, presets and profiles, in plain words, with a search. Windows, animations, tiling and snapping, workspaces, top bar, dock, wallpaper, notifications, mouse and touchpad, and more. A setting changes as soon as you set it. A preset (Minimal, Productivity, macOS-, Windows- and Hyprland-inspired, Glass, Compact, Gaming) is **tried first and goes back after 20 seconds unless you keep it**; it also goes back if you quit. Save how your desktop is now as a profile.
- **Desktop Studio's widgets, tiling and effects can now run from Simple Manager's own GNOME extension** (rpm, deb). **Use Simple Manager instead…** turns Desktop Studio's extension off and ours on; your settings, widgets and keyboard shortcuts stay as they are (both read the same files), and **Give back** reverses it. The two never run together: if Desktop Studio's extension is turned on again, ours lets go first. Until you do this, the extension does what it did before: the firewall shield only.
- Still in Desktop Studio for now: widget layout and widget settings, window rules, keyboard shortcuts, CLIVE, and the weather, news and calendar service the widgets use. Keep it installed.
- After updating, **log out and back in** once: GNOME loads an extension only at login, and the page waits for that before it offers the switch.
- The shield switch (Firewall page) and the desktop parts no longer depend on each other: turning the shield off while the desktop parts run keeps the extension on.

## 0.6.2 — 2026-12-14 (beta)

- **A simple firewall profile editor.** Pick a profile (zone) and see each service in plain words, with a risk label, advice, whether a program here is using it, and an on/off switch, as in Fedora Firewall GUI. Search finds any service; ports opened by number say what they are.
- **Change any firewall profile.** Every saved network is listed with its zone, not only the one you're connected to; zones no network uses can be changed too; and you can change the default zone (it reverts after 60 s unless you keep it).
- **SSH server switch** in the Security Center: off stops it and keeps it from starting with the computer, sockets included.
- **Fixed: after Simple Manager updated itself (rpm, deb), anything needing your password failed** with “Your account is not allowed to do this”, for example taking over Fedora Firewall GUI's settings. The restart no longer causes it. **Updating from 0.6.1 still restarts the old way once: quit Simple Manager and open it again**; it tells you if you forget.
- **Fixed: results at the top of a page** (Security Center, Firewall) are now scrolled into view, so a button further down no longer seems to do nothing.
- **Open With installs right away.** An .rpm or .deb opened with Simple Manager goes straight to your system's password prompt. One that would remove or downgrade packages stops at the review, with the reason. AppImages, and files chosen, dropped or downloaded inside the app, are still reviewed first.
- **Security Center → VPN.** Proton VPN's state and its last logged problem, with connect, disconnect, sign out and open; other VPNs set up in NetworkManager, with connect and disconnect. It says when something is likely to break the internet or name lookups: blocking connections Proton VPN left behind (**Restore internet** removes them), lookups going around the tunnel, DNS required to be encrypted while a VPN is up, and the kill switch being off. **Test name lookups** asks for one name past the cache and says which interface answered.

## 0.6.1 — 2026-12-14 (beta)

Fixes for updating, opening package files with Simple Manager, a firewall shield in the top bar, and temperatures in Fahrenheit.

- **Updates: package files could fail with "Failed to acquire system repo lock".** dnf5 refuses to change packages while another program is reading the package database. Simple Manager's own app list and security check read it in the background, so one that ran while you typed your password made the update fail. Simple Manager now does these one at a time, waits until no other program (GNOME Software, dnf) is reading the database before installing, and if it's refused anyway, plans the update again and asks once more. If it still can't, nothing changed and it says why.
- **Simple Manager updates itself in the rpm and deb** through PackageKit, like other package files. It installs only after the signed release checks, and only if the new package updates Simple Manager itself, removes nothing and downgrades nothing. It asks for the administrator password, then offers to restart. Before this, the rpm's own update could fail the same way, through dnf at quit.
- **Open With → Simple Manager** for .rpm, .deb and AppImage files (rpm and deb installs). The file opens in the install review, also when Simple Manager is already running. Nothing installs until you choose Install.
- **Firewall**: the status says whether firewalld is running and is refusing connections, with how many it refused in the last day when logging is on. A default zone you've changed from how firewalld ships it is judged by what it lets in, not by its name: a tightened "FedoraWorkstation" zone is no longer reported as loose, and its description says it was changed.
- **Firewall → Shield in the top bar** (GNOME with firewalld, rpm and deb): a shield beside the Wi-Fi, sound and battery icons while the firewall is on. It comes as Simple Manager's own GNOME Shell extension, which only reads firewalld's state; the switch on the Firewall page turns it on or off (your own setting, no password). After installing, it appears once you log out and back in.
- **Settings → Temperatures**: Celsius or Fahrenheit, for Hardware and Performance.

## 0.6.0 — 2026-12-14 (beta)

Your computer: storage and cleanup, performance, hardware, and what starts with it.

- **Storage & Cleanup**:
  - Each drive's free space, and how it changed over the last month.
  - Scan your home folder to see what uses the space: a map of folders you can open, space by type, the largest files, and virtual machines, containers, Flatpak apps, development tools and games with where they are. The scan only reads. It doesn't follow links or enter other drives, and it counts a file with several names once.
  - Cleanup suggestions, each with what it is, why, what it costs and how to get it back:
    - Simple Manager's own leftover downloads;
    - caches their programs make again (thumbnails, shader caches, pip/npm/Yarn/Cargo/Go, browser caches when the browser is closed, project build output);
    - for your review, installers and anything untouched for 90 days in Downloads.
  - Nothing is chosen for you. What you choose is checked again and moved to the Trash, never deleted, and every cleanup is listed. Emptying the Trash is separate and asks first.
  - Duplicate files (Linux): identical copies in your own folders. You choose which copy goes, and both are compared byte for byte first.
  - How this stays safe: docs/CLEANUP_SAFETY.md.
- **Performance**:
  - Processor, memory (and memory pressure), drives, network, graphics and battery, live, with graphs of the last 1, 5 or 15 minutes.
  - Processes with what each is, where it came from and its connections. End your own (a request to close) or lower their priority, after a review; Simple Manager and the session's own parts are protected.
  - Power profiles: Power saver, Balanced, Performance, as the system offers them.
  - *Worth looking at*: memory pressure, low space, repeated crashes, throttling, a busy program, each with its evidence.
- **Hardware** (read-only, no password): drive health from the system's SMART data, with a verdict and its reasons (NVMe wear, spare blocks, errors, temperature; SATA failure prediction and bad sectors). Also TRIM, battery health and cycles, temperatures, processor and virtualization, memory, graphics, firmware and boot mode, TPM, displays, network, USB, sound and Bluetooth. No serial numbers are read.
- **Startup & Services**: what starts when you sign in and when the computer starts, what each is for, and whether turning it off makes sense. Turn off a login app or one of your own services after a review, and restore it from *Changes made here*. The desktop's own parts are kept on; system services and anything unknown are review-only. Also the scheduled tasks (timers) and the last start-up time.

## 0.5.0 — 2026-12-14 (beta)

Security: the Security Center with fixes you review and can undo, the firewall, DNS, encryption and privacy, antivirus status, and taking over Fedora Firewall GUI's settings.

- **Security Center** (read-only): what was checked on this computer and what it found, each finding with why it matters, what to do, what that affects, and where the recommendation comes from. Ignore and Show again. Firewall findings use Fedora Firewall GUI's rules; also SELinux or AppArmor, Secure Boot, disk encryption, screen lock (GNOME), the system crypto policy and automatic system updates. Overview links to it.
- **Security Center: Fix Now and Restore.** Close ports 1025–65535 or remove Samba client from a firewall zone (Fedora Firewall GUI's fixes) and log refused connections, from the rpm or deb; GNOME's blank delay and screen lock from any copy. Each fix is reviewed first and listed for Restore; closing 1025–65535 reverts by itself after a minute unless you keep it.
- **Firewall** (firewalld): each active zone with the networks that use it and what it lets in, services with their ports; the programs waiting for connections and, for each, whether other computers can reach it and through what, or why that can't be told; refused connections in the last 24 hours when logging is on. Reading never asks for a password. From the rpm or deb: allow or stop allowing a service or port in a zone, and panic mode (only at the computer), each reviewed first. Stopping something and panic mode revert by themselves after a minute unless kept. Put each network in a zone of its own, saved with the network, after seeing what the old and new zones let in. Firewall changes and Security Center fixes share one *Changes made here* list.
- **Security Center → Vulnerabilities attackers are using** (Fedora and other dnf5 systems): download CISA's list of exploited vulnerabilities, and the security updates waiting are checked against it on this computer. Updates that fix a listed flaw are a critical finding. Nothing about this computer is sent.
- **Privacy** (GNOME): turn the camera, microphone, location services, recent files and app usage off or on, each after a review of what it really changes, and restore it later. See what apps were allowed or refused through the desktop portal, whether crashes are reported automatically, and whether this computer is announced or shares anything on the local network.
- **Security Center → DNS protection, encryption and SSH** (rpm and deb): Fedora Firewall GUI's levels. DNS protection Off to Strict, local network names, and (Fedora and RHEL) the crypto policy with the SSH server's settings, each reviewed first and restorable; Strict DNS reverts by itself unless kept. Where Fedora Firewall GUI set them, *Take them over…* moves its settings to Simple Manager unchanged and removes its files, only if they are exactly what it wrote.
- **Security Center → antivirus status**: Microsoft Defender (on, real-time and tamper protection, how old its definitions are) or the antivirus that replaced it; Gatekeeper, System Integrity Protection and XProtect on macOS; ClamAV's definitions on Linux when it's installed. Read-only: nothing is scanned or sent.
- **Security Center → Encryption** (Linux): each drive's partitions, whether they're encrypted (LUKS) and unlocked now, and what's mounted from them.
- **Network & Internet → DNS** (Linux): which servers each network uses and the one asked now, whether lookups are encrypted (DNS over TLS) and checked (DNSSEC), what each setting means, and where the settings come from, including the DNS protection level. From the rpm or deb, at the computer: choose who answers lookups on one network (Quad9, Cloudflare, Mullvad, AdGuard, or the network's own), with DNS over TLS when supported or always; it reverts by itself after a minute unless kept.
- **Overview** and the Security Center's checks no longer ask for an administrator password. Connecting to firewalld asked for one wherever its write action isn't free: Fedora editions other than Workstation and KDE, or a user who isn't an administrator or isn't at the computer. And on those editions firewalld shows zone settings only after a password: they're now left unread, and the page says so.
- **Updates** (Windows, experimental): winget. Its available updates are listed, and each one is installed at exactly the reviewed version, from the winget source only. Checked on GitHub's Windows runners; updating hasn't been run on a real PC yet.
- **Applications**: the removal dialog could vanish, frozen on *Removing…*, when the app list was refreshed at the same moment (right after an install, say), so the result was never shown. And the check that an app is really gone could reuse a scan that started before the removal; it now always waits for one that starts after.
- **Install**: drop an RPM, deb or AppImage on the dialog, or give its https download address (every redirect must stay on https; at most 4 GiB). Like a file you choose, it is shown with its SHA-256 to compare with the publisher's, and history says where it came from.
- **Install**: after an AppImage is installed: *Open*, *Add to the app menu* and *Show in folder*. The menu entry is Simple Manager's own: when an update gives the AppImage a new file name it follows, and removing the AppImage removes it.
- **Install**: the Simple Suite list says it is looking for installed apps while it does (about 5 s), and says why if it can't be listed, instead of staying blank.

## 0.4.0 — 2026-12-13 (beta)

Updates: every app's updates in one place, installing apps, and automatic updates for verified ones.

- **Updates**: every available update from the package manager or store that installed each app: system packages on Linux (through PackageKit), Flatpak apps and runtimes, and Homebrew on macOS (experimental). Release notes, advisory links, security fixes, what to restart. Review shows exactly what each update would do, including other packages it brings or removes. Updates that would remove protected or essential packages, downgrade anything, or come from a repository or Flatpak remote with signature checking turned off are refused, with the reason: PackageKit itself installs those. Sources run one at a time and a failure doesn't stop the others; afterwards Simple Manager checks again before saying anything was installed. Skip a version; *Check again* downloads fresh package lists.
- **GitHub apps**: add any app whose updates come from a GitHub project's releases, and Simple Suite apps are checked automatically. Simple Manager chooses the right file for your system with Simple Setup's rules, checks it against GitHub's published checksum, and installs RPM and deb files through your package manager (password every time; only as an update of the same package) or replaces AppImages (the old one goes to the Trash). No GitHub sign-in is used unless you add a token for private projects. Releases of Simple Vault, Simple Budget, SimpleCAD and Simple Pod are used only when their checksum list carries a valid signature by the project's own key, built into Simple Manager. An old release re-tagged as newer is refused. A GitHub update is reported as installed only with proof, and an AppImage stays tracked under its new file name. Release files are refused for packages a repository also offers, so the two never compete.
- **Private GitHub projects**: save a GitHub token, kept in your system's keyring and never as plain text. It is sent only to api.github.com, and only for projects GitHub doesn't show without it.
- **Install an app** (Applications → *Install…*): a Simple Suite app, or the latest release of any GitHub project. Before anything is downloaded you see which file, why, and what it is checked against; a project with no checksum isn't installed. The file is downloaded and checked, then the review shows exactly what installing does. RPM and deb files install through your package manager (password every time), but only as a new package: a file naming a package that is installed already, or one your distribution's repositories provide (a file calling itself `sudo`), is refused, as is anything that would remove or downgrade a package. AppImages go to your Applications folder and are never written over an existing file. Afterwards the app's updates are checked under Updates. You can also install an RPM, deb or AppImage you downloaded yourself: the review says Simple Manager couldn't check where it came from and shows its SHA-256 so you can compare it with the publisher's.
- **Automatic app updates** (opt-in, Settings): be told when updates arrive, or let verified ones install by themselves while Simple Manager is open: your own Flatpaks that ask for no new access, and apps whose publisher signs their downloads, in the same major version. Choose whether that may happen on battery, on metered networks, only while idle, or within set hours. Everything else waits for you, and each update says why; you can keep any app for yourself.
- **Other update sources**: for apps whose publisher has its own update feed: electron-builder feeds (`latest-linux.yml`, checked against its SHA-512 checksums) and signed manifests (checked with the publisher's public key, which you enter). They update the app the way it is installed, with the same checks as GitHub apps. Nothing from a feed is ever run. Apps with only a web page are listed under *Check these yourself*, with a link.
- **Developer tools**: cargo tools from crates.io, pipx tools and npm tools in your home folder are checked and updated with their own commands, to exactly the version you reviewed (pipx: the newest). New *Developer tools* filter.
- When a release holds another file that fits just as well, the GitHub apps dialog names it and asks you to confirm the choice or set a file pattern.
- *Check again* asks GitHub again instead of using the 10-minute cache. An AppImage is replaced only by the same app, even when a release holds several (Simple Vault and Simple Vault Reader).
- Release notes for system packages: on Ubuntu and Debian, where they take about two seconds each to download, the list shows after at most 20 seconds and the rest are read when you open an update.
- The page says which sources it checked and which it doesn't check yet; it never says "up to date" about something it didn't check. On Windows it says it can't check yet.
- Flatpak updates install exactly the version you reviewed, and the review lists any new access (internet, files, devices…) the update would give the app.
- Repository signature checks fail closed: a repository counts as signed only when its effective settings say so.
- Input checks no longer accept a trailing newline in package names and Flatpak IDs (harmless before: names were always passed after `--` and matched exactly).

## 0.3.0 — 2026-12-13 (beta)

Applications: everything installed, and safe removal.

- **Applications** lists every installed app on Linux, Windows and macOS, whatever installed it: DNF/RPM, APT, pacman, Flatpak, Snap, AppImages, cargo, pipx and npm tools, Windows installers, Homebrew and app bundles. Each shows where it came from and how Simple Manager knows. It uses Simple Setup's discovery engine through a small new program, `sm-native`.
- **Remove…** first shows the whole plan: what you chose, packages that need it, and ones nothing else needs any more. Anything protected by the package manager, essential to the system, or the running kernel is refused before any password prompt. On Linux, system packages are removed by PackageKit, which asks for your password itself; Simple Manager adds no administrator code for this. If anything changed since you reviewed it, nothing is removed. A fresh scan confirms the app is gone.
- Flatpaks, Snaps, AppImages and cargo, pipx and npm tools are removed with their own commands, as you. Windows (winget) and macOS (Homebrew, app bundles to the Trash) removal is experimental.
- **Flatpak sandbox permissions**: see what each Flatpak may reach, take permissions away, give them back, or undo your changes. Simple Manager never gives an app more than it came with.
- Without PackageKit (some minimal installs), system packages are listed but not removed, and Simple Manager says so.

## 0.2.0 — 2026-12-13 (beta)

The Linux foundations for changing system settings safely.

- **What the firewall lets in**: Overview → Protection lists, for each active firewalld zone, the connections and what other computers can reach: services, ports, protocols, source and forwarded ports, and how many custom rules there are. A zone that accepts everything (like *trusted*) shows *Everything*, and the firewall shows *Partly open*. It is read through a new background helper that reuses Fedora Firewall GUI's firewalld code.
- **nftables-only systems** (Debian, Arch and others without firewalld or UFW): *Check with administrator rights* reads the ruleset with your password and reports whether incoming IPv4 and IPv6 connections are dropped by default.
- **Administrator helper**: the rpm and deb now install `simple-manager-helper`, root-owned, with a polkit action that only the person at the computer can authorize. It accepts two fixed verbs and nothing else. AppImage and development copies never use it.
- The packages now depend on `python3`, Python's GObject bindings and polkit.

## 0.1.0 — 2026-12-13 (beta)

The foundation of Simple Manager.

- **Overview**: the operating system and version, desktop and session, processor, storage, memory, battery charge and health, and uptime, read live from the system. Also the firewall (firewalld, UFW, nftables, Windows Defender Firewall, macOS application firewall), SELinux/AppArmor, Secure Boot, the package managers and developer tools found, and whether this copy may change system settings (installed packages only; AppImage and portable copies only view them).
- **All 17 sections** are in the sidebar. The ones not built yet say so and have no controls.
- **Command palette** (Ctrl+K / ⌘K) that understands plain phrases.
- **Simple and Advanced modes**: Advanced shows the raw detection data and tool paths.
- **Activity & History**: searchable, filterable, exportable as CSV (safe to open in a spreadsheet) or JSON. Secrets are removed before writing.
- **Settings**: theme, text size, high contrast, reduced motion, mode, automatic update checks and release channel.
- **Self-update** from GitHub Releases. The release information is signed with an offline Ed25519 key built into the app. An update is refused before download unless that signature is valid, it names the offered version and the version is newer than this one. The downloaded installer must then match the signed SHA-256 and size before it can be installed.
- **Releases** are built by CI for Linux x64/ARM64 (AppImage, deb, rpm), Windows x64/ARM64 (NSIS) and macOS (dmg, zip), with a CycloneDX SBOM and build-provenance attestations. They are signed offline after the provenance has been checked.
