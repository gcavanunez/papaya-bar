/**
 * Small pieces of state kept outside the library index, so they never sync: which session
 * this browser has open, for one. A store of them keeps a copy, so reads are synchronous;
 * where it's kept is up to whoever opens the library (in memory here, chrome.storage in the
 * extension).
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

export const RUNTIME_DEFAULTS: RuntimeState = { link: 'unknown', linkAt: 0 }

/** Stored fields of the right type over the defaults; anything else is ignored */
export function normalizeState<T extends object>(defaults: T, raw: unknown): T {
	const result = { ...defaults }
	if (raw && typeof raw === 'object') {
		for (const key of Object.keys(defaults) as (keyof T)[]) {
			const value = (raw as T)[key]
			if (typeof value === typeof defaults[key]) result[key] = value
		}
	}
	return result
}

export const sameState = <T extends object>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b)

/** State kept in memory only, for tests and temporary libraries */
export function memoryState<T extends object>(defaults: T): StateStore<T> {
	let state = { ...defaults }
	const listeners = new Set<(state: T) => void>()
	return {
		get: () => state,
		read: async () => state,
		async set(patch) {
			const next = { ...state, ...patch }
			if (sameState(next, state)) return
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

export const memoryDevice = () => memoryState(DEVICE_DEFAULTS)
export const memoryRuntime = () => memoryState(RUNTIME_DEFAULTS)
