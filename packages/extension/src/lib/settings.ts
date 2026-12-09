/**
 * Papaya's preferences (Settings › General), in chrome.storage.local. Pages keep them in
 * useSettings; the background worker reads them here when a shortcut needs one.
 */

export const SETTINGS_KEY = 'chonching-tabs-settings'

export interface Settings {
	/** Copy links as `[Title](url)`, rather than the title and URL on separate lines */
	copyLinksInMarkdownFormat: boolean
}

export const DEFAULT_SETTINGS: Settings = {
	copyLinksInMarkdownFormat: false,
}

/** The settings as stored, over the defaults */
export async function readSettings(): Promise<Settings> {
	const stored: unknown = (await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY]
	return { ...DEFAULT_SETTINGS, ...(stored && typeof stored === 'object' ? stored : {}) }
}
