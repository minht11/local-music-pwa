# Adi Music desktop

The web app remains a local music library. Online discovery is available only in the Tauri desktop app.

## Development

Install the repository dependencies and Rust toolchain, then run:

```sh
pnpm tauri:dev
```

Build a macOS or Windows installer with:

```sh
pnpm tauri:build
```

Desktop app icons are generated from the layered artwork in `ios icons/music.icon/Assets` during both local Tauri runs and CI builds. The generator produces macOS `.icns`, Windows `.ico`, and PNG variants, so the same visual identity is used across platforms.

The desktop app uses Tauri 2 and a native Rust InnerTube client. It reads the current YouTube Music web client configuration at runtime instead of relying on a hard-coded API key or client version.

## Discord Rich Presence

The desktop app can show Spotify-style listening activity in Discord, including the track title, artist, album, and playback progress. It updates while playing, shows a paused state when playback is paused, and clears when there is no active track. The web app never connects to Discord.

Discord requires an application Client ID. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications), copy its Application ID, then add it to the repository's GitHub Actions secrets as `DISCORD_CLIENT_ID`. Local builds can set the same environment variable before running `pnpm tauri:build`. The presence uses available HTTPS track artwork when possible and falls back to the app icon. If the Client ID is not configured, the desktop app builds normally but Rich Presence remains unavailable.

Users can disable Rich Presence in Adi Music Settings. Discord desktop must be running for activity to appear.

## Releases

The release version lives in the root `release-metadata.json` file. Increase its patch version by one for a normal release, for example `0.1.0` to `0.1.1`, and push that change to `main`.

GitHub Actions detects the version increase, builds the macOS and Windows installers, creates the matching `vX.Y.Z` GitHub Release, and attaches the installers. Changes to app code alone do not publish a release. Versions must use `MAJOR.MINOR.PATCH` and cannot move backwards.

## InnerTube support

- Search uses YouTube Music's `/youtubei/v1/search` endpoint and parses song result renderers.
- Track details and playback availability use `/player`.
- Browse, next, queue and synchronized transcript requests are exposed through native commands.
- Downloads use a native save dialog and only accept directly exposed audio URLs. Cipher-only and SABR streams are not bypassed. A track that cannot be downloaded directly will show an explanatory error.

InnerTube is an undocumented interface and can change without notice. Playback resolves audio with InnerTube's `/player` endpoint and feeds a directly accessible audio URL into Adi Music's existing audio engine. Cipher-only and SABR streams are reported as unsupported instead of being worked around. Availability depends on region, account, video restrictions and YouTube's current client requirements.

Only download content you have permission to save, and follow YouTube's terms and applicable copyright law.
