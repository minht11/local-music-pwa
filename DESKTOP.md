# Adi Music desktop

The web app remains a local music library. Online discovery is available only in the Tauri desktop app.
Discover searches songs, artists, albums, and YouTube Music playlists. Artist and album results can start a song search, and public playlists can be imported into the local library without downloading audio.
On macOS, closing the main window with Cmd+W minimizes it instead of stopping playback; use Cmd+Q to quit the app.

## Development

Install the repository dependencies and Rust toolchain, then run:

```sh
pnpm tauri:dev
```

Build a macOS or Windows installer with:

```sh
pnpm tauri:build
```

Desktop app icons are committed. After changing the artwork in `ios icons/music.icon`, regenerate them with `pnpm icons:generate`.

The desktop app uses Tauri 2 and a native Rust InnerTube client. It reads the current YouTube Music web client configuration at runtime instead of relying on a hard-coded API key or client version.

The macOS DMG uses `static/icons/dmg.png` as its Finder window background and includes an Applications shortcut for drag-and-drop installation.

## Discord Rich Presence

The desktop app can show Spotify-style listening activity in Discord, including the track title, artist, album, and playback progress. It updates while playing, shows a paused state when playback is paused, and clears when there is no active track. The web app never connects to Discord.

Discord requires an application Client ID. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications), copy its Application ID, then add it to the repository's GitHub Actions secrets as `DISCORD_CLIENT_ID`. Local builds can set the same environment variable before running `pnpm tauri:build`. The presence uses available HTTPS track artwork when possible and falls back to the app icon. Without this variable the app uses the built-in Application ID of Adi Music.

Users can disable Rich Presence in Adi Music Settings. Discord desktop must be running for activity to appear.

## Releases

The release version lives in the root `release-metadata.json` file. Increase its patch version by one for a normal release, for example `0.1.0` to `0.1.1`, and push that change to `main`.

GitHub Actions detects the version increase, builds the macOS and Windows installers, creates the matching `vX.Y.Z` GitHub Release, and attaches the installers. Changes to app code alone do not publish a release. Versions must use `MAJOR.MINOR.PATCH` and cannot move backwards.

Checks and Rust tests must pass before anything is published. The macOS build is universal, so it runs on Apple silicon and Intel Macs. Set `MACOS_UNIVERSAL=1` to build the same bundle locally, which needs both Apple Rust targets.

The app looks for a newer release when it starts and asks before installing it. `scripts/create-updater-manifest.mjs` writes the `latest.json` file it reads.

## Backend

`src-tauri/src` contains:

- `discovery.rs`: commands behind the Discover page
- `innertube/`: YouTube Music client (`client` for requests, `parse` for search results, `playlist`)
- `music_folder.rs`: copies of downloads in `Music/Adi Music`
- `itunes.rs`: fills gaps in song metadata
- `ytdlp/`: optional use of an installed yt-dlp
- `audio_response.rs`: format in which audio is handed to the web view, decoded by `src/lib/discovery/audio-download.ts`
- `youtube_embed.rs`, `native_media.rs`, `discord.rs`, `updater.rs`: playback page, system media controls, Rich Presence, updates

## Online playback and downloads

- Songs stream through YouTube's embedded player.
- Downloads use yt-dlp when it is installed, and otherwise an audio URL that InnerTube exposes directly. An installed ffmpeg adds tags and artwork to both. yt-dlp also needs a JavaScript runtime: Deno, Node.js 20 or newer, or Bun. Cipher-only and SABR streams are not bypassed; such a track shows an error.
- YouTube regularly stops serving audio to individual clients, which shows as HTTP 403. yt-dlp follows these changes faster than the app, so keep it up to date. The clients used without it are listed in `STREAM_CLIENTS` in `innertube/mod.rs`.
- YouTube sometimes asks a connection to prove that it is not a bot. Downloads then fail until YouTube lifts the block; the app does not circumvent it. Search, song details and lyrics keep working.
- Downloaded songs are stored in the library and copied to `Music/Adi Music`.

InnerTube is an undocumented interface and can change without notice. Availability depends on region, video restrictions and YouTube's current client requirements.

Only download content you have permission to save, and follow YouTube's terms and applicable copyright law.
