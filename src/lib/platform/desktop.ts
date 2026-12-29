interface TauriBridge {
	core?: {
		invoke?: <T>(command: string, args?: Record<string, unknown>) => Promise<T>
	}
	event?: {
		listen?: <T>(event: string, handler: (event: { payload: T }) => void) => Promise<() => void>
	}
}

const getBridge = (): TauriBridge | undefined =>
	typeof window === 'undefined'
		? undefined
		: (window as Window & { __TAURI__?: TauriBridge }).__TAURI__

/** @public */
export const isDesktopApp = (): boolean => Boolean(getBridge()?.core?.invoke)

/**
 * Calls a native command. Rejects outside of the desktop app.
 * @public
 */
export const invokeDesktop = <T = void>(
	command: string,
	args?: Record<string, unknown>,
): Promise<T> => {
	const invoke = getBridge()?.core?.invoke
	if (!invoke) {
		return Promise.reject(new Error(m.desktopAppRequired()))
	}

	return invoke<T>(command, args)
}

/**
 * Subscribes to a native event. Outside of the desktop app this is a no-op.
 * @public
 */
export const listenDesktop = async <T>(
	event: string,
	handler: (payload: T) => void,
): Promise<() => void> => {
	const listen = getBridge()?.event?.listen
	if (!listen) {
		return () => {}
	}

	const unlisten = await listen<T>(event, ({ payload }) => handler(payload))

	return unlisten
}
