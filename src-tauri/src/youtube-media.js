// macOS only. WebKit publishes its own Now Playing card for the YouTube video,
// and only code inside that frame can change it. This fills the card with the
// app's metadata and sends its buttons back to the player page.
{
	const YOUTUBE_HOST = /(^|\.)youtube(-nocookie)?\.com$/
	const PLAYER_PAGE_ORIGIN =
		/^(?:http:\/\/(?:localhost|127\.0\.0\.1):\d+|tauri:\/\/localhost|https:\/\/tauri\.localhost)$/

	;(() => {
		const host = location.hostname
		const isYouTube = YOUTUBE_HOST.test(host)
		const session = navigator.mediaSession
		if (window === window.parent || !isYouTube || !session) {
			return
		}

		const proto = Object.getPrototypeOf(session)
		const metadataDescriptor = Object.getOwnPropertyDescriptor(proto, 'metadata')
		if (!metadataDescriptor?.set) {
			return
		}
		const setMetadata = metadataDescriptor.set.bind(session)
		const setHandler = session.setActionHandler.bind(session)

		// Stop YouTube from overwriting what the app publishes.
		Object.defineProperty(session, 'metadata', {
			configurable: true,
			get: () => null,
			set: () => {},
		})
		session.setActionHandler = () => {}

		// Without metadata WebKit shows the title of the page, such as "Song - YouTube".
		setMetadata(new MediaMetadata({ title: 'Adi Music' }))

		const fromPlayerPage = (event) =>
			event.source === window.parent && PLAYER_PAGE_ORIGIN.test(event.origin)

		window.addEventListener('message', (event) => {
			const data = event.data?.adiMetadata
			if (!(data && fromPlayerPage(event))) {
				return
			}
			const send = (action, seconds) =>
				window.parent.postMessage({ adiMediaAction: { action, seconds } }, event.origin)

			setMetadata(
				new MediaMetadata({
					title: data.title,
					artist: data.artist,
					album: data.album,
					artwork: data.artwork
						? ['96x96', '128x128', '192x192', '256x256', '384x384', '512x512'].map(
								(sizes) => ({
									src: data.artwork,
									sizes,
								}),
							)
						: [],
				}),
			)
			setHandler('play', () => send('play'))
			setHandler('pause', () => send('pause'))
			setHandler('nexttrack', () => send('next'))
			setHandler('previoustrack', () => send('previous'))
			setHandler('seekto', (details) => send('seekTo', details.seekTime))
			// WebKit shows skip buttons instead of next and previous if these are set.
			setHandler('seekbackward', null)
			setHandler('seekforward', null)
		})
	})()
}
