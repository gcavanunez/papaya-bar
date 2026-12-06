/**
 * This browser's library, live on papaya-sync, for your other browsers and the dashboard to
 * follow as it changes. Pushes go on as before (every one kept); this only shows the latest.
 *
 * The background worker keeps a mergeable copy of the stored index (TinyBase's sync needs
 * one), saved in IndexedDB so a restarted worker sends only what changed. On each change it
 * uploads the saved tabs the server hasn't got, then updates the copy, which a WebSocket
 * sends on. The WebSocket is opened only while there's something to send, since Chrome lets
 * a quiet worker sleep. Nothing comes back: the server refuses anyone else's writes.
 */
import { createMergeableStore, type MergeableStore } from 'tinybase'
import { createIndexedDbPersister } from 'tinybase/persisters/persister-indexed-db'
import { createWsSynchronizer } from 'tinybase/synchronizers/synchronizer-ws-client'
import { readIndex } from '@/lib/library/persist'
import { DEVICE_KEY } from '@/lib/library/state'
import { liveContent } from '@papaya/features/sessions/live'
import { SyncApiError, liveSocketUrl, syncApi, type Fetch } from '@papaya/protocol/promise'
import { uploadReferenced } from './push'

/** Where the worker keeps its copy of what it last sent */
export const LIVE_DB = 'papaya-live'
/** How long a WebSocket stays open after the last change */
export const LIVE_IDLE_MS = 30_000
/** Changes this close together go as one */
const SETTLE_MS = 1_000

export interface LiveConnection {
	readonly server: string
	readonly token: string
	readonly browserId: string
}

export function createLiveWriter(options: {
	/** Where to send it, and as whom; null when signed out */
	readonly connection: () => Promise<LiveConnection | null>
	readonly fetchImpl?: Fetch
	readonly now?: () => number
}) {
	const now = options.now ?? Date.now
	let mirror: Promise<MergeableStore> | null = null
	let open: {
		synchronizer: Awaited<ReturnType<typeof createWsSynchronizer>>
		to: string
	} | null = null
	let idle: ReturnType<typeof setTimeout> | undefined
	let settle: ReturnType<typeof setTimeout> | undefined
	/** This server has no live libraries (older papaya-sync); asked again when the worker starts */
	let unsupported = ''
	let chain: Promise<void> = Promise.resolve()

	const copy = () =>
		(mirror ??= (async () => {
			const store = createMergeableStore()
			const persister = createIndexedDbPersister(store, LIVE_DB)
			await persister.load()
			await persister.startAutoSave()
			return store
		})())

	async function close() {
		clearTimeout(idle)
		const closing = open
		open = null
		await closing?.synchronizer.destroy()
	}

	async function send() {
		const c = await options.connection()
		if (!c?.token) return close()
		const to = `${c.server} ${c.browserId}`
		if (unsupported === c.server) return
		const stored = await readIndex()
		if (!stored) return
		const api = syncApi(c.server, c.token, options.fetchImpl)
		// Saved tabs first, so a follower can open what the index refers to
		if (!(await uploadReferenced(api, stored.content))) return // changed meanwhile; sent next time
		const device = (await chrome.storage.local.get(DEVICE_KEY))[DEVICE_KEY] as
			| { openSessionId?: unknown }
			| undefined
		const store = await copy()
		store.setContent(
			liveContent({
				content: structuredClone(stored.content),
				epoch: stored.epoch,
				revision: stored.revision,
				at: now(),
				openSessionId:
					typeof device?.openSessionId === 'string' ? device.openSessionId : '',
			}),
		)
		if (open?.to !== to) {
			await close()
			let path: string
			try {
				path = (await api.liveTicket(c.browserId)).path
			} catch (error) {
				if (error instanceof SyncApiError && error.status === 404) {
					unsupported = c.server
					return
				}
				throw error
			}
			const webSocket = new WebSocket(liveSocketUrl(c.server, path))
			const synchronizer = await createWsSynchronizer(store, webSocket)
			const opened = { synchronizer, to }
			open = opened
			webSocket.addEventListener('close', () => {
				if (open === opened) open = null
			})
			await synchronizer.startSync()
		}
		clearTimeout(idle)
		idle = setTimeout(() => void close(), LIVE_IDLE_MS)
	}

	return {
		/** The library (or which session is open) changed: send it, once things settle */
		changed() {
			clearTimeout(settle)
			settle = setTimeout(() => {
				chain = chain.then(send).catch((error) => {
					console.warn('[papaya] live:', error instanceof Error ? error.message : error)
				})
			}, SETTLE_MS)
		},
		/** Signed out, or a new identity: close, and forget an older server's answer */
		async stop() {
			clearTimeout(settle)
			unsupported = ''
			await close()
		},
	}
}

export type LiveWriter = ReturnType<typeof createLiveWriter>
