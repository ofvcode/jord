# Shipping Jord

Use this checkout as the source for shared code. Keep deployment profiles outside it. Never add a private checkout as an upstream, import its Git history, or copy a working directory into this tree.

## Extensions

The public [profile](../web/src/profile.ts) has no panels or badges. A separate local build can supply its own module implementing [Extensions](../web/src/extensions.ts). Panels appear in the sidebar and command palette. Optional components can add a composer badge or mobile telemetry. Treat extension code as trusted code with the same privileges as the app. Keep credentials and service integrations on the bridge.

The desktop package contains only the setup page. Each bridge serves its own web assets. Remote pages receive no Tauri permissions. An administrator may supply a single HTTPS origin in `bridge-origin.txt` in the app configuration directory. Remove that file to restore the saved bridge choice at startup.

## Publication

Review the public diff, run `python3 tools/check_public.py HEAD` and scan for secrets **before** pushing. CI runs after publication. A scan cannot determine whether arbitrary content is appropriate to share.

For a Windows release, increment both desktop versions in the Tauri configuration and Cargo manifest, then refresh the lock file. Push the reviewed revision to main. The workflow tests the bridge and web client, builds iOS, tests Windows, and packages the Windows installer. A release is published only when those jobs pass and the commit is still current. Existing releases are left alone.

The signing job uses the repository secret `JORD_UPDATER_KEY`. Keep an offline backup. Only the public verification key belongs in source. Without the secret the workflow leaves a build artifact for the maintainer. Forks must use their own feed, key and release conditions.

Jord checks for a signed Windows update at startup. Use the tray menu to install and restart when ready. The signature covers the version as well as the installer. It is separate from Windows code signing. To roll back a bad release, revert the change and publish a higher version. Clients can also reinstall a known good backup manually.

Bridge operators retain control of their service and data. Follow [the upgrade instructions](../INSTALL.md#updates-and-recovery) to update the bridge and its web client. Reloading the Windows app then picks up those changes. Native iOS distribution still needs a signing team.
