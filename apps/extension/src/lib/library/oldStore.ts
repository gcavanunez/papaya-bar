/**
 * The store Papaya kept contexts and saved sessions in before the library: a TinyBase
 * mergeable store in IndexedDB. Nothing writes it any more, but for the two one-time moves
 * below. It's read once, for the move-in to the library, and kept as the rollback copy;
 * backups carry it too.
 */

import { createMergeableStore, type MergeableStore, type Content } from 'tinybase'
import { createLocalPersister } from 'tinybase/persisters/persister-browser'
import {
	createIndexedDbPersister,
	type IndexedDbPersister,
} from 'tinybase/persisters/persister-indexed-db'

// ==================== Configuration ====================

const STORE_ID = 'papaya-sessions'
const LOCAL_STORAGE_KEY = 'papaya:sessions:store'
const INDEXED_DB_NAME = 'papaya-sessions'

// ==================== Store Instance ====================

/**
 * The old store, as it was
 */
export const store: MergeableStore = createMergeableStore(STORE_ID)

// ==================== Schema Definition ====================

/**
 * Define the schema for all tables
 * This provides type safety and default values
 */
store.setTablesSchema({
	contexts: {
		name: { type: 'string', default: '' },
		color: { type: 'string', default: 'grey' },
		icon: { type: 'string', default: '' },
		// 'active' | 'stashed' | 'archived'
		status: { type: 'string', default: 'stashed' },
		// Points at the `sessions` row holding this context's current tab set.
		headSessionId: { type: 'string', default: '' },
		createdAt: { type: 'number' },
		updatedAt: { type: 'number' },
		sortOrder: { type: 'number', default: 0 },
	},
	sessions: {
		title: { type: 'string', default: '' },
		description: { type: 'string', default: '' },
		createdAt: { type: 'number' },
		updatedAt: { type: 'number' },
		// '' for standalone saved sessions; otherwise the owning context id.
		contextId: { type: 'string', default: '' },
		// 'manual' | 'head' | 'snapshot'
		reason: { type: 'string', default: 'manual' },
	},
	tabs: {
		sessionId: { type: 'string' },
		stableId: { type: 'string', default: '' },
		url: { type: 'string', default: '' },
		title: { type: 'string', default: '' },
		favIconUrl: { type: 'string', default: '' },
		windowId: { type: 'number', default: 0 },
		groupId: { type: 'number', default: -1 },
		active: { type: 'boolean', default: false },
		index: { type: 'number', default: 0 },
	},
	groups: {
		sessionId: { type: 'string' },
		originalId: { type: 'number', default: 0 },
		title: { type: 'string', default: '' },
		color: { type: 'string', default: 'grey' },
		collapsed: { type: 'boolean', default: false },
		windowId: { type: 'number', default: 0 },
	},
	windows: {
		sessionId: { type: 'string' },
		originalId: { type: 'number', default: 0 },
		width: { type: 'number', default: 0 },
		height: { type: 'number', default: 0 },
		left: { type: 'number', default: 0 },
		top: { type: 'number', default: 0 },
	},
})

/**
 * Store-level values (not tied to a table row).
 * - activeContextId: the context currently "checked out" into the live browser.
 *   '' means no active context (you're in the Inbox).
 */
store.setValuesSchema({
	activeContextId: { type: 'string', default: '' },
	// The dedicated "Parked" context that stale auto-parked tabs land in ('' until created).
	parkedContextId: { type: 'string', default: '' },
})

// ==================== Persistence ====================

let localPersister: IndexedDbPersister | null = null
let isInitialized = false

/**
 * Initialize the store with IndexedDB persistence.
 *
 * IndexedDB is covered by the `unlimitedStorage` permission (localStorage is
 * NOT — it caps at ~5MB), so heavy users with many sessions/contexts no longer
 * hit QuotaExceededError. On first run after upgrading, data is migrated out of
 * the old localStorage store and the localStorage copy is freed.
 */
export async function initializeStore(): Promise<void> {
	if (isInitialized) return

	// IndexedDB persistence (poll every 1s for cross-document changes).
	localPersister = createIndexedDbPersister(store, INDEXED_DB_NAME, 1)
	await localPersister.startAutoLoad()

	// One-time migration: pull any pre-existing localStorage store into IndexedDB.
	await migrateStoreToIndexedDb()

	await localPersister.startAutoSave()

	isInitialized = true

	// Run one-time migration from the oldest localStorage format
	migrateFromLegacyStorage()
}

/**
 * Move the legacy localStorage-backed TinyBase store into IndexedDB once, then
 * delete the localStorage copy to reclaim its space.
 */
async function migrateStoreToIndexedDb(): Promise<void> {
	const hasLegacy =
		typeof localStorage !== 'undefined' && localStorage.getItem(LOCAL_STORAGE_KEY) !== null
	if (!hasLegacy) return

	const idbEmpty =
		Object.keys(store.getTable('sessions')).length === 0 &&
		Object.keys(store.getTable('contexts')).length === 0

	try {
		if (idbEmpty) {
			// Load the old localStorage content into the store, then persist to IDB.
			const legacy = createLocalPersister(store, LOCAL_STORAGE_KEY)
			await legacy.load()
			await legacy.destroy()
			await localPersister?.save()
		}
		// Either we just migrated, or IDB already had data — free the localStorage copy.
		localStorage.removeItem(LOCAL_STORAGE_KEY)
		console.log('[migration] Moved TinyBase store from localStorage to IndexedDB')
	} catch (e) {
		console.error('[migration] Failed to migrate store to IndexedDB:', e)
	}
}

