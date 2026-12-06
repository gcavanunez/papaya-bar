/**
 * Keep the library index in chrome.storage.local, shared by every extension page and
 * the background worker.
 *
 * The index is plain JSON under INDEX_KEY: its tables and values, a revision the worker
 * raises with every write, and an epoch, new for each index started from nothing. The
 * worker is the only writer, and stores the whole index after each piece of work that
 * changed it. Pages follow it: they replace their copy when the stored revision goes up,
 * or the epoch changes, so a late or repeated change never takes a page backwards.
 */
import type { Content, Store, Tables, Values } from 'tinybase'

export const INDEX_KEY = 'library:store'
/**
 * Where Papaya kept the index until Nov 29, 2026, as a TinyBase mergeable store. Builds
 * since converted it to INDEX_KEY and left it there; one with nothing converted is refused.
 */
export const OLD_INDEX_KEY = 'library:index'

type StorageListener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void

export interface StoredIndex {
	/** New for an index started from nothing, so pages never compare revisions across two */
	epoch: string
	/** Raised by one with every write */
	revision: number
	content: Content
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === 'object' && !Array.isArray(value)

/** A stored index, or undefined for anything else */
export function parseIndex(raw: unknown): StoredIndex | undefined {
	if (!isRecord(raw)) return undefined
	const { epoch, revision, tables, values } = raw
	if (typeof epoch !== 'string' || typeof revision !== 'number') return undefined
	if (!isRecord(tables) || !isRecord(values)) return undefined
	return { epoch, revision, content: [tables as Tables, values as Values] }
}

export async function readIndex(): Promise<StoredIndex | undefined> {
	return parseIndex((await chrome.storage.local.get(INDEX_KEY))[INDEX_KEY])
}

/**
 * Store the whole index now. Resolves only once it is stored, and rejects if it could
 * not be, with a message for the person.
 */
export async function writeIndex(store: Store, epoch: string, revision: number): Promise<void> {
	const [tables, values] = store.getContent()
	try {
		await chrome.storage.local.set({ [INDEX_KEY]: { epoch, revision, tables, values } })
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error)
		throw new Error(
			`Papaya could not save your sessions (${reason}). It will try again with the next change.`,
		)
	}
}

/**
 * Follow the stored index without ever saving it, as a page does: load it, then take
 * every later write, and what is stored whenever asked (`pull`). An index older than the
 * one this copy has (the same epoch, a lower or equal revision) is ignored.
 */
export async function followLibraryIndex(store: Store) {
	let at: { epoch: string; revision: number } | null = null
	const take = (raw: unknown) => {
		const index = parseIndex(raw)
		if (!index) return
		if (at && index.epoch === at.epoch && index.revision <= at.revision) return
		at = { epoch: index.epoch, revision: index.revision }
		store.setContent(index.content)
	}
	const read = async () => (await chrome.storage.local.get(INDEX_KEY))[INDEX_KEY]
	const onChanged: StorageListener = (changes, area) => {
		if (area === 'local' && INDEX_KEY in changes) take(changes[INDEX_KEY].newValue)
	}
	chrome.storage.onChanged.addListener(onChanged)
	take(await read())
	return {
		pull: async () => take(await read()),
		stop: () => chrome.storage.onChanged.removeListener(onChanged),
	}
}

/**
 * Where a stored index is kept as it was before an upgrade changed it, in case one goes
 * wrong: one copy per schema it was at
 */
export const INDEX_COPY_PREFIX = 'library:store:schema-'

/** Copy a stored index, as it is, before upgrading it, unless its schema's copy is already there */
export async function keepIndexCopy(index: StoredIndex): Promise<void> {
	const [tables, values] = index.content
	const key = INDEX_COPY_PREFIX + (Number(values.schemaVersion) || 0)
	if (key in (await chrome.storage.local.get(key))) return
	await chrome.storage.local.set({
		[key]: { epoch: index.epoch, revision: index.revision, tables, values },
	})
}
