# User guide

## The window

The sidebar lists every area of Simple Manager. Areas that aren't built yet say **Not available yet** and have no buttons: nothing in Simple Manager pretends to work. Press **Ctrl+K** (⌘K on a Mac), or the search button in the title bar, and type what you want, like “free up storage”, “firewall” or “dark mode”.

## Overview

The first page shows what your computer is and how it is doing:

- **Storage, Memory, Processor, Battery**: live numbers, refreshed every few seconds while the page is open.
- **This computer**: the system, version, desktop and session, processor and uptime.
- **Protection**: your firewall, security framework (SELinux or AppArmor) and Secure Boot. Each line says how it was checked. If something couldn't be checked, it says **Unable to verify** rather than guessing.
  - With firewalld (Fedora and others), **Open to the network** lists the services and ports other computers on your network can reach, for each active zone.
  - On systems that use nftables directly, reading the rules needs administrator rights. In the installed rpm or deb, **Check with administrator rights** asks for your password once and reports whether incoming connections are dropped by default.
- **Where your software comes from**: the package managers and developer tools found. Tools you installed yourself are marked *yours*.
- **What Simple Manager can change**: whether this copy may change system settings. Only installed packages (rpm, deb) can. A downloaded AppImage or portable copy can look but not change them, so it can never be used to gain administrator rights. Removing apps works in every copy: it goes through your system's own package manager and its own password prompt.

**Check again** re-reads everything.

## Applications

Every app on this computer, whatever installed it: system packages (DNF/RPM, APT, pacman), Flatpaks, Snaps, AppImages, tools installed with cargo, pipx or npm, and on Windows and macOS the installed-apps list, Homebrew and app bundles. **Apps**, **Command-line tools** or **Everything**; search by name, package or publisher. Libraries and other packages that aren't apps are counted, not listed.

Choose an app to see where it came from: what installed it, the package name, version, size, publisher, its settings and data folders, and **How Simple Manager knows** (the evidence, such as “RPM package … owns shortcut …”). On GNOME, **Add to desktop** puts it on your desktop when it has a menu entry or is an AppImage (see **Desktop Icons**).

**Packages nothing needs** (Fedora and other dnf5 systems, Debian and Ubuntu) lists what the package manager's autoremove would take, read without a password, and the kernels installed with the one running now. Under **Show them**, untick any you want to keep, then **Review removing them…**: the review lists what goes and the space freed, and removes them together with one password. Only packages still on the list are removed, and nothing else: if removing them would take another package, it's refused. A package you use yourself can be among them if you never installed it by name; untick it, or run the command the card gives to keep it for good. On Fedora, dnf removes old kernels by itself.

**Remove…** changes nothing yet. It asks the package manager what removing the app would do and shows the whole plan.
First, **What this changes**, read from this computer:

- your apps that would be removed with it, its programs running now, and its services (on at startup, running now)
  that stop with it;
- what it starts when you log in, and about how much disk space it frees;
- what it uses that stays installed (other things need it, or you installed it), and what nothing needs afterwards
  (on Debian and Ubuntu that stays installed, and **Packages nothing needs** can remove it later; on Fedora dnf removes
  it with the app, under **Nothing else needs these any more**). For a Flatpak, the runtime it uses, and whether any
  other app does;
- your settings and data folders it leaves behind, with their size. They are kept.

Then the packages:

- **What you chose**;
- **These need it, so they are removed too**;
- **Nothing else needs these any more** (dependencies only this app used);
- **Also removed**: anything else the package manager would remove.

Removal is refused, with the reason, when the package manager won't do it (for example, other packages need it) or when anything in the plan is protected by the system, essential to it, or the kernel you are running. Then **Remove** runs it: system packages through PackageKit, which asks for your administrator password in your system's own window; Flatpaks, Snaps and tools through their own commands. If the plan changed since you reviewed it, nothing is removed and the new plan is shown. Afterwards Simple Manager scans again and only says **removed** if the app is really gone. Your settings and files in your home folder are kept.

