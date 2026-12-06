/**
 * Opening the library from chrome.storage: the background worker opens the one copy
 * that writes; pages open copies that follow it and cannot write.
 */
import type { Store } from 'tinybase'
import { chromeBlobs } from './blobs'
import { ensureIdentity } from './identity'
import {
	INDEX_KEY,
	OLD_INDEX_KEY,
	followLibraryIndex,
	parseIndex,
	writeIndex,
	keepIndexCopy,
} from './persist'
import { chromeDevice, chromeRuntime } from './state'
import {
	createLibrary,
	releaseEntries,
	startLibrary,
	type Library,
} from '@papaya/features/sessions/library/store'
import { OLD_SCHEMA_ERROR, upgradeLibrary } from '@papaya/features/sessions/library/upgrade'

export interface WriterLibrary {
	lib: Library
	/**
	 * Store the index if it changed since it was last stored, then delete the entries it
	 * stopped referring to; resolves once both are done. Unchanged, it writes nothing. If
	 * the index could not be stored this rejects and deletes nothing.
	 */
	save(): Promise<void>
}

/** Why a stored index that can't be read is left as it is, rather than started over */
export const UNREADABLE_INDEX_ERROR =
	"Papaya couldn't read the sessions stored in this browser, so it left them as they are."

/**
 * The worker's library, brought up to the current schema before anything reads it, and
 * stored before this resolves if that changed it. With nothing stored at all, a new library
 * is started and stored; one is never started over anything stored. If the upgrade fails, or what it changed can't be stored, this
 * rejects having stored nothing, so new code never runs on an index it could not upgrade;
 * opening again tries again.
 */
export async function openLibrary(): Promise<WriterLibrary> {
	const raw = await chrome.storage.local.get([INDEX_KEY, OLD_INDEX_KEY])
	const stored = parseIndex(raw[INDEX_KEY])
	if (!stored && INDEX_KEY in raw) throw new Error(UNREADABLE_INDEX_ERROR)
	// Sessions Papaya kept before Nov 29, 2026 and never converted
	if (!stored && OLD_INDEX_KEY in raw) throw new Error(OLD_SCHEMA_ERROR)
	const dropping = new Set<string>()
	const lib: Library = {
		...createLibrary(chromeBlobs(), await chromeDevice(), await chromeRuntime()),
		dropEntries: async (ids) => {
			for (const id of ids) dropping.add(id)
		},
	}
	// setContent fills in defaults on what it's given; the copy kept before an upgrade must not have them
	if (stored) lib.store.setContent(structuredClone(stored.content))
	const epoch = stored?.epoch ?? crypto.randomUUID()
	let revision = stored?.revision ?? 0
	let changed = false
	lib.store.addTablesListener(() => void (changed = true))
	lib.store.addValuesListener(() => void (changed = true))
	if (!stored) startLibrary(lib)

	const save = async () => {
		if (changed) {
			// Rejects if it was not stored: the entries stay queued, and the next save tries again
			await writeIndex(lib.store, epoch, revision + 1)
			revision += 1
			changed = false
		}
		if (!dropping.size) return
		const ids = [...dropping]
		dropping.clear()
		// Only what the stored index still does not refer to
		await releaseEntries({ ...lib, dropEntries: (free) => lib.blobs.delete(free) }, ids)
	}

	await upgradeLibrary(lib, stored ? { keepCopy: () => keepIndexCopy(stored) } : {})
	await save()
	await ensureIdentity(lib.device)
	return { lib, save }
}

export interface PageLibrary {
	lib: Library
	/** Take what the worker has stored into this copy now, rather than when Chrome says */
	pull(): Promise<void>
}

/**
 * A page's copy of the library. It follows what the worker saves and cannot write: its
 * index never saves, and changing it, its saved tabs or its device state throws. Open
 * it only once the worker has opened (and upgraded) the library.
 */
export async function followLibrary(): Promise<PageLibrary> {
	const lib = createLibrary(
		chromeBlobs({ readOnly: true }),
		await chromeDevice({ readOnly: true }),
		await chromeRuntime({ readOnly: true }),
	)
	const index = await followLibraryIndex(lib.store)
	return {
		lib: { ...lib, store: readOnlyStore(lib.store) },
		async pull() {
			await Promise.all([index.pull(), lib.device.refresh(), lib.runtime.refresh()])
		},
	}
}

/** Store methods that change it; anything else (reads, listeners) a page may use */
const isWrite = (method: string) =>
	method !== 'delListener' &&
	/^(set|del|apply|addRow$|transaction$|startTransaction$|finishTransaction$)/.test(method)

function readOnlyStore(store: Store): Store {
	const methods = Object.entries(store).map(([method, fn]) => [
		method,
		isWrite(method)
			? () => {
					throw new Error(
						`A page cannot change the library (${method}); ask the background worker`,
					)
				}
			: fn,
	])
	return Object.freeze(Object.fromEntries(methods)) as Store
}
