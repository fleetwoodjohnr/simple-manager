# Moving widget updates to Simple Manager

GNOME users with systemd can use the RPM or DEB service. The AppImage does not install it. This feature is experimental. Test a switch in a disposable account before relying on it. The desktop extension draws widgets. A separate service refreshes them and rotates wallpapers after the manager window closes.

1. Keep Desktop Studio installed. After installing Simple Manager, log out and back in. Under Desktop & Customization, choose which extension draws the desktop.
2. Open Widgets → Background services. Check the current service and select **Use Simple Manager…**. Review the confirmation. Configured weather, news and stock providers can contact external sites. Calendar integration depends on Evolution Data Server libraries.
3. **Back up and switch** checks widget configuration versions 1–5 and desktop version 1, saves existing files inside a private `widget-backup-*` folder under Simple Manager’s user data, records prior service state, stops and disables the old user service as needed, then enables and starts the new one. The installed service requires Python 3 with PyGObject and standard user configuration and data directories.
4. Check that the new service is running and the previous one is stopped. Close the app and verify updates. Check service logs using `journalctl --user -u simple-manager-widgets.service`. Keep logs private.

Both providers use the original settings under `~/.config/desktop-studio` and data under `~/.local/share/desktop-studio`. The switch retains reminders, to-dos and live settings in place. The backup covers config.json and desktop.json only. It is not a full backup.

## Recovery

Select **Restore previous service…** before removing the package. This restores the former startup and running state and retains subsequent edits. A failed switch attempts recovery automatically. After interruption, reopen Widgets and choose **Resume recovery…**. If the recovery record is damaged, inspect both user services and the backup before making manual changes. Avoid manually starting either provider during recovery. Extension ownership is reversed separately with **Give back**. CLIVE is not part of Simple Manager: use it in Desktop Studio.
