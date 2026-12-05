/**
 * This browser, as your other browsers will know it once they push and look: an id made
 * once, and a name you can change. Both live in the device state, which is never part
 * of the library itself.
 */
import type { DeviceState, StateStore } from '@papaya/features/sessions/library/state'

interface Brand {
	brand: string
}
interface UserAgentData {
	brands?: Brand[]
	platform?: string
}

/** The browser's own name, from the brands it reports: Chrome, Brave, Microsoft Edge… */
function browserKind(brands: Brand[] = []): string {
	const names = brands.map((b) => b.brand)
	const own = names.find((name) => !/not.?a.?brand|^chromium$/i.test(name))
	if (own) return own.replace(/^Google /, '')
	return names.some((name) => /^chromium$/i.test(name)) ? 'Chromium' : 'Chrome'
}

function platformOf(userAgent = ''): string {
	if (/CrOS/.test(userAgent)) return 'ChromeOS'
	if (/Mac OS X|Macintosh/.test(userAgent)) return 'macOS'
	if (/Windows/.test(userAgent)) return 'Windows'
	if (/Android/.test(userAgent)) return 'Android'
	if (/Linux/.test(userAgent)) return 'Linux'
	return ''
}

/** A name for this browser until you give it one: "Chrome on macOS" */
export function defaultBrowserName(nav: Pick<Navigator, 'userAgent'> = navigator): string {
	const data = (nav as { userAgentData?: UserAgentData }).userAgentData
	const kind = browserKind(data?.brands)
	const platform = data?.platform || platformOf(nav.userAgent)
	return platform ? `${kind} on ${platform}` : kind
}

/** Give this browser its id and a name, the first time the library opens here */
export async function ensureIdentity(device: StateStore<DeviceState>): Promise<void> {
	const { browserId, browserName } = await device.read()
	if (browserId && browserName) return
	await device.set({
		browserId: browserId || crypto.randomUUID(),
		browserName: browserName || defaultBrowserName(),
	})
}

/** Rename this browser; an empty name goes back to the default */
export function renameBrowser(device: StateStore<DeviceState>, name: string): Promise<void> {
	const trimmed = name.trim().slice(0, 60)
	return device.set({ browserName: trimmed || defaultBrowserName() })
}
