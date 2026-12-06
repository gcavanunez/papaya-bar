/**
 * Manual data backup — "Download my data" / "Import data".
 *
 * Bundles everything that's *yours* into one JSON file:
 *  - library:  your sessions and their checkpoints
 *  - settings: UI preferences
 *
 * The auth token is deliberately NOT included. Files from before version 3 also held the
 * stores Papaya kept before the library; they're ignored, and only their library is read.
 */
import { OLD_SCHEMA_ERROR } from '@papaya/features/sessions/library/upgrade'
import { exportLibrary, type LibraryBackup } from '@/lib/library/backup'
import { getLibrary, sendCommand } from '@/lib/library/client'

const SETTINGS_KEY = 'chonching-tabs-settings'

export interface BackupFile {
	app: 'papaya-bar'
	version: number
	exportedAt: string
	library: LibraryBackup
	settings: unknown
}

async function getLocal<T>(key: string, fallback: T): Promise<T> {
	try {
		if (typeof chrome !== 'undefined' && chrome.storage?.local) {
			const r = await chrome.storage.local.get(key)
			return (r[key] as T) ?? fallback
		}
	} catch {
		/* ignore */
	}
	return fallback
}

/** Assemble the full backup object. */
export async function buildBackup(): Promise<BackupFile> {
	const [settings, library] = await Promise.all([
		getLocal<unknown>(SETTINGS_KEY, null),
		getLibrary().then(exportLibrary),
	])
	return {
		app: 'papaya-bar',
		version: 3,
		exportedAt: new Date().toISOString(),
		library,
		settings,
	}
}

/** Build the backup and trigger a file download. */
export async function downloadBackup(): Promise<void> {
	const backup = await buildBackup()
	const json = JSON.stringify(backup, null, 2)
	const blob = new Blob([json], { type: 'application/json' })
	const url = URL.createObjectURL(blob)
	const a = document.createElement('a')
	a.href = url
	a.download = `papaya-backup-${new Date().toISOString().slice(0, 10)}.json`
	document.body.appendChild(a)
	a.click()
	a.remove()
	URL.revokeObjectURL(url)
}

export interface BackupStats {
	/** Sessions in the library */
	sessions: number
	checkpoints: number
	bytes: number
}

/** Counts + size for the current data, for the Settings summary line. */
export async function getBackupStats(): Promise<BackupStats> {
	const backup = await buildBackup()
	const bytes = new Blob([JSON.stringify(backup)]).size
	const lib = await getLibrary()
	return {
		sessions: Object.keys(lib.store.getTable('sessions')).length,
		checkpoints: Object.keys(lib.store.getTable('checkpoints')).length,
		bytes,
	}
}

export type ImportMode = 'replace' | 'merge'

export interface ImportSummary {
	sessions: number
	checkpoints: number
}

/**
 * Restore from a backup file.
 * - 'replace' overwrites current data with the backup's, settings too.
 * - 'merge' adds the backup's sessions on top of current (backup wins on
 *   id collisions), keeping everything you already have, and your settings.
 * Caller should confirm with the user first and reload the page afterward.
 */
export async function importBackup(
	file: File,
	mode: ImportMode = 'replace',
): Promise<ImportSummary> {
	const data = JSON.parse(await file.text()) as Partial<BackupFile>
	if (data.app !== 'papaya-bar') {
		throw new Error('That doesn\u2019t look like a Papaya backup file.')
	}
	// The first backups held only the stores Papaya kept before the library
	if (!data.library) throw new Error(OLD_SCHEMA_ERROR)

	// The background worker writes the sessions; it refuses a library it can't open
	const summary = await sendCommand('importLibrary', { source: data.library, mode })
	if (mode === 'replace' && data.settings != null && chrome.storage?.local)
		await chrome.storage.local.set({ [SETTINGS_KEY]: data.settings })
	return summary
}
