import type { AudioEngineImpl } from './engine.ts'
import { getYouTubeMetadata, onYouTubeMetadata } from './youtube-now-playing.ts'

type YouTubePlayerState = -1 | 0 | 1 | 2 | 3 | 5

type TauriWindow = Window & {
	__TAURI__?: {
		core?: {
			invoke?: <T>(command: string, args?: Record<string, unknown>) => Promise<T>
		}
	}
}

type PlayerMessage = {
	type: 'ready' | 'state' | 'time' | 'error' | 'media-action'
	action?: unknown
	state?: YouTubePlayerState
	time?: number
	duration?: number
	code?: number
	message?: string
}

const invoke = async <T>(command: string): Promise<T> => {
	const tauri = (window as TauriWindow).__TAURI__?.core
	if (!tauri?.invoke) throw new Error('YouTube playback is only available in the Adi Music desktop app.')
	return tauri.invoke<T>(command)
}

export class YouTubeAudioEngine implements AudioEngineImpl {
	#frame: HTMLIFrameElement
	#timer: number
	#readyTimeout: number
	#currentTime = $state(0)
	#duration: number
	#buffering = $state(true)
	#ended = false
	#disposed = false
	#removeMetadataListener: () => void
	#ready: Promise<void>
	#resolveReady!: () => void
	#rejectReady!: (error: Error) => void
	#messageHandler: (event: MessageEvent<PlayerMessage>) => void

	onEnded: (() => void) | null = null
	onError: (() => void) | null = null

	get currentTime() { return this.#currentTime }
	get duration() { return this.#duration }
	get buffering() { return this.#buffering }
	get ended() { return this.#ended }

	constructor(videoId: string, signal: AbortSignal, fallbackDuration: number) {
		this.#duration = fallbackDuration
		this.#frame = document.createElement('iframe')
		this.#frame.title = 'YouTube audio player'
		this.#frame.setAttribute('aria-hidden', 'true')
		this.#frame.allow = 'autoplay; encrypted-media; picture-in-picture'
		this.#frame.referrerPolicy = 'strict-origin-when-cross-origin'
		Object.assign(this.#frame.style, {
			position: 'fixed',
			width: '200px',
			height: '200px',
			left: '-2px',
			top: '-2px',
			transform: 'scale(0.01)',
			transformOrigin: 'top left',
			opacity: '0',
			pointerEvents: 'none',
			border: '0',
		})
		this.#ready = new Promise<void>((resolve, reject) => {
			this.#resolveReady = resolve
			this.#rejectReady = reject
		})
		this.#messageHandler = (event) => {
			if (event.source !== this.#frame.contentWindow || this.#disposed) return
			const message = event.data
			if (!message || typeof message !== 'object') return
			if (message.type === 'media-action') {
				window.dispatchEvent(new CustomEvent('adi-media-action', { detail: message.action }))
			} else if (message.type === 'ready') {
				this.#sendMetadata()
				window.clearTimeout(this.#readyTimeout)
				this.#buffering = false
				if (message.duration && Number.isFinite(message.duration)) this.#duration = message.duration
				this.#resolveReady()
			} else if (message.type === 'time') {
				if (typeof message.time === 'number' && Number.isFinite(message.time)) this.#currentTime = message.time
				if (typeof message.duration === 'number' && Number.isFinite(message.duration) && message.duration > 0) this.#duration = message.duration
			} else if (message.type === 'state') {
				this.#buffering = message.state === 3
				if (message.state === 0) {
					this.#ended = true
					this.onEnded?.()
				} else if (message.state === 1) {
					this.#sendMetadata()
					this.#ended = false
				}
			} else if (message.type === 'error') {
				window.clearTimeout(this.#readyTimeout)
				const error = new Error(message.message || 'YouTube playback failed.')
				this.#buffering = false
				this.#rejectReady(error)
				this.onError?.()
			}
		}
		window.addEventListener('message', this.#messageHandler)
		this.#removeMetadataListener = onYouTubeMetadata(() => this.#sendMetadata())
		signal.addEventListener('abort', () => {
			this.#rejectReady(new DOMException('Playback was cancelled.', 'AbortError'))
			this.#dispose()
		}, { once: true })
		this.#timer = window.setInterval(() => {
			if (!this.#disposed && this.#frame.contentWindow) {
				this.#frame.contentWindow.postMessage({ type: 'time' }, '*')
			}
		}, 1000)
		this.#readyTimeout = window.setTimeout(() => {
			this.#rejectReady(new Error('YouTube player timed out. Check your network or content blocker.'))
			this.onError?.()
		}, 25000)
		void this.#load(videoId, signal)
	}

	async #load(videoId: string, signal: AbortSignal): Promise<void> {
		try {
			const url = await invoke<string>('youtube_embed_url')
			signal.throwIfAborted()
			const parsed = new URL(url)
			parsed.searchParams.set('videoId', videoId)
			this.#frame.src = parsed.toString()
			document.body.append(this.#frame)
		} catch (cause) {
			window.clearTimeout(this.#readyTimeout)
			const error = cause instanceof Error ? cause : new Error('Could not start the local YouTube player.')
			this.#rejectReady(error)
			this.onError?.()
		}
	}

	async ready(): Promise<void> {
		await this.#ready
	}

	async play(): Promise<void> {
		await this.#ready
		if (!this.#disposed) this.#send('play')
	}

	pause(): void { this.#send('pause') }
	seek(time: number): void {
		this.#currentTime = Math.max(0, time)
		this.#send('seek', { time: this.#currentTime })
	}
	setPlaybackRate(rate: number): void { this.#send('rate', { rate }) }
	setVolume(volume: number): void { this.#send('volume', { volume: Math.max(0, Math.min(100, volume)) }) }

	#sendMetadata(): void {
		const metadata = getYouTubeMetadata()
		if (metadata) this.#frame.contentWindow?.postMessage({ type: 'metadata', metadata }, '*')
	}

	#send(type: string, payload: Record<string, number> = {}): void {
		this.#frame.contentWindow?.postMessage({ type, ...payload }, '*')
	}

	dispose(): void { this.#dispose() }

	#dispose(): void {
		if (this.#disposed) return
		this.#disposed = true
		this.#removeMetadataListener()
		window.clearInterval(this.#timer)
		window.clearTimeout(this.#readyTimeout)
		window.removeEventListener('message', this.#messageHandler)
		this.#frame.remove()
	}
}

export const createYouTubeAudioEngine = async (
	videoId: string,
	signal: AbortSignal,
	duration: number,
): Promise<YouTubeAudioEngine> => {
	const engine = new YouTubeAudioEngine(videoId, signal, duration)
	try {
		await engine.ready()
		return engine
	} catch (error) {
		engine.dispose()
		throw error
	}
}
