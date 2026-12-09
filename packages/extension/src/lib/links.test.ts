import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeChrome } from '@/test/fakeChrome'
import { copyActiveTabLink, formatLink } from './links'
import { SETTINGS_KEY, readSettings } from './settings'

let fake: ReturnType<typeof installFakeChrome>
let sent: unknown[]

beforeEach(() => {
	fake = installFakeChrome()
	sent = []
	const tabs = fake.chrome.tabs as unknown as Record<string, unknown>
	tabs.query = async () => [{ id: 7, title: 'Example [docs]', url: 'https://example.com/' }]
	tabs.sendMessage = vi.fn(async (_id: number, message: unknown) => void sent.push(message))
})

const copied = () => sent.map((m) => (m as { textToCopy: string }).textToCopy)

describe('the copy-link shortcut', () => {
	it('copies the title and URL on separate lines while Markdown is off', async () => {
		await copyActiveTabLink()
		expect(copied()).toEqual(['Example [docs]\nhttps://example.com/'])
		expect(sent[0]).toMatchObject({ message: 'copyText' })
	})

	it('copies Markdown when the setting says so, read on each press', async () => {
		fake.storage.set(SETTINGS_KEY, { copyLinksInMarkdownFormat: true })
		await copyActiveTabLink()
		fake.storage.set(SETTINGS_KEY, { copyLinksInMarkdownFormat: false })
		await copyActiveTabLink()
		expect(copied()).toEqual([
			'[Example \\[docs\\]](https://example.com/)',
			'Example [docs]\nhttps://example.com/',
		])
	})

	it('copies nothing, quietly, from a page without Papaya (chrome://)', async () => {
		const tabs = fake.chrome.tabs as unknown as Record<string, unknown>
		tabs.sendMessage = vi.fn(async () => {
			throw new Error('Could not establish connection. Receiving end does not exist.')
		})
		await expect(copyActiveTabLink()).resolves.toBeUndefined()
	})
})

describe('settings', () => {
	it('are the defaults where nothing, or nothing sensible, is stored', async () => {
		expect(await readSettings()).toEqual({ copyLinksInMarkdownFormat: false })
		fake.storage.set(SETTINGS_KEY, 'nonsense')
		expect(await readSettings()).toEqual({ copyLinksInMarkdownFormat: false })
	})

	it('format a link without a title as its URL alone, in Markdown', () => {
		expect(formatLink({ title: '', url: 'https://example.com/' }, true)).toBe(
			'https://example.com/',
		)
	})
})
