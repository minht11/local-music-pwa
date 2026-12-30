# Changelog

## Unreleased

- macOS Now Playing shows the title, artist, album and cover of streamed songs instead of the title of the YouTube page, and its buttons control the player.
- Covers of local files reach the system media controls again, and a new song no longer shows the previous cover while its own is loading.
- Downloads without yt-dlp work again where YouTube rejected them with HTTP 403. They are also copied to the Music folder.
- yt-dlp is found when it starts slowly, was installed while the app runs, or was installed with pip. A download is kept if only tagging it failed.
- Lyrics translation works again, also for short lines, mixed languages and romanized lyrics.
- Corrected yt-dlp single-track download flags and progress output parsing.
- Discovery favorites and playlist additions save track metadata without downloading audio.
- The desktop app asks before it installs an update, and update downloads no longer fail because of spaces in file names.
- Animated artwork is off by default, because it sends song details to a third party. It can be enabled in Settings.
- Covers from YouTube Music are no longer blocked by the content security policy.
- Offline support no longer depends on the host serving hidden files.
- Lyrics are requested with the correct duration.
- Artists whose names contain "&" or a comma are no longer split when YouTube Music lists artists separately.
- A failed playlist import no longer leaves partial data, and importing again extends the existing playlist.
- Rescanning a folder no longer removes songs whose file could not be read, along with their playlist entries and history.
- A failed scan is reported instead of claiming that no new tracks were found, and a broken cover no longer keeps a song out of the library.
- Changing the tags of a song removes the album and artist it leaves behind, and updates the album cover.
- System media controls keep working after the page reloads, never return to the previous song, and receive the cover once instead of every second.
- Discord shows the album, and a slow Discord no longer freezes the window.
- The app is much smaller to download, its code is minified again.
- The web app works offline after an update, and removes the files of old versions.
- Song details no longer depend on YouTube's player, which YouTube often blocks, and are looked up again after a failed attempt.
- Album covers replace video thumbnails, and missing durations and artists are filled in.
- yt-dlp uses an installed JavaScript runtime (Deno, Node.js or Bun), which YouTube downloads require.
- Failed downloads state the reason, and a playlist download stops when YouTube blocks the connection.
- Downloads use less memory, and stalled yt-dlp downloads end after ten minutes.
- YouTube Music requests recover when its client configuration changes while the app runs.
- macOS builds also support Intel Macs.
- Restructured the code into layers that CI enforces.
- Fixed the Windows native media artwork file URL format for souvlaki.

These changes are awaiting automated build/test and macOS/Windows manual verification. No release version has been bumped.
