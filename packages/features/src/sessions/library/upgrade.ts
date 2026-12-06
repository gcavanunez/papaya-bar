/**
 * The library index's schema, and upgrading a stored index to the current one, one link
 * per version, when the library opens and when a backup is imported.
 *
 * Schema 4 is where this starts: an index from before it is refused rather than upgraded
 * (Papaya upgraded those up to December 2026). Each later schema adds a link here.
 *
 * Only the background worker upgrades, but it may be stopped halfway and run the chain
 * again, so every link must be idempotent and deterministic: it only reads the index (and
 * what is stored for this device) and writes the same result every time.
 */
import type { Library } from './store'

export const LIBRARY_SCHEMA_VERSION = 4
/** The oldest schema this build opens */
export const OLDEST_SCHEMA_VERSION = 4

/** Each link takes the index from its version to the next, and records that it did */
const LINKS: Record<number, (lib: Library) => Promise<void>> = {}

export interface UpgradeOptions {
	/** Runs once before the first change; if it fails, nothing is changed */
	keepCopy?: () => Promise<void>
}

/**
 * Why an index this build does not know is left as it is. The could-not-open card it is
 * shown in already says that nothing was changed.
 */
export const UNKNOWN_SCHEMA_ERROR =
	'These sessions were saved by a newer version of Papaya, and this version cannot open them. Update Papaya to open them.'

/** Why an index from before schema 4 is left as it is */
export const OLD_SCHEMA_ERROR =
	'These sessions were saved by a version of Papaya from before December 2026, and this version can no longer open them.'

/**
 * Bring the index up to LIBRARY_SCHEMA_VERSION. An index this build has no way up from
 * (older than schema 4, or saved by a newer build) is refused before anything changes.
 */
export async function upgradeLibrary(lib: Library, options: UpgradeOptions = {}): Promise<void> {
	const version = Number(lib.store.getValue('schemaVersion')) || 0
	if (version === LIBRARY_SCHEMA_VERSION) return
	// Nothing in it, as in a backup of nothing
	if (version === 0 && !lib.store.hasTable('sessions')) return
	if (version < OLDEST_SCHEMA_VERSION) throw new Error(OLD_SCHEMA_ERROR)
	if (version > LIBRARY_SCHEMA_VERSION) throw new Error(UNKNOWN_SCHEMA_ERROR)
	for (let v = version; v < LIBRARY_SCHEMA_VERSION; v++) {
		if (typeof LINKS[v] !== 'function') throw new Error(UNKNOWN_SCHEMA_ERROR)
	}
	await options.keepCopy?.()
	for (let v = version; v < LIBRARY_SCHEMA_VERSION; v++) await LINKS[v](lib)
}
