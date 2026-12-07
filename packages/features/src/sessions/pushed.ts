/**
 * Another browser's library as it pushed it: the same library code (sessions, their
 * checkpoints, their tabs) over a push read from papaya-sync, and read-only. The extension
 * shows your other browsers with it, and the dashboard at the service's own address shows
 * all of them, so both look like the Sessions pages they are.
 */
import type { Content } from 'tinybase'
import type { ContentBlobs } from './library/blobs'
import type { SessionContent } from './library/model'
import { memoryDevice, memoryRuntime } from './library/state'
import { createLibrary, type Library } from './library/store'
import { upgradeLibrary } from './library/upgrade'
import type { PushInfo, SyncApi } from '@papaya/protocol/promise'

export interface PushedLibrary {
	lib: Library
	push: PushInfo
}

const READ_ONLY = "Another browser's sessions can't be changed from here"

/**
 * Pushes read lately, by id. A push never changes, so going back to a browser shows its
 * push again at once, without asking the server. A few are kept; a failed read isn't.
 */
const reads = new Map<string, ReturnType<SyncApi['read']>>()
const READS_KEPT = 8

function readPush(api: Pick<SyncApi, 'read'>, pushId: string): ReturnType<SyncApi['read']> {
	let read = reads.get(pushId)
	if (!read) {
		read = api.read(pushId)
		read.catch(() => reads.delete(pushId))
		reads.set(pushId, read)
		const oldest = reads.keys().next().value
		if (reads.size > READS_KEPT && oldest !== undefined) reads.delete(oldest)
	}
	return read
}

/** Forget the pushes read, as when someone else signs in */
export const forgetReadPushes = () => reads.clear()

/** Saved tabs by id, read from the server the first time they're wanted, then kept */
function serverBlobs(readEntries: SyncApi['readEntries']): ContentBlobs {
	const cache = new Map<string, SessionContent>()
	const refuse = () => Promise.reject(new Error(READ_ONLY))
	async function getMany(ids: string[]): Promise<Map<string, SessionContent>> {
		const wanted = [...new Set(ids)].filter((id) => id && !cache.has(id))
		for (let i = 0; i < wanted.length; i += 500) {
			const { entries } = await readEntries(wanted.slice(i, i + 500))
			for (const [id, content] of Object.entries(entries))
				cache.set(id, content as SessionContent)
		}
		return new Map(ids.filter((id) => cache.has(id)).map((id) => [id, cache.get(id)!]))
	}
	return {
		get: async (id) => (await getMany([id])).get(id) ?? null,
		getMany,
		set: refuse,
		delete: refuse,
		ids: async () => [...cache.keys()],
	}
}

/**
 * A push as a library: its sessions, open as that browser had them open. One at another
 * schema is brought up to this one, in memory, or refused as any library is (made by a
 * newer Papaya, say).
 */
export async function openPushedLibrary(
	api: Pick<SyncApi, 'read' | 'readEntries'>,
	pushId: string,
): Promise<PushedLibrary> {
	const { push, index } = await readPush(api, pushId)
	const device = memoryDevice()
	await device.set({ openSessionId: push.openSessionId })
	const lib: Library = {
		...createLibrary(serverBlobs(api.readEntries), device, memoryRuntime()),
		dropEntries: () => Promise.reject(new Error(READ_ONLY)),
	}
	lib.store.setContent([index.tables, index.values] as Content)
	await upgradeLibrary(lib)
	return { lib, push }
}