**Sandbox permissions** (Flatpaks): what the app may reach outside its sandbox, in plain words (Advanced mode adds Flatpak's own names). **Take away** removes one, **Give back** returns one you took away, and **Undo all my changes** removes your overrides for that app. Changes are your own (`flatpak override --user`), affect only you, and apply the next time the app starts. Simple Manager never gives an app more than it came with.

**Open With → Simple Manager** (rpm and deb): right-click an .rpm, .deb or AppImage file in Files and choose Open With → Simple Manager. An .rpm or .deb that only installs or updates goes straight to your system's password prompt; closing the prompt installs nothing. One that would remove or downgrade packages stops at the review, with the reason. An AppImage opens in the review, and nothing happens until you choose **Install**. To make Simple Manager the default for a file type, tick **Always use for this file type** in that dialog.

Apps installed by hand (a program in a folder, a source checkout) can't be removed from here: there is no package manager to ask what they own. Simple Manager says so instead of guessing.

## Firewall

With firewalld (Fedora and others) and an installed package (rpm, deb), a zone is a firewall profile: what other computers may connect to on the networks in it.

- **Firewall profile (zone)**: pick one. Each service says what it is, how risky it is, and whether a program on this computer is using it; **Should I turn this on?** gives advice. The switch turns it on or off.
  - **On** shows what's on, **Common** adds the usual ones, **All** shows every service firewalld knows. **Search** finds one by name or purpose.
  - **Ports opened by number** lists the rest, with their usual names. **Open a port…** adds one.
- **Networks**: every saved network with its zone; **Change zone…** moves one, connected or not.
- **Default zone**: for networks without a zone of their own. **Change…** to pick another.

Each change is reviewed first. One that could cut a connection you're using goes back after 60 seconds unless you keep it, and **Changes made here** restores it later. Creating zones and editing rich rules isn't here yet.

## SSH server

**Security Center → SSH server** (rpm, deb) is the switch for other computers signing in to this one. Off stops the server and keeps it from starting with the computer; sessions already signed in stay. It asks for your administrator password, and can't be used from a remote session.

## VPN

**Security Center → VPN** shows Proton VPN (its state, whether a sign-in is stored, and the last problem in its log) and any other VPN set up in your system's network settings. Connecting, disconnecting and signing out of Proton VPN close its app and open it again, because its app and command line can't run together.

No internet after a VPN? If Proton VPN left its blocking connections behind, the page says so and offers **Restore internet…**: it lists them, removes them, and tests name lookups. Traffic then goes out without the VPN. With Proton's *permanent* kill switch on, blocking is what you asked for, so nothing is removed: connect Proton VPN or turn that setting off in its app.

The page also warns when lookups can go around the tunnel, and when encrypted DNS is required while a VPN is up (the Strict level), which many VPN DNS servers don't offer. **Test name lookups** asks for `fedoraproject.org` past the cache and says which interface answered.

## DNS

**Network & Internet → Choose DNS for all networks…** picks who answers your lookups (Quad9, Cloudflare and the others, or each network's own) and saves it with every Wi-Fi and wired network you've saved, so it stays when you move between them. It applies at once to the networks you're connected to, and goes back by itself after 60 seconds unless you press **Keep**, in case lookups stop working. Networks you join later use their own servers until you choose again.

A VPN is never changed: not its connection, and not the extra connections VPN apps make for their kill switch and leak protection. While a VPN is connected it answers lookups itself, which keeps them inside the tunnel; the page says so, and your choice is used again when the VPN disconnects. To use another DNS while connected, set it in the VPN app (Proton VPN: Settings → Custom DNS).

## Desktop & Customization

GNOME only. **Presets and your profiles** are whole looks: **Try** one and it is applied at once and goes back after 20 seconds unless you press **Keep it** (it also goes back if you quit). Each profile's button says how many settings it would change (**Try (14 changes)**); the one your desktop already looks like says **Matches your desktop now**, and **In use** is that one. While you try one, a bar pinned to the top of the page names what changed and has **Keep it**. **Save how it is now** keeps your own. The other pages are the settings, in groups with a short explanation; they change as you set them, and **Reset … to defaults** puts a whole page back. Your settings live where Desktop Studio keeps them, so the two apps agree, until you remove Desktop Studio (below): then they move to Simple Manager's own folders. A profile can be copied, renamed, exported to a file, imported from one (only known settings, each checked; nothing changes until you try or apply it) and compared with your desktop now. **Schedule…** switches to a profile every day at a time you choose (say Work at 09:00 and Evening at 19:00), as Try and then Keep would; if the computer is off or you're logged out at that time, that day's switch is skipped. This needs the installed rpm or deb, or the AppImage.

**Modern look**, the card at the top, changes the whole desktop with one button. Pick a set (**Dusk**, **Ocean**, **Forest**, **Rose**, **Graphite**), your own **Glass color** and **Highlight color**, or **Take colors from my wallpaper**, and press **Use this look**. Very bright glass colors are darkened so that the text on them stays readable. **Use the hills wallpaper** puts Simple Manager's picture on in the same colors; off keeps yours. **Color app windows too** colors Files, Settings and other GNOME apps after you reopen them; apps with their own design, such as browsers, and most Flatpak apps keep theirs. Your desktop is saved first as the profile **My desktop before**, and **Put my old desktop back** returns it, wallpaper included.

With it, **the dock holds everything**: search, your apps, the tray icons of running apps side by side, Wi-Fi, sound and battery, and the clock. The top bar is gone and windows get its space; so are the Applications and Places menus, which live in it. **Super+S** opens the quick settings and **Super+V** the calendar, above the dock. The dock steps aside for a maximized or full-screen window: push the pointer lightly against the bottom edge, or press Super. It stays while the pointer is on it, in one of its menus or along the bottom of the screen. Under **Dock**, **Push needed to bring it up** sets how light, and **Show over full-screen apps** keeps it away from videos and games when off. This needs the Dash to Dock extension with the dock at the bottom, not stretched; otherwise, and on the lock screen, GNOME's normal bar is there with all its buttons.

**Log out to finish the update** appears here and on Overview while GNOME still runs the extension from before an update: GNOME loads extensions only at login. **Log out…** opens GNOME's own question first. Looks you choose before that are kept and show after you log in again.

**Island** is the same look as a preset, without wallpaper and app windows. Each part is its own switch: **Dynamic island** and **Show what is playing** under Top Bar; the colors and the glass of menus, widgets, overview and app windows under **Colors & Glass**; **Glass dock**, the status buttons and clock in the dock, and the matching icon tiles under Dock. GNOME's high contrast turns the glass off. A preset never changes your wallpaper; **Island hills** in the studio's Wallpaper section, and the island's own Wallpapers tab, put Simple Manager's own picture on, light and dark.

**The dynamic island** takes the clock's place. Closed, it shows the time, the song that is playing, a running timer, and how many notifications are new. Point at it and it opens; move away and it closes, but not while you type in it. **Super+I** opens it on the search (change the keys under Shortcuts), Escape closes it, and Tab and the arrow keys move through it. Over a maximized window it is a thin line; over a full-screen app nothing shows. Push the pointer against the middle of the top edge and it opens over both; **Open it over full-screen apps** under Top Bar keeps it away from videos and games when off. New notifications, volume and brightness show in it for a moment. Under **Top Bar → Dynamic island** choose whether it opens by pointing or clicking and what it shows when nothing is playing, and switch off tabs you don't want:

| Tab | What it does |
| --- | --- |
| Music | Any app that plays: cover, previous, pause, next, the app's own volume, and a wave you can click to jump in the song. Dots switch between players |
| Search | Apps, files, settings and sums, from the same places as GNOME's own search; recently opened files before you type; the web last |
| AI assistants | ChatGPT, Claude, Gemini and others, opened in your browser |
| Calendar and reminders | The month, events from your calendars, and reminders in your own words: `call mum 6pm`, `rent 1 jan`, `water plants every day 7pm`. The line above the box says how it was understood |
| Notes, To-do | Notes save themselves, and a deleted one can be taken back. To-do is the to-do widget's list |
| Weather, drives and timer | The weather needs the Weather widget; add that one first |
| Wallpapers | Pictures on this computer (Island hills, `~/Pictures/Wallpapers`, `~/.local/share/backgrounds`, GNOME's). **New every day** goes to the next one each day |
| Screenshots and converting | Pictures (ImageMagick), sound and video (FFmpeg), PDF (Poppler) and office files (LibreOffice Writer, Calc, Impress) into other formats. Only what the installed programs can do is offered. The new file goes next to the original; nothing is ever replaced |
| File shelf | Drag files onto the island and drop them. They stay where they are. **Copy all** or **Move all**, then paste in a folder or an app: GNOME doesn't let the island start a drag of its own |
| Task manager | Processor, memory, disk and network, and what each app uses. ✕ asks an app to close; if it doesn't within a few seconds, **Force quit** appears |
| Screen time | How long each app was in front, for two weeks. Two minutes without a key or the mouse don't count |
| Clipboard | Your last 40 copies. Click one to copy it again, or pin a text to keep it |
| Notifications | GNOME's own list, with its buttons |
| Cast | Your screen on a TV or projector: see **Casting** below |
| Quick controls | GNOME's quick settings: every slider, and every switch as a low row with its name, other extensions' too. › opens GNOME's page |

What the island keeps is in `~/.local/share/simple-manager-desktop/island`, which only you can read: notes, the shelf's list, pinned copies, and minutes per app. Copies you didn't pin are only in memory, copies that a password manager marks as secret are never taken, and nothing is sent anywhere. Switch off the Clipboard or Screen time tab and it stops listening; delete that folder to forget everything.

**Casting** shows your screen on a TV or projector without a cable, and plays your sound there. Under **Cast to a TV or projector**, **Set up casting…** shows what it installs (GNOME Network Displays, from your system's repositories) and installs it. Then:

1. On the TV, open Screen Mirroring, Smart View or Wireless Display. A Chromecast only has to be on.
2. Open the island's **Cast** tab, or **Cast** in quick settings, and click the TV.
3. GNOME asks what to show: a whole screen, one app's window, or a virtual monitor, which makes the TV an extra screen.

**Stop casting** is in both places, and so is GNOME's own orange sign in the bar or dock. A cast goes on while your screen is locked. To hear the sound on this computer, pick another output in the volume menu. The search for screens runs only while a list is open, because it slows the Wi-Fi down. While the TV hasn't answered, the page says **Connecting**: look at the TV, it may ask whether to allow this computer. A strict firewall hides Chromecasts; the list then says so, and **Find them too** lets them be found for five minutes. With Chromecast and Google TV the picture is about half a second behind. A TV that takes Miracast over your home network connects to your computer: if your firewall would refuse it, you are asked for your password, and that one TV may connect for five minutes. Miracast screens and Chromecast work; Apple TV and other AirPlay-only screens don't, because no program on Linux can send to them.

Widgets, tiling and effects are drawn by a GNOME extension. If you use Desktop Studio, **Use Simple Manager instead…** runs them from Simple Manager's own extension, with Desktop Studio's extension turned off; nothing is moved or lost, and **Give back** undoes it (do that before uninstalling Simple Manager, or the widgets stop until Desktop Studio's extension is on again). After installing a new version, log out and back in first: GNOME only loads an extension at login, and the page says when it is ready. Under **Widgets → Background services**, RPM and DEB users can [switch to Simple Manager’s widget data service](MIGRATION.md). For a slideshow, select **Wallpaper**, turn on automatic changes, choose a picture folder and set the interval and order. The service updates both light and dark backgrounds. Only images directly inside the folder participate.

CLIVE, Desktop Studio's assistant, isn't part of Simple Manager: use it in Desktop Studio. Simple Manager's extension doesn't draw its card.

**Snapping**: drag a window by its title bar to the left or right edge of the screen for half of it, to a corner for a quarter, to the top to fill it; a shadow shows where it will go first. **Super + Left** and **Super + Right** snap the window you're in to that half; press it again, or **Super + Down**, to give it back its size. With **Tile windows automatically** on (the Productivity preset), the window you snap leaves the tiles and the others close up; drag it off the edge, or press the key again, and it rejoins them. Dropping a tiled window on another, away from the edges, swaps the two. With snapping and tiling both off, GNOME's own edge snapping is back.

**Window rules** (in the same list) change how a window opens: pick the app, a window class or a word in the title, then what to do (float or tile it, a workspace, a display, a size, always on top, see-through, no effects). The rule higher in the list wins; each can be switched off. **Widgets** adds, hides and removes widgets, sets each in plain words, sets how they all look, and saves arrangements; **Move them on the desktop** lets you drag them into place. Each widget can be copied, locked in place (it stays put when you move the others), brought to the front or sent to the back. **Export…** saves your widgets to a file to use on another computer (your weather place stays out); **Import…** adds them, leaving out anything that isn't a widget offered here. In a window rule, drag the corner of the window on the picture of your screen to give it a size; a rule that can never apply, because one above it already catches the same windows, says so.

**Desktop Icons** has its own place in the sidebar (Desktop & Customization's page list leads there too). It opens on your apps, each a tile: click one to put it on your desktop. **Add your own…** is for a program, script or AppImage (choose the file, give it a name and, if you like, a picture; turn on **Opens in a terminal** for a script that prints something). Nothing is run when you add it, and the file must already be allowed to run (Properties → Executable as Program in Files). **Remove** moves an icon to the Trash. Icons need GNOME's Desktop Icons NG extension; if it's off, the page offers to turn it on.

**How icons look** sets their **Size**, the **Space between them** (Normal, Closer or Much closer; every icon keeps its row and column), what is drawn **Behind each icon** (nothing, a solid tile, frosted or liquid glass, in a **Tint** colour and **Strength** you choose), whether the pictures are **In colour** or **Black and white**, the colour of the **Names under the icons**, and the **Icon theme** (which changes the icons in every app). Changes apply a moment after you stop; Desktop Icons NG restarts briefly to show a new style (your icons stay where they are). The style is a few lines in `~/.config/gtk-4.0/gtk.css`, between two marked comments, and only Desktop Icons NG's window uses it; **Nothing** with **In colour** takes those lines out again. The style you made in Desktop Studio shows here and can be changed.

**Folder colours** gives a folder a colour, as Desktop Studio did: **Add a folder…**, pick one of nine colours or your own, and **Use this colour**. The colour is the folder's icon in Files and on the desktop. **Put on the desktop** adds a shortcut to the folder (a link, in the folder's colour); **Take off the desktop** removes only that link. **Reset** puts back the icon the folder had before. A folder that was moved or renamed shows **Locate…** (choose where it is now) and **Forget**. Colours you gave folders in Desktop Studio are listed here too, and stay when Desktop Studio is removed.

**Keyboard shortcuts** (the last choice in the page list) changes the shortcuts for tiling and snapping (when Simple Manager's or Desktop Studio's extension is installed), windows, workspaces and displays, and GNOME. **Change** opens a box: click in it and press the keys, or turn on Super, Ctrl, Alt and Shift and pick the key. Use the switches for combinations GNOME acts on first, such as Super + Left. If something else already uses the combination you are told what, and it only moves to the new shortcut if you say so. **Reset** puts one back. **Your own shortcuts** run a command as you when the keys are pressed: add only commands you trust. The **Keyboard map** at the top draws a keyboard: choose which keys are held down (Super, Super + Shift, Ctrl + Alt…) to see which keys already do something, in colour by whose shortcut it is; dashed keys are kept by GNOME or apps, and a red ring means two shortcuts share it. Click a key in use to change it.

## Updates

Every update available for this computer, from the package manager or store that installed each app: system packages (through PackageKit on Linux), Flatpak apps and runtimes, and Homebrew on macOS. Each shows the installed and new version, where it comes from, the release notes and advisory links, whether it fixes a security problem (or that the package manager doesn't say), and whether anything must restart.

Choose updates and **Review…**: Simple Manager asks each package manager what the update would do, including other packages it would install or remove, and shows it before anything changes. Updates are refused, with the reason, if they would remove a protected or essential package, downgrade anything, or come from a repository or Flatpak remote with signature checking turned off (or one whose settings Simple Manager can't read). If a Flatpak update asks for more access than the installed version has, for example the internet or your files, the review lists it under **New access**: updating approves it. Flatpak installs exactly the version you reviewed. For Flatpaks installed for everyone (Flatpak lets only root ask for one exact version) and those from Fedora's own registry, such as Thunderbird, Simple Manager asks the remote again just before updating, stops if a newer build came out since you reviewed it, and checks afterwards that the installed build is the one it showed you. If another program is installing updates (dnf-automatic, GNOME Software), Simple Manager waits up to ten minutes for it before giving up without changing anything. **Update** runs one source at a time; if one fails, the others still run. Your system may ask for your administrator password. You can close the review and use other pages while it runs: a spinner beside Updates in the sidebar shows it's still going, and Updates shows how each source went when you come back (**Done** clears it). Each source is checked as soon as it finishes, and only reported as installed if it is; the full list is then checked again in the background.

**Skip this version** hides an update until a newer version appears. **Check again** downloads fresh package lists.

**GitHub apps…** adds an app whose updates come from a GitHub project's releases: paste the project's address, choose the installed app it updates, and choose stable releases or beta releases too. Simple Manager shows the release, the file it would use and why, and what it checks the download against. For projects with unusual file names, give a pattern such as `*-linux-x86_64.AppImage`. RPMs installed from a downloaded file, deb packages and AppImages can be updated this way; apps from a repository, Flatpak, Snap or Homebrew keep their own updates. Simple Suite apps are checked without adding them, whether installed from their rpm, deb or AppImage: each file is used only if it is signed with the key its project's own updater trusts (a signed checksum list, or for Simple Connect and Simple Share their Tauri update signature). Other apps you installed from a GitHub release file are checked without adding them too, when the package names its GitHub project (an rpm installed from a file, or an AppImage; Etcher, for example): the file is checked against GitHub's checksum or the release's checksum list, it must have the same package name as the installed app, and the review says the project was found from the package's own details. On Windows and macOS, GitHub apps are listed but not installed yet.

The page says which sources it checked ("No updates from system packages and Flatpak") and which it doesn't check yet, such as Snaps. Under it, the line **N GitHub apps** opens to every app looked at on GitHub: its version, the newest release, and whether it is up to date, has an update, couldn't be checked (and why) or is updated another way. The list you see first is the last one; when it is over ten minutes old a new check runs behind it. While Simple Manager is open it also looks at the GitHub apps every hour and tells you about a new release (not when automatic updates are off). A system update that is another program with the same name as an app you installed yourself (Fedora has a library called simple-mail, for example) is marked and can't be installed from here: it would replace your app. On Windows it checks nothing yet and says so.

## Malware Scanner

Scans run with ClamAV, only when you ask (or on the schedule you set under Automation). **Quick scan** covers Downloads, your autostart entries and your own app launchers; you can also choose files, a folder or a drive. ClamAV reports; it changes nothing. This is not real-time protection.

A flagged file can be moved to **quarantine**: ClamAV checks that one file again first, and only if it still reports it is the file moved into `~/.local/share/simple-manager/quarantine`, where only you can read it and nothing can run it. **Restore…** puts it back exactly as it was, after a warning, and only if nothing else has taken its place; **Delete for good…** removes it. Update the definitions and scan again before deciding something is a false alarm. The engine card says how old the definitions are and whether FreshClam keeps them current by itself, and which ClamAV runs: Fedora's 1.4 is ClamAV's long-term release (fixes until August 2027), updated with your system. If you install ClamAV's own build from clamav.net, which goes into `/usr/local`, Simple Manager uses that one and says so ([TROUBLESHOOTING.md](TROUBLESHOOTING.md#clamavs-version)).

## Storage & Cleanup

**Scan** reads your home folder and shows what uses the space. **Cleanup** suggests only what is safe to remove, in groups: Simple Manager's own leftovers, caches their programs rebuild, what development tools left behind (Rust toolchains, stopped containers and unused images, `node_modules`, build folders, downloaded tools, what Podman leaves behind, old versions of Claude Code and Codex), and things only you can judge (installers in Downloads, or a large folder your project's git ignores). Each tool leftover says when it was last used and what you lose. **Select recommended** ticks the first two groups and the tool leftovers nothing has used for 30 days or nothing can use any more (never containers, images you built, volumes or build folders), **Select all** ticks everything that isn't blocked, and each group has its own checkbox. Your own files go to the Trash, so you can restore them until the Trash is emptied. Caches and build folders are deleted instead (their programs make them again, and they would only fill the Trash): the review says which is which, and its button says **Clean up** when anything is deleted. It also says which of the chosen things you used in the last week: those would soon be downloaded or built again, and **Leave them out** takes them off the list. **Stop** stops before the next item. **Empty the Trash…** first checks everything in the Trash (this can take a while for a large one; you can leave the page), then asks; anything that changed since the check, or that can't be checked safely, stays in the Trash and is named. **Largest files** lists the 200 biggest: **Open**, **Show in folder** or **Trash…** each one (a program isn't opened from here, and a file that changed since the scan isn't moved). **Worth knowing** shows what else is large; **Choose what to remove…** there jumps to what can go. With the installed rpm or deb, **System leftovers** cleans old system logs, old crash dumps, downloaded packages and earlier versions of snaps after your administrator password. See [cleanup safeguards](CLEANUP_SAFETY.md).

## System Checkup

**Scan My System** checks security, cached update information, disk capacity, hardware, services, performance and backup status. It shows counts by severity, elapsed time and reported gaps in coverage. A checkup does not scan files for malware itself; it includes the last Malware Scanner result from this session. Open **Evidence and impact** on a security recommendation to see the source, reason, benefit and possible consequences.

Under **Fix recommended**, review the individual changes. Administrator actions start unchecked and require operating system authorization. Fixes that need a timed confirmation stay in Security Center. The app checks supported active settings again after each change. If verification fails, inspect the current setting and the history in Backup & Recovery before retrying. A live setting check cannot establish persistence across reboots.

## Troubleshooting

Pick what is wrong: *No internet*, *Wi-Fi problems*, *No sound*, *Slow computer*, *Overheating*, *Websites won't load by name*, *Running out of space*, *Something failed to start* or *An app keeps crashing*. Each check only looks, shows what it found at each step and ends with what that most likely means. *No internet* and the DNS check each look up one name (and *No internet* opens one connection to 1.1.1.1), which they say before you start. When the fix is one safe step, it's offered right there and the check runs again: **Unmute**, **Set the volume to 50%**, **Restart the sound system**, **Turn Wi-Fi on**. Other fixes open the page that makes them, with its own review.

## Backup & Recovery

Shows whether a snapshot or backup tool (snapper, Timeshift, Déjà Dup; Time Machine on macOS, System Restore on Windows) is set up and how old the last snapshot is, and lists every change you made from Simple Manager that can be undone, with a Restore button. Simple Manager doesn't restore snapshots, and it can't tell you that a backup can be restored: only trying one does.

**Restore points** (Linux with snapper set up for the system, or Timeshift with a backup device chosen; from the rpm or deb): **Show them…** lists the snapshots of the system, and **Make one now…** adds one, marked as Simple Manager's; each asks for your password. snapper is used when it has a configuration for the system, otherwise Timeshift. snapper removes old ones by itself; with Timeshift, remove old ones in Timeshift, and expect the first one to take a while (rsync mode copies the system). To go back to one, choose it in the boot menu or use snapper or Timeshift; Simple Manager doesn't. **System Checkup → Fix recommended** offers to make one first when a fix changes the system, and changes nothing if it can't.

## Automation

Five checks can run by themselves: the System Checkup, a look for updates, a quick malware scan, the security audit, and a look for unneeded files. They are off until you turn one on. **Run by itself** turns one on: choose the days (every day to begin with) and the time, then **Save schedule**. If the computer is off at that time, the check runs when it next starts. Turning the switch off removes the schedule. **Run now** tries one straight away. On Linux they are systemd user timers; they need the installed rpm or deb, or the AppImage.

A check only looks and tells you: a notification when it finds something new (click it to open Automation). Under each check, **Last run** lists what it found, each with what to do: **Fix…** where the System Checkup has a fix for it (it shows what the fix does and whether it asks for your password, and runs only when you press **Make this change**), and a button to the page that deals with it. Fixes that undo themselves unless you keep them stay in the Security Center. The only change a check makes by itself is **Safe maintenance**, if you turn it on: the look for unneeded files then deletes caches and build folders their programs make again, and moves Simple Manager's own leftovers to the Trash.

Crashes of programs that run from inside your home folder, such as ones you build yourself, are listed as information rather than something needing attention.

## Simple and Advanced

**Settings → Interface mode**. Simple mode explains things in plain words. Advanced mode adds the raw evidence behind every result, such as the detected data, tool paths and versions. Both modes follow the same safety rules.

## Activity & History

Everything Simple Manager does is listed here, newest first: settings changes, update checks, refused or verified updates. Search it, filter it, and export it as CSV or JSON. Passwords, keys and tokens are removed before anything is saved.

## Settings

- **Appearance**: light, dark or system theme; text size; high contrast; reduced motion.
- **Interface**: Simple or Advanced mode; temperatures in Celsius or Fahrenheit.
- **Simple Manager updates**: check automatically (at most once a day); release channel; check now.
- **Apps Simple Manager replaced**: Fedora Firewall GUI and Desktop Studio (with CLIVE) are no longer needed. **Take over its settings…** moves Firewall GUI's hardening under Simple Manager's care and its settings file to the Trash. **Remove Desktop Studio’s files…** first moves your widgets, reminders, to-dos, desktop settings, profiles, icon style and folder colours to Simple Manager's own folders, then stops and switches off Desktop Studio's services, turns its extension off and moves its files to the Trash (2 GB or more with CLIVE's models: empty the Trash to get the space back). **Remove the app…** removes either package after the usual review, with one password. Log out and back in after installing 0.9.0 before removing Desktop Studio; the card says when that is needed.

## Updates

When a new version is published, Simple Manager asks before downloading. Before downloading, it checks that the release was signed with the Simple Manager release key, and that the version is newer than yours. After downloading, it checks that the file matches the signed release exactly. Only then does it offer **Restart now**, or install the next time you quit. If any check fails, nothing is installed and the reason is recorded in Activity & History.

On a Mac the update opens the download page instead, because macOS only lets apps signed by an Apple-registered developer update themselves.

## Your data

Settings and history stay in your user folder. Keep that folder private. Update checks contact GitHub and configured package sources. Network diagnostics, security catalog refreshes, weather lookups and configured widget feeds can make external requests. The widget data service can continue polling after you close the window. The local CLIVE reports do not contact a model. Desktop Studio chat uses the model and permissions configured in Desktop Studio.

## Desktop studio on GNOME

![Simple Manager with a window corner change waiting for review](screenshots/desktop-studio.png)

Select a sample window, the background, the top bar or the dock. Change settings in the properties panel, or expand **Preview a layout** to load a preset into your draft. **Choose pictures** previews up to 24 local pictures per selection. Select Light or Dark before choosing a picture. The scene illustrates supported appearance options. It uses sample artwork until you choose a picture and cannot reproduce every shell effect.

Use **Review changes** before applying. The studio rereads edited values and refuses a stale draft. **Try for 20s** applies the changes temporarily. Keep them or let the timer restore the previous values. A forced termination of the background helper can interrupt restoration. Save a profile before disruptive edits. Drafts are local to this page and disappear on navigation. The individual editors below the studio apply directly.

### Arrange widgets

Open **Widgets**. Drag a card or its lower-right handle, or use arrow keys to move and Shift with arrow keys to resize. The preview uses the current screen dimensions. Select a widget and a connected display to move it. **Apply layout** saves the changes together. The shell may constrain positions to its available work area. Apply before editing other widget settings or leaving this page.

![Widget layout preview with a resized clock awaiting approval](screenshots/widget-layout.png)
