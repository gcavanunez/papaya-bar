/**
 * The library's small pieces of state (see @papaya/features' state.ts), kept in
 * chrome.storage. Every extension page and the background worker keep a cached copy, so
 * reads are synchronous; the copy follows chrome.storage.onChanged. Writes update the cache
 * at once and are stored in order, each merged onto what is stored at that moment, so two
 * contexts writing different fields don't undo each other.
 */
import {
	DEVICE_DEFAULTS,
	RUNTIME_DEFAULTS,
	normalizeState as normalize,
	sameState as same,
	type StateStore,
} from '@papaya/features/sessions/library/state'

export const DEVICE_KEY = 'library:device'
export const RUNTIME_KEY = 'library:runtime'

type StorageListener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void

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
export const chromeRuntime = (options?: ChromeStateOptions) =>
	chromeState('session', RUNTIME_KEY, RUNTIME_DEFAULTS, options)
