/**
 * Pushing, in the background worker: when, and what pages ask for.
 *
 * A push goes a minute after the library changes, but no sooner than 10 minutes after the
 * last one, so a busy afternoon is a push every 10 minutes, not one per autosave. It also
 * goes shortly after Chrome starts, and right away on Push now. If the server can't be
 * reached it tries again, further apart each time. Signed out, or refused because another
 * copy of this browser pushed (a copied profile), it waits for you.
 *
 * The plan is a chrome.alarms alarm, which wakes the worker when Chrome has stopped it.
 */
import { INDEX_KEY, readIndex } from '@/lib/library/persist'
import { createLiveWriter, type LiveWriter } from './live'
import { DEVICE_KEY, chromeDevice } from '@/lib/library/state'
import {
	SyncApiError,
	syncApi,
	type Fetch,
	type PushInfo,
	type SyncApi,
} from '@papaya/protocol/promise'
import { pushLibrary, type PushOutcome } from './push'
import {
	STALE_MESSAGE,
	SYNC_DEFAULTS,
	chromeConnection,
	chromeSyncState,
	type SyncConnection,
	type SyncProblem,
} from './state'

export const SYNC_MESSAGE = 'sync.command'
export const PUSH_ALARM = 'papaya-push'
/** How long after a change the push waits, for more changes to come along */
export const AFTER_CHANGE_MS = 60_000
/** Pushes are at least this far apart while the library keeps changing */
export const PUSH_EVERY_MS = 10 * 60_000
/** After Chrome starts (Chrome won't run an alarm sooner than 30 seconds) */
export const AT_START_MS = 30_000
/** Waits before each retry while the server can't be reached; the last one repeats */
export const RETRY_MS = [60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 30 * 60_000]

export interface Alarms {
	create(name: string, info: { when: number }): unknown
	clear(name: string): unknown
}

export type PushResult = PushOutcome | { kind: 'off' } | { kind: 'failed'; problem: SyncProblem }

function problemOf(error: unknown): SyncProblem {
	if (error instanceof SyncApiError) {
		if (error.tag === 'Offline') return { kind: 'offline', message: error.message }
		if (error.status === 401)
			return {
				kind: 'signed-out',
				message: 'This browser was signed out (from another browser, or on the server)',
			}
		if (error.tag === 'StalePush') return { kind: 'stale', message: STALE_MESSAGE }
		return { kind: 'server', message: error.message }
	}
	return { kind: 'server', message: error instanceof Error ? error.message : String(error) }
}

/** Commands a page sends the worker */
export interface SyncCommands {
	/** Signed in on a page: keep the token, and push */
	connect(args: {
		server: string
		token: string
		email: string
		browserId: string
	}): Promise<PushResult>
	pushNow(): Promise<PushResult>
	/** Sign this browser out (the server forgets its token) */
	signOut(): Promise<void>
	/** For a copied profile: a new browser id, signed out, to sign in again as a new browser */
	newIdentity(): Promise<void>
	/**
	 * After a stale push, when no other copy pushes as this browser: the push in between was
	 * its own, whose answer never came back. Carry on from its latest push, and push.
	 */
	continueHere(): Promise<PushResult>
}

/** The state of having last pushed this push */
const pushedAs = (push: PushInfo | null | undefined) => ({
	head: push?.id ?? '',
	pushedEpoch: push?.epoch ?? '',
	pushedRevision: push?.revision ?? 0,
	pushedName: push?.name ?? '',
	pushedAt: push ? Date.parse(push.at) : 0,
})

/** This browser's latest push, as the server has it */
const latestPush = async (api: SyncApi) =>
	(await api.browsers()).find((browser) => browser.current)?.head ?? null

/**
 * The server answered, so nothing sent is left unknown: it took it or refused it. (An answer
 * from something in between, a proxy, says nothing about what the server did.)
 */
const answered = (error: unknown) =>
	error instanceof SyncApiError && error.status > 0 && !error.tag.startsWith('Http')

