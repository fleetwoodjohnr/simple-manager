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
- **What Simple Manager can change**: whether this copy may change system settings. Only installed packages (rpm, deb) can. A downloaded AppImage or portable copy can look but not change, so it can never be used to gain administrator rights.

**Check again** re-reads everything.

## Simple and Advanced

**Settings → Interface mode**. Simple mode explains things in plain words. Advanced mode adds the raw evidence behind every result, such as the detected data, tool paths and versions. Both modes follow the same safety rules.

## Activity & History

Everything Simple Manager does is listed here, newest first: settings changes, update checks, refused or verified updates. Search it, filter it, and export it as CSV or JSON. Passwords, keys and tokens are removed before anything is saved.

## Settings

- **Appearance**: light, dark or system theme; text size; high contrast; reduced motion.
- **Simple Manager updates**: check automatically (at most once a day); release channel; check now.

## Updates

When a new version is published, Simple Manager asks before downloading. Before downloading, it checks that the release was signed with the Simple Manager release key, and that the version is newer than yours. After downloading, it checks that the file matches the signed release exactly. Only then does it offer **Restart now**, or install the next time you quit. If any check fails, nothing is installed and the reason is recorded in Activity & History.

On a Mac the update opens the download page instead, because macOS only lets apps signed by an Apple-registered developer update themselves.

## Your data

Settings and history stay in your user folder. There is no account and no telemetry, and Simple Manager doesn't connect to anything except GitHub when checking for its own updates.
