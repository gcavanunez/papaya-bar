import { INDEX_KEY, parseIndex } from '@/lib/library/persist'
import { createLibrary, type Library } from '@papaya/features/sessions/library/store'

/** A library holding the index the worker stored, to check what is stored rather than in memory */
export function storedLibrary(storage: { get(key: string): unknown }): Library {
	const index = parseIndex(storage.get(INDEX_KEY))
	if (!index) throw new Error('No plain index is stored')
	const lib = createLibrary()
	lib.store.setContent(structuredClone(index.content))
	return lib
}
