/**
 * A browser's library, live: what its browser writes as the library changes, and what your
 * other browsers and the dashboard follow, over TinyBase's WebSocket sync (papaya-sync keeps
 * each browser's at a path of its own). It holds the library's index, and with it how new it
 * is (the stored index's epoch and revision, and when) and which session that browser has
 * open, which isn't part of the index.
 */
import { createMergeableStore, type Content, type Values } from 'tinybase'
import { createWsSynchronizer } from 'tinybase/synchronizers/synchronizer-ws-client'

/** The values a live library adds to the index's own */
export const LIVE_VALUES = {
	epoch: 'liveEpoch',
	revision: 'liveRevision',
	at: 'liveAt',
	openSessionId: 'liveOpenSessionId',
} as const

export interface LiveIndex {
	readonly content: Content
	readonly epoch: string
	readonly revision: number
	/** When its browser wrote it (that browser's clock) */
	readonly at: number
	readonly openSessionId: string
}

/** What a browser writes live: its stored index, how new, and which session it has open */
export function liveContent(index: Omit<LiveIndex, 'content'> & { content: Content }): Content {
	const [tables, values] = index.content
	return [
		tables,
		{
			...values,
			[LIVE_VALUES.epoch]: index.epoch,
			[LIVE_VALUES.revision]: index.revision,
			[LIVE_VALUES.at]: index.at,
			[LIVE_VALUES.openSessionId]: index.openSessionId,
		},
	]
}

/** What a live library holds, once its browser has written it */
export function readLive([tables, values]: Content): LiveIndex | undefined {
	const {
		[LIVE_VALUES.epoch]: epoch,
		[LIVE_VALUES.revision]: revision,
		[LIVE_VALUES.at]: at,
		[LIVE_VALUES.openSessionId]: openSessionId,
		...own
	} = values
	if (typeof epoch !== 'string' || typeof revision !== 'number') return undefined
	return {
		content: [tables, own as Values],
		epoch,
		revision,
		at: typeof at === 'number' ? at : 0,
		openSessionId: typeof openSessionId === 'string' ? openSessionId : '',
	}
}

/**
 * Whether a live library is at least as new as a push of the same browser: a later revision
 * of the same index, or, for an index started afresh since (a restored backup), a later time.
 */
export const isNewer = (
	live: LiveIndex,
	push: { readonly epoch: string; readonly revision: number; readonly at: string },
) => (live.epoch === push.epoch ? live.revision >= push.revision : live.at >= Date.parse(push.at))

/**
 * Follow a browser's live library: each time it changes, `onUpdate` hears it. `url` opens a
 * WebSocket for it (a ticket's, so asked for each time); a closed one is opened again, less
 * often the more it fails. Returns a function that stops following.
 */
export function followLive(options: {
	readonly url: () => Promise<string>
	readonly onUpdate: (live: LiveIndex) => void
	/** The first wait before opening it again; doubles to a minute */
	readonly retryMs?: number
}): () => void {
	const store = createMergeableStore()
	store.addDidFinishTransactionListener(() => {
		const live = readLive(store.getContent())
		if (live) options.onUpdate(live)
	})
	const first = options.retryMs ?? 2_000
	let wait = first
	let stopped = false
	let retry: ReturnType<typeof setTimeout> | undefined
	let synchronizer: Awaited<ReturnType<typeof createWsSynchronizer>> | undefined

	async function open() {
		// A failed attempt may both throw and close: it tries again once
		let retried = false
		const again = () => {
			if (stopped || retried) return
			retried = true
			retry = setTimeout(() => void open(), wait)
			wait = Math.min(wait * 2, 60_000)
		}
		try {
			const webSocket = new WebSocket(await options.url())
			webSocket.addEventListener('open', () => {
				wait = first
			})
			webSocket.addEventListener('close', () => {
				if (synchronizer?.getWebSocket() === webSocket) synchronizer = undefined
				again()
			})
			synchronizer = await createWsSynchronizer(store, webSocket)
			if (stopped) return void synchronizer.destroy()
			await synchronizer.startSync()
		} catch {
			again()
		}
	}
	void open()
	return () => {
		stopped = true
		clearTimeout(retry)
		void synchronizer?.destroy()
	}
}
