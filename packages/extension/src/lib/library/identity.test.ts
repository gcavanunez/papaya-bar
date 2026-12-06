import { describe, expect, it } from 'vitest'
import { defaultBrowserName, ensureIdentity, renameBrowser } from './identity'
import { memoryDevice } from '@papaya/features/sessions/library/state'

const MAC_UA =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
const WINDOWS_UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

const brands = (...names: string[]) => names.map((brand) => ({ brand, version: '142' }))

describe("this browser's name until you give it one", () => {
	it('is the browser and the system it runs on', () => {
		const chrome = brands('Chromium', 'Google Chrome', 'Not_A Brand')
		expect(
			defaultBrowserName({
				userAgent: MAC_UA,
				userAgentData: { brands: chrome, platform: 'macOS' },
			} as never),
		).toBe('Chrome on macOS')
		const edge = brands('Not)A;Brand', 'Microsoft Edge', 'Chromium')
		expect(
			defaultBrowserName({
				userAgent: WINDOWS_UA,
				userAgentData: { brands: edge, platform: 'Windows' },
			} as never),
		).toBe('Microsoft Edge on Windows')
		expect(
			defaultBrowserName({
				userAgent: '',
				userAgentData: { brands: brands('Chromium', 'Not=A?Brand'), platform: 'Linux' },
			} as never),
		).toBe('Chromium on Linux')
	})

	it('falls back to the user agent, and to Chrome', () => {
		expect(defaultBrowserName({ userAgent: MAC_UA })).toBe('Chrome on macOS')
		expect(defaultBrowserName({ userAgent: WINDOWS_UA })).toBe('Chrome on Windows')
		expect(defaultBrowserName({ userAgent: '' })).toBe('Chrome')
	})
})

describe('identity', () => {
	it('is made once: an id that never changes, and a name', async () => {
		const device = memoryDevice()
		await ensureIdentity(device)
		const { browserId, browserName } = device.get()
		expect(browserId).toMatch(/^[0-9a-f-]{36}$/)
		expect(browserName).toBeTruthy()
		await ensureIdentity(device)
		expect(device.get()).toMatchObject({ browserId, browserName })
	})

	it('a rename is trimmed and kept short; an empty one goes back to the default', async () => {
		const device = memoryDevice()
		await ensureIdentity(device)
		const picked = device.get().browserName
		await renameBrowser(device, '  Work laptop  ')
		expect(device.get().browserName).toBe('Work laptop')
		await renameBrowser(device, 'x'.repeat(80))
		expect(device.get().browserName).toHaveLength(60)
		await renameBrowser(device, '   ')
		expect(device.get().browserName).toBe(picked)
	})
})
