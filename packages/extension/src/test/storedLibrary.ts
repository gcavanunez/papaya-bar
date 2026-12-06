import { INDEX_KEY, parseIndex } from '@/lib/library/persist'
import type { SessionContent } from '@papaya/features/sessions/library/model'
import { createLibrary, type Library } from '@papaya/features/sessions/library/store'

/** A session's content: these addresses as tabs in one window */
export const tabsOf = (...urls: string[]): SessionContent => ({
	tabs: urls.map((url) => ({
		url,
		title: url,
		favIconUrl: '',
		windowId: 1,
		groupId: -1,
		active: false,
	})),
	groups: [],
	windows: [{ id: 1 }],
})

/** A library holding the index the worker stored, to check what is stored rather than in memory */
export function storedLibrary(storage: { get(key: string): unknown }): Library {
	const index = parseIndex(storage.get(INDEX_KEY))
	if (!index) throw new Error('No plain index is stored')
	const lib = createLibrary()
	lib.store.setContent(structuredClone(index.content))
	return lib
}