export function createSyncWorker(
	options: {
		fetchImpl?: Fetch
		now?: () => number
		alarms?: Alarms
		/** The live library (lib/sync/live.ts); none where there's no IndexedDB or WebSocket */
		live?: LiveWriter | null
	} = {},
) {
	const now = options.now ?? Date.now
	const alarms = (): Alarms => options.alarms ?? chrome.alarms
	let stores: ReturnType<typeof open> | null = null
	const open = async () => {
		const [connection, state, device] = await Promise.all([
			chromeConnection(),
			chromeSyncState(),
			chromeDevice(),
		])
		return { connection, state, device }
	}
	const ready = () => (stores ??= open())
	const live =
		options.live !== undefined
			? options.live
			: typeof indexedDB !== 'undefined' && typeof WebSocket !== 'undefined'
				? createLiveWriter({
						connection: async () => {
							const c = (await ready()).connection.get()
							return c.token
								? { server: c.server, token: c.token, browserId: c.browserId }
								: null
						},
						fetchImpl: options.fetchImpl,
						now,
					})
				: null
	let running: Promise<PushResult> | null = null

	/**
	 * Decisions about when to push run one at a time, in order: a change heard just before a
	 * push mustn't plan a push after that push has failed and planned its retry.
	 */
	let chain: Promise<unknown> = Promise.resolve()
	function serial<T>(work: () => Promise<T>): Promise<T> {
		const next = chain.then(work, work)
		chain = next.catch(() => undefined)
		return next
	}

	async function plan(at: number) {
		const { state } = await ready()
		await state.set({ nextAt: at })
		await alarms().create(PUSH_ALARM, { when: at })
	}

	/** Whether what's stored now differs from what was last pushed */
	async function behind() {
		const { state, device } = await ready()
		const stored = await readIndex()
		const s = state.get()
		return (
			!!stored &&
			(!s.head ||
				stored.epoch !== s.pushedEpoch ||
				stored.revision !== s.pushedRevision ||
				device.get().browserName !== s.pushedName)
		)
	}

	/** The library changed: plan a push, unless one is planned sooner or something's wrong */
	async function planAfterChange() {
		const { connection, state } = await ready()
		const s = state.get()
		// A failed push has its own retry planned; a push under way plans the next when it ends
		if (!connection.get().token || s.problem || s.pushing) return
		const due = Math.max(now() + AFTER_CHANGE_MS, s.pushedAt + PUSH_EVERY_MS)
		if (s.nextAt > now() && s.nextAt <= due) return
		await plan(due)
	}
	const changed = () => serial(planAfterChange)

	/**
	 * The last push sent never got its answer (the laptop slept, the network dropped). If the
	 * server took it, it's this browser's latest push, not a copy's: carry on from it. It's
	 * that push only if it follows the same push and holds the same index, which no copy's does.
	 */
	async function adoptLostPush(api: SyncApi) {
		const { state } = await ready()
		const { sent } = state.get()
		if (!sent) return
		const latest = await latestPush(api)
		const own =
			!!latest &&
			(latest.parent ?? '') === sent.parent &&
			latest.epoch === sent.epoch &&
			latest.revision === sent.revision
		await state.set(own ? { ...pushedAs(latest), sent: null } : { sent: null })
	}

	/** `check`: asked for by hand, so even with nothing to push, make sure the token still works */
	async function pushOnce(check = false): Promise<PushResult> {
		const { connection, state } = await ready()
		const c = await serial(async () => {
			const current = connection.get()
			if (!current.token) return null
			await state.set({ pushing: true, nextAt: 0 })
			await alarms().clear(PUSH_ALARM)
			return current
		})
		if (!c) return { kind: 'off' }
		const api = syncApi(c.server, c.token, options.fetchImpl)
		let outcome: PushOutcome
		try {
			await adoptLostPush(api)
			let tries = 0
			do {
				const s = state.get()
				outcome = await pushLibrary(
					api,
					{
						head: s.head,
						epoch: s.pushedEpoch,
						revision: s.pushedRevision,
						name: s.pushedName,
					},
					{ onSend: (sent) => state.set({ sent }) },
				)
			} while (outcome.kind === 'changed' && ++tries < 3)
			if (check && outcome.kind === 'unchanged') await api.me()
		} catch (error) {
			const problem = problemOf(error)
			return serial(async () => {
				const failures = state.get().failures + 1
				await state.set({
					pushing: false,
					attemptAt: now(),
					problem,
					failures,
					// Unanswered, what was sent may have been taken: the next push finds out
					...(answered(error) ? { sent: null } : {}),
				})
				if (problem.kind === 'signed-out') await connection.set({ token: '' })
				if (problem.kind === 'offline' || problem.kind === 'server')
					await plan(now() + RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]!)
				console.warn('[papaya] push failed:', problem.message)
				return { kind: 'failed' as const, problem }
			})
		}
		const done = outcome
		return serial(async () => {
			const at = now()
			if (done.kind === 'pushed') {
				await state.set({
					head: done.push.id,
					pushedEpoch: done.epoch,
					pushedRevision: done.revision,
					pushedName: done.name,
					pushedAt: at,
				})
			}
			// Every commit it sent was answered
			await state.set({
				pushing: false,
				attemptAt: at,
				problem: null,
				failures: 0,
				sent: null,
			})
			// Changes made while it pushed go in the next one
			if (await behind()) await planAfterChange()
			return done
		})
	}

	/** Push now; a push already under way is the one asked for */
	function push(check = false): Promise<PushResult> {
		running ??= pushOnce(check).finally(() => {
			running = null
		})
		return running
	}

	const commands: SyncCommands = {
		async connect({ server, token, email, browserId }) {
			const { connection, state } = await ready()
			// Signing in again as a browser that pushed before carries on from its latest push
			const head = await latestPush(syncApi(server, token, options.fetchImpl))
			await serial(async () => {
				const fresh: SyncConnection = { server, token, email, browserId, signedInAt: now() }
				await connection.set(fresh)
				await state.set({ ...SYNC_DEFAULTS, ...pushedAs(head) })
				await alarms().clear(PUSH_ALARM)
			})
			const pushed = await push()
			live?.changed()
			return pushed
		},
		pushNow: () => push(true),
		async continueHere() {
			const { connection, state } = await ready()
			const c = connection.get()
			if (!c.token) return { kind: 'off' }
			const head = await latestPush(syncApi(c.server, c.token, options.fetchImpl))
			await serial(() =>
				state.set({ ...pushedAs(head), problem: null, failures: 0, sent: null }),
			)
			return push()
		},
		async signOut() {
			const { connection, state } = await ready()
			const c = connection.get()
			if (c.token)
				await syncApi(c.server, c.token, options.fetchImpl)
					.signOut()
					.catch(() => undefined)
			await serial(async () => {
				await connection.set({ token: '' })
				await state.set({ ...SYNC_DEFAULTS })
				await alarms().clear(PUSH_ALARM)
			})
			await live?.stop()
		},
		async newIdentity() {
			const { connection, state, device } = await ready()
			await serial(async () => {
				await device.set({ browserId: crypto.randomUUID() })
				await connection.set({ token: '' })
				await state.set({ ...SYNC_DEFAULTS })
				await alarms().clear(PUSH_ALARM)
			})
			await live?.stop()
		},
	}

	type Listener = (
		message: unknown,
		sender: chrome.runtime.MessageSender,
		sendResponse: (
			reply: { ok: true; result?: unknown } | { ok: false; error: string },
		) => void,
	) => boolean | undefined

	const onMessage: Listener = (message, _sender, sendResponse) => {
		const { type, name, args } = (message ?? {}) as {
			type?: string
			name?: string
			args?: unknown
		}
		if (type !== SYNC_MESSAGE) return undefined
		if (!name || !Object.prototype.hasOwnProperty.call(commands, name)) {
			sendResponse({ ok: false, error: `Unknown sync command: ${String(name)}` })
			return undefined
		}
		const command = commands[name as keyof SyncCommands] as (args: unknown) => Promise<unknown>
		command(args).then(
			(result) => sendResponse({ ok: true, result }),
			(error) => {
				console.warn('[papaya] sync', name, error)
				sendResponse({
					ok: false,
					error: error instanceof Error ? error.message : String(error),
				})
			},
		)
		return true
	}

	const onAlarm = (alarm: { name: string }) => {
		if (alarm.name === PUSH_ALARM) void push()
	}

	const onStorageChanged = (
		changes: Record<string, chrome.storage.StorageChange>,
		area: string,
	) => {
		if (area !== 'local') return
		if (INDEX_KEY in changes) {
			void changed()
			live?.changed()
		}
		// Which session is open goes with the live library too
		const opened = changes[DEVICE_KEY] as
			| { oldValue?: { openSessionId?: unknown }; newValue?: { openSessionId?: unknown } }
			| undefined
		if (opened && opened.oldValue?.openSessionId !== opened.newValue?.openSessionId)
			live?.changed()
		// A rename: the browser's name goes with its next push
		const device = changes[DEVICE_KEY]?.newValue as { browserName?: unknown } | undefined
		if (typeof device?.browserName === 'string' && stores) {
			const name = device.browserName
			void stores.then(({ state }) => {
				const s = state.get()
				if (s.head && name !== s.pushedName) void changed()
			})
		}
	}

	return {
		commands,
		push,
		onMessage,
		onAlarm,
		/**
		 * Start listening, and pick up what a stopped worker left: a push cut short, a plan
		 * whose alarm Chrome dropped (reloading the extension clears them), a change not
		 * planned yet
		 */
		async start() {
			chrome.storage.onChanged.addListener(onStorageChanged)
			const { connection, state } = await ready()
			await serial(async () => {
				const s = state.get()
				if (s.pushing) await state.set({ pushing: false })
				if (!connection.get().token) return
				if (s.nextAt) await plan(Math.max(s.nextAt, now() + AT_START_MS))
				else if (await behind()) await planAfterChange()
			})
			// What changed while the worker slept goes live
			if (connection.get().token) live?.changed()
		},
		/** Chrome started: push soon, and try again what failed before */
		async chromeStarted() {
			const { connection, state } = await ready()
			await serial(async () => {
				const s = state.get()
				if (!connection.get().token || s.problem?.kind === 'stale') return
				if (s.problem) await state.set({ problem: null, failures: 0 })
				await plan(now() + AT_START_MS)
			})
		},
		stop() {
			chrome.storage.onChanged.removeListener(onStorageChanged)
		},
	}
}

export type SyncWorker = ReturnType<typeof createSyncWorker>
