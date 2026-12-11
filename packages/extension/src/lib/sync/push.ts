/**
 * One push, as `git push` does it: ask which saved tabs the server hasn't got, upload them,
 * then commit the library index naming the push it follows. Saved tabs go first and the
 * commit last, so a push cut short leaves nothing pointing at missing tabs, and the next one
 * picks up where it stopped (the tabs already uploaded aren't missing any more).
 *
 * It reads what's stored rather than the worker's library in memory: the stored index and
 * the saved tabs it refers to always go together. If the library changes in the middle (an
 * autosave replaces a session's tabs, deleting the old entry), the push asks to start again.
 */
import type { Content } from 'tinybase'
import { VERSION_KEY_PREFIX } from '@/lib/library/blobs'
import { readIndex } from '@/lib/library/persist'
import { DEVICE_DEFAULTS, type DeviceState } from '@papaya/features/sessions/library/state'
import { DEVICE_KEY } from '@/lib/library/state'
import type { SentPush } from './state'
import { createLibrary, referencedEntries } from '@papaya/features/sessions/library/store'
import {
	SyncApiError,
	type PushInfo,
	type PushRequest,
	type SyncApi,
} from '@papaya/protocol/promise'

/** Saved tabs in one upload, at most, as JSON: under the server's 8 MB with room to spare */
export const UPLOAD_BATCH_BYTES = 4 * 1024 * 1024

export type PushOutcome =
	/** Pushed: this is now the browser's latest push */
	| {
			kind: 'pushed'
			push: PushInfo
			epoch: string
			revision: number
			name: string
			uploaded: number
	  }
	/** What's stored, and the browser's name, are what was last pushed */
	| { kind: 'unchanged' }
	/** Nothing to push yet: the library hasn't been stored */
	| { kind: 'nothing' }
	/** The library changed during the push; push again */
	| { kind: 'changed' }

export interface Pushed {
	head: string
	epoch: string
	revision: number
	name: string
}

/** Saved-tabs entries as stored, by id; one no longer stored is left out */
async function readEntries(ids: ReadonlyArray<string>): Promise<Map<string, unknown>> {
	const keys = ids.map((id) => VERSION_KEY_PREFIX + id)
	const found = new Map<string, unknown>()
	for (let i = 0; i < keys.length; i += 500) {
		const items = await chrome.storage.local.get(keys.slice(i, i + 500))
		for (const [key, raw] of Object.entries(items)) {
			if (typeof raw !== 'string') continue
			try {
				found.set(key.slice(VERSION_KEY_PREFIX.length), JSON.parse(raw))
			} catch {
				// A damaged entry is treated as gone
			}
		}
	}
	return found
}

/** Upload saved tabs in batches the server takes */
async function upload(api: SyncApi, entries: Map<string, unknown>): Promise<void> {
	let batch: Record<string, unknown> = {}
	let bytes = 0
	const send = async () => {
		if (!Object.keys(batch).length) return
		await api.upload(batch)
		batch = {}
		bytes = 0
	}
	for (const [id, content] of entries) {
		const size = JSON.stringify(content).length + id.length + 8
		if (bytes + size > UPLOAD_BATCH_BYTES) await send()
		batch[id] = content
		bytes += size
	}
	await send()
}

/** Upload what the server is missing of these; false if some of them are no longer stored */
async function uploadMissing(api: SyncApi, missing: ReadonlyArray<string>): Promise<boolean> {
	if (!missing.length) return true
	const entries = await readEntries(missing)
	if (entries.size < missing.length) return false
	await upload(api, entries)
	return true
}

/**
 * Upload the saved tabs an index refers to that the server hasn't got. Returns all their ids
 * and how many went up, or null if some are no longer stored (the library changed meanwhile).
 */
export async function uploadReferenced(
	api: SyncApi,
	content: Content,
): Promise<{ ids: string[]; uploaded: number } | null> {
	const index = createLibrary()
	index.store.setContent(structuredClone(content))
	const ids = [...referencedEntries(index)].sort()
	const { missing } = await api.missing(ids)
	return (await uploadMissing(api, missing)) ? { ids, uploaded: missing.length } : null
}

export async function pushLibrary(
	api: SyncApi,
	last: Pushed,
	options: {
		/** Hears each commit just before it goes, so a commit whose answer is lost can be told apart */
		onSend?: (sent: SentPush) => Promise<void>
	} = {},
): Promise<PushOutcome> {
	const stored = await readIndex()
	if (!stored) return { kind: 'nothing' }
	const device: DeviceState = {
		...DEVICE_DEFAULTS,
		...((await chrome.storage.local.get(DEVICE_KEY))[DEVICE_KEY] as Partial<DeviceState>),
	}
	if (
		last.head &&
		stored.epoch === last.epoch &&
		stored.revision === last.revision &&
		device.browserName === last.name
	)
		return { kind: 'unchanged' }

	const [tables, values] = stored.content
	const sent = await uploadReferenced(api, stored.content)
	if (!sent) return { kind: 'changed' }
	const { ids } = sent

	const commit = async () => {
		await options.onSend?.({
			parent: last.head,
			epoch: stored.epoch,
			revision: stored.revision,
		})
		return api.commit({
			parent: last.head || null,
			name: device.browserName,
			epoch: stored.epoch,
			revision: stored.revision,
			schemaVersion: Number(values.schemaVersion) || 0,
			openSessionId: device.openSessionId,
			entries: ids,
			// JSON, as everything a store holds is, though TinyBase's types allow any object
			index: { tables, values } as PushRequest['index'],
		})
	}
	let push: PushInfo
	try {
		push = await commit()
	} catch (error) {
		// Saved tabs the server lost track of in between (or never got): send them, once more
		if (!(error instanceof SyncApiError) || error.tag !== 'MissingEntries') throw error
		const again = Array.isArray(error.body.missing) ? (error.body.missing as string[]) : []
		if (!(await uploadMissing(api, again))) return { kind: 'changed' }
		push = await commit()
	}
	return {
		kind: 'pushed',
		push,
		epoch: stored.epoch,
		revision: stored.revision,
		name: device.browserName,
		uploaded: sent.uploaded,
	}
}
