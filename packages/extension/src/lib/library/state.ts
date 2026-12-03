/**
 * Small pieces of state kept outside the library index, so they never sync: which
 * session this browser has open, for one.
 *
 * Every extension page and the background worker keep a cached copy, so reads are
 * synchronous; the copy follows chrome.storage.onChanged. Writes update the cache at
 * once and are stored in order, each merged onto what is stored at that moment, so two
 * contexts writing different fields don't undo each other.
 */

export interface StateStore<T extends object> {
	/** The cached copy */
	get(): T
	/** What is stored right now, for decisions the cache may be too stale for */
	read(): Promise<T>
	/** Change some fields; resolves once stored */
	set(patch: Partial<T>): Promise<void>
	/** Bring the cached copy up to what is stored, without waiting to hear of it */
	refresh(): Promise<T>
	/** Hear every change, from this context or another; returns a function to stop */
	subscribe(listener: (state: T) => void): () => void
}

export interface DeviceState {
	/** Which session this browser's windows belong to; '' means Home */
	openSessionId: string
	/**
	 * Set by the upgrade to checkpoints: the next autosave takes what is open as the open
	 * session's, since before it the open windows were the session by definition
	 */
	adoptLive: boolean
	/** This browser, as your other browsers will know it; made when the library first opens */
	browserId: string
	/** "Chrome on macOS" until you name it ("MacBook") in Settings */
	browserName: string
}

export const DEVICE_KEY = 'library:device'
export const DEVICE_DEFAULTS: DeviceState = {
	openSessionId: '',
	adoptLive: false,
	browserId: '',
	browserName: '',
}

/**
 * Whether this browser's windows really are the open session's tabs, so autosave may
 * write them: `unknown` until decided, `unlinked` when Chrome came back without them
 */
export type Link = 'unknown' | 'linked' | 'unlinked'

/** State for one run of the browser: Chrome clears it on restart and extension reload */
export interface RuntimeState {
	link: Link
	/** When `link` last changed */
	linkAt: number
}

export const RUNTIME_KEY = 'library:runtime'
export const RUNTIME_DEFAULTS: RuntimeState = { link: 'unknown', linkAt: 0 }

type StorageListener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void

/** Stored fields of the right type over the defaults; anything else is ignored */
function normalize<T extends object>(defaults: T, raw: unknown): T {
	const result = { ...defaults }
	if (raw && typeof raw === 'object') {
		for (const key of Object.keys(defaults) as (keyof T)[]) {
			const value = (raw as T)[key]
			if (typeof value === typeof defaults[key]) result[key] = value
		}
	}
	return result
}

const same = <T extends object>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b)

/** State kept in memory only, for tests and temporary libraries */
export function memoryState<T extends object>(defaults: T): StateStore<T> {
	let state = { ...defaults }
	const listeners = new Set<(state: T) => void>()
	return {
		get: () => state,
		read: async () => state,
		async set(patch) {
			const next = { ...state, ...patch }
			if (same(next, state)) return
			state = next
			for (const listener of listeners) listener(state)
		},
		refresh: async () => state,
		subscribe(listener) {
			listeners.add(listener)
			return () => listeners.delete(listener)
		},
	}
}

export interface ChromeStateOptions {
	/** For pages: only the background worker writes the library's state */
	readOnly?: boolean
}

/** State kept under one chrome.storage key, loaded before it is returned */
export async function chromeState<T extends object>(
	area: 'local' | 'session',
	key: string,
	defaults: T,
	options: ChromeStateOptions = {},
): Promise<StateStore<T>> {
	let state = { ...defaults }
	const listeners = new Set<(state: T) => void>()
	const update = (next: T) => {
		if (same(next, state)) return
		state = next
		for (const listener of listeners) listener(state)
	}
	const read = async () => normalize(defaults, (await chrome.storage[area].get(key))[key])

	let heard = false
	/**
	 * What this copy wrote, as JSON, until Chrome tells of it. Chrome tells of each write
	 * after the fact, and in order. Until the last of this copy's own writes is told, what
	 * Chrome tells was written before it (and that write took it in): hearing it would take
	 * the cache back. The last one's value is the cache's, with whatever else it took in.
	 */
	const echoes: string[] = []
	const onChanged: StorageListener = (changes, changedArea) => {
		if (changedArea !== area || !(key in changes)) return
		heard = true
		if (echoes.length) {
			const echo = echoes.indexOf(JSON.stringify(changes[key].newValue))
			if (echo === -1) return
			echoes.splice(0, echo + 1)
			if (echoes.length) return
		}
		update(normalize(defaults, changes[key].newValue))
	}
	chrome.storage.onChanged.addListener(onChanged)
	const loaded = await read()
	if (!heard) update(loaded)

	let writing: Promise<void> = Promise.resolve()
	return {
		get: () => state,
		read,
		set(patch) {
			if (options.readOnly) {
				return Promise.reject(
					new Error(`A page cannot change ${key}; the background worker writes it`),
				)
			}
			update({ ...state, ...patch })
			const write = writing.then(async () => {
				const raw = (await chrome.storage[area].get(key))[key]
				const next = { ...normalize(defaults, raw), ...patch }
				const text = JSON.stringify(next)
				// Nothing would change, and Chrome would tell no one: an echo would never come
				if (text === JSON.stringify(raw)) return
				echoes.push(text)
				try {
					await chrome.storage[area].set({ [key]: next })
				} catch (error) {
					echoes.splice(echoes.lastIndexOf(text), 1)
					throw error
				}
			})
			writing = write.catch((error) => console.warn('[papaya] could not save', key, error))
			return write
		},
		async refresh() {
			update(await read())
			return state
		},
		subscribe(listener) {
			listeners.add(listener)
			return () => listeners.delete(listener)
		},
	}
}

export const chromeDevice = (options?: ChromeStateOptions) =>
	chromeState('local', DEVICE_KEY, DEVICE_DEFAULTS, options)
export const memoryDevice = () => memoryState(DEVICE_DEFAULTS)
export const chromeRuntime = (options?: ChromeStateOptions) =>
	chromeState('session', RUNTIME_KEY, RUNTIME_DEFAULTS, options)
export const memoryRuntime = () => memoryState(RUNTIME_DEFAULTS)
