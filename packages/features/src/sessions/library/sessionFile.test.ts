import { describe, expect, it } from 'vitest'
import { MAX_FAVICON_CHARS, NO_GROUP } from './model'
import { readSessionFile } from './sessionFile'

describe('a session file', () => {
	it('reads as the content it holds, of the right types', () => {
		const content = readSessionFile({
			title: 'Trip',
			tabs: [
				{ url: 'https://a.com', title: 'A', windowId: 1, groupId: 7, active: true },
				{ url: 'https://b.com', windowId: 1 },
			],
			groups: [{ id: 7, title: 'Flights', color: 'blue', windowId: 1 }],
			windows: [{ id: 1, width: 1200 }],
		})
		expect(content).toEqual({
			tabs: [
				{
					url: 'https://a.com',
					title: 'A',
					favIconUrl: '',
					windowId: 1,
					groupId: 7,
					active: true,
				},
				{
					url: 'https://b.com',
					title: '',
					favIconUrl: '',
					windowId: 1,
					groupId: NO_GROUP,
					active: false,
				},
			],
			groups: [{ id: 7, title: 'Flights', color: 'blue', collapsed: false, windowId: 1 }],
			windows: [{ id: 1, left: undefined, top: undefined, width: 1200, height: undefined }],
		})
	})

	it('ungroups a tab whose group is missing, drops a huge favicon and unused groups', () => {
		const big = `data:image/png;base64,${'A'.repeat(MAX_FAVICON_CHARS)}`
		const content = readSessionFile({
			tabs: [{ url: 'https://a.com', groupId: 3, favIconUrl: big }],
			groups: [{ id: 9, title: 'Empty' }],
		})
		expect(content.tabs[0]).toMatchObject({ groupId: NO_GROUP, favIconUrl: '' })
		expect(content.groups).toEqual([])
	})

	it('refuses a file that holds no tabs', () => {
		expect(() => readSessionFile({ title: 'Nothing' })).toThrow(
			'doesn’t look like a saved session',
		)
	})
})
