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

Choose an app to see where it came from: what installed it, the package name, version, size, publisher, its settings and data folders, and **How Simple Manager knows** (the evidence, such as “RPM package … owns shortcut …”).

**Remove…** changes nothing yet. It asks the package manager what removing the app would do and shows the whole plan:

- **What you chose**;
- **These need it, so they are removed too**;
- **Nothing else needs these any more** (dependencies only this app used);
- **Also removed**: anything else the package manager would remove.

Removal is refused, with the reason, when the package manager won't do it (for example, other packages need it) or when anything in the plan is protected by the system, essential to it, or the kernel you are running. Then **Remove** runs it: system packages through PackageKit, which asks for your administrator password in your system's own window; Flatpaks, Snaps and tools through their own commands. If the plan changed since you reviewed it, nothing is removed and the new plan is shown. Afterwards Simple Manager scans again and only says **removed** if the app is really gone. Your settings and files in your home folder are kept.

**Sandbox permissions** (Flatpaks): what the app may reach outside its sandbox, in plain words (Advanced mode adds Flatpak's own names). **Take away** removes one, **Give back** returns one you took away, and **Undo all my changes** removes your overrides for that app. Changes are your own (`flatpak override --user`), affect only you, and apply the next time the app starts. Simple Manager never gives an app more than it came with.

**Open With → Simple Manager** (rpm and deb): right-click an .rpm, .deb or AppImage file in Files and choose Open With → Simple Manager. The file opens in the install review with its checks; nothing is installed until you choose **Install**, and package files ask for your administrator password.

Apps installed by hand (a program in a folder, a source checkout) can't be removed from here: there is no package manager to ask what they own. Simple Manager says so instead of guessing.

## VPN

**Security Center → VPN** shows Proton VPN (its state, whether a sign-in is stored, and the last problem in its log) and any other VPN set up in your system's network settings. Connecting, disconnecting and signing out of Proton VPN close its app and open it again, because its app and command line can't run together.

No internet after a VPN? If Proton VPN left its blocking connections behind, the page says so and offers **Restore internet…**: it lists them, removes them, and tests name lookups. Traffic then goes out without the VPN. With Proton's *permanent* kill switch on, blocking is what you asked for, so nothing is removed: connect Proton VPN or turn that setting off in its app.

The page also warns when lookups can go around the tunnel, and when encrypted DNS is required while a VPN is up (the Strict level), which many VPN DNS servers don't offer. **Test name lookups** asks for `fedoraproject.org` past the cache and says which interface answered.

## Updates

Every update available for this computer, from the package manager or store that installed each app: system packages (through PackageKit on Linux), Flatpak apps and runtimes, and Homebrew on macOS. Each shows the installed and new version, where it comes from, the release notes and advisory links, whether it fixes a security problem (or that the package manager doesn't say), and whether anything must restart.

Choose updates and **Review…**: Simple Manager asks each package manager what the update would do, including other packages it would install or remove, and shows it before anything changes. Updates are refused, with the reason, if they would remove a protected or essential package, downgrade anything, or come from a repository or Flatpak remote with signature checking turned off (or one whose settings Simple Manager can't read). If a Flatpak update asks for more access than the installed version has, for example the internet or your files, the review lists it under **New access**: updating approves it. Flatpak installs exactly the version you reviewed. **Update** runs one source at a time; if one fails, the others still run. Your system may ask for your administrator password. Afterwards Simple Manager checks again and only reports an update as installed if it is.

**Skip this version** hides an update until a newer version appears. **Check again** downloads fresh package lists.

**GitHub apps…** adds an app whose updates come from a GitHub project's releases: paste the project's address, choose the installed app it updates, and choose stable releases or beta releases too. Simple Manager shows the release, the file it would use and why, and what it checks the download against. For projects with unusual file names, give a pattern such as `*-linux-x86_64.AppImage`. RPMs installed from a downloaded file, deb packages and AppImages can be updated this way; apps from a repository, Flatpak, Snap or Homebrew keep their own updates. Simple Suite apps are checked without adding them. On Windows and macOS, GitHub apps are listed but not installed yet.

The page says which sources it checked ("No updates from system packages and Flatpak") and which it doesn't check yet, such as Snaps, AppImages and GitHub apps. On Windows it checks nothing yet and says so.

## Simple and Advanced

**Settings → Interface mode**. Simple mode explains things in plain words. Advanced mode adds the raw evidence behind every result, such as the detected data, tool paths and versions. Both modes follow the same safety rules.

## Activity & History

Everything Simple Manager does is listed here, newest first: settings changes, update checks, refused or verified updates. Search it, filter it, and export it as CSV or JSON. Passwords, keys and tokens are removed before anything is saved.

## Settings

- **Appearance**: light, dark or system theme; text size; high contrast; reduced motion.
- **Interface**: Simple or Advanced mode; temperatures in Celsius or Fahrenheit.
- **Simple Manager updates**: check automatically (at most once a day); release channel; check now.

## Updates

When a new version is published, Simple Manager asks before downloading. Before downloading, it checks that the release was signed with the Simple Manager release key, and that the version is newer than yours. After downloading, it checks that the file matches the signed release exactly. Only then does it offer **Restart now**, or install the next time you quit. If any check fails, nothing is installed and the reason is recorded in Activity & History.

On a Mac the update opens the download page instead, because macOS only lets apps signed by an Apple-registered developer update themselves.

## Your data

Settings and history stay in your user folder. There is no account and no telemetry, and Simple Manager doesn't connect to anything except GitHub when checking for its own updates.