/**
 * Check if store is initialized
 */
export function isStoreInitialized(): boolean {
	return isInitialized
}

// ==================== Legacy Migration / Import ====================

const MIGRATION_KEY = 'papaya:migration:legacy-done'

/**
 * Build a fingerprint for a session to detect duplicates.
 * Uses title + tab count since legacy sessions don't share IDs with TinyBase.
 */
function sessionFingerprint(title: string, tabCount: number): string {
	return `${title.trim().toLowerCase()}::${tabCount}`
}

/**
 * Collect fingerprints of all sessions currently in TinyBase.
 */
function getExistingFingerprints(): Set<string> {
	const sessionsTable = store.getTable('sessions')
	const tabsTable = store.getTable('tabs')
	const fps = new Set<string>()

	for (const sessionId of Object.keys(sessionsTable)) {
		const session = sessionsTable[sessionId]
		const tabCount = Object.values(tabsTable).filter((t) => t.sessionId === sessionId).length
		fps.add(sessionFingerprint(session.title as string, tabCount))
	}

	return fps
}

/**
 * Import a single legacy session into TinyBase.
 * Returns the new session ID if imported, null if skipped.
 */
function importLegacySession(dateKey: string, session: LegacySavedData): string | null {
	if (!session || !session.tabs || session.tabs.length === 0) return null

	// Parse the date key (format: "hh:mm aaa MM/dd/yyyy")
	let createdAt: number
	try {
		createdAt = new Date(dateKey).getTime()
		if (isNaN(createdAt)) createdAt = Date.now()
	} catch {
		createdAt = Date.now()
	}

	const sessionId = crypto.randomUUID()
	const now = Date.now()

	store.setRow('sessions', sessionId, {
		title: session.title || '',
		description: session.description || '',
		createdAt,
		updatedAt: now,
	})

	session.tabs.forEach((tab, index) => {
		const tabId = `${sessionId}-tab-${tab.stableId || index}`
		store.setRow('tabs', tabId, {
			sessionId,
			stableId: tab.stableId || '',
			url: tab.url || '',
			title: tab.title || '',
			favIconUrl: tab.favIconUrl || '',
			windowId: tab.windowId || 0,
			groupId: tab.groupId ?? -1,
			active: tab.active || false,
			index,
		})
	})

	if (session.groups) {
		session.groups.forEach((group) => {
			const groupRowId = `${sessionId}-group-${group.id}`
			store.setRow('groups', groupRowId, {
				sessionId,
				originalId: group.id,
				title: group.title || '',
				color: group.color || 'grey',
				collapsed: group.collapsed || false,
				windowId: group.windowId || 0,
			})
		})
	}

	if (session.windows) {
		session.windows.forEach((win) => {
			if (win.id !== undefined) {
				const winRowId = `${sessionId}-win-${win.id}`
				store.setRow('windows', winRowId, {
					sessionId,
					originalId: win.id,
					width: win.width || 0,
					height: win.height || 0,
					left: win.left || 0,
					top: win.top || 0,
				})
			}
		})
	}

	return sessionId
}

/**
 * Parse the raw `sessions:saved` localStorage value into entries.
 */
function parseLegacyEntries(): Array<[string, LegacySavedData]> {
	const raw = localStorage.getItem('sessions:saved')
	if (!raw) return []

	const parsed = JSON.parse(raw) as
		| Array<[string, LegacySavedData]>
		| Record<string, LegacySavedData>

	return Array.isArray(parsed) ? parsed : Object.entries(parsed)
}

/**
 * One-time auto-migration at startup: import any legacy sessions that
 * aren't already in TinyBase. Merges rather than skipping wholesale.
 */
function migrateFromLegacyStorage(): void {
	if (localStorage.getItem(MIGRATION_KEY)) return

	try {
		const entries = parseLegacyEntries()
		if (entries.length === 0) {
			localStorage.setItem(MIGRATION_KEY, 'true')
			return
		}

		const existing = getExistingFingerprints()
		let migrated = 0

		for (const [dateKey, session] of entries) {
			if (!session || !session.tabs) continue
			const fp = sessionFingerprint(session.title || '', session.tabs.length)
			if (existing.has(fp)) continue // already in TinyBase

			if (importLegacySession(dateKey, session)) {
				existing.add(fp) // prevent dupe within same batch
				migrated++
			}
		}

		console.log(`[migration] Migrated ${migrated} legacy sessions to TinyBase`)
		localStorage.setItem(MIGRATION_KEY, 'true')
	} catch (e) {
		console.error('[migration] Failed to migrate legacy sessions:', e)
	}
}

interface LegacySavedData {
	title: string
	description: string
	tabs: Array<{
		stableId?: string
		url?: string
		title?: string
		favIconUrl?: string
		windowId?: number
		groupId?: number
		active?: boolean
		id?: number
	}>
	groups?: Array<{
		id: number
		title?: string
		color: string
		collapsed: boolean
		windowId: number
	}>
	windows?: Array<{
		id?: number
		width?: number
		height?: number
		left?: number
		top?: number
	}>
	displays?: Array<{
		height: number
		left: number
		top: number
		width: number
	}>
}

/**
 * Get the raw store content (for debugging)
 */
export function getStoreContent(): Content {
	return store.getContent()
}
