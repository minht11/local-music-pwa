import type { Snippet } from 'svelte'

export interface SnackbarButton {
	label: string
	action: () => void
}

export interface SnackbarSnippet<SnippetArg = unknown> {
	type: 'snippet'
	arg?: SnippetArg
	snippet: Snippet<[SnippetArg]>
}

export interface SnackbarData<T = unknown> {
	id: string
	message: (() => string) | string
	duration?: number | false
	controls?: SnackbarButton | SnackbarSnippet<T> | false
	layout?: 'row' | 'column'
	order?: 'auto' | 'end'
}
