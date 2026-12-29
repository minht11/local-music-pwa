import type { DialogsStore } from '#lib/components/global-dialogs/store.svelte.ts'
import type { MenuItem } from '#lib/components/menu/types.ts'
import type { Playlist } from '#lib/db/entities.ts'

export const getPlaylistMenuItems = (dialogs: DialogsStore, playlist: Playlist): MenuItem[] => [
	{
		label: m.libraryEditPlaylist(),
		action: () => {
			dialogs.openDialog('editPlaylist', {
				id: playlist.id,
				name: playlist.name,
				description: playlist.description,
			})
		},
	},
	{
		label: m.libraryRemoveFromLibrary(),
		action: () => {
			dialogs.openDialog('removeFromLibrary', {
				type: 'single',
				id: playlist.id,
				name: playlist.name,
				storeName: 'playlists',
			})
		},
	},
]
