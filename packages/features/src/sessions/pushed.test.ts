import { beforeEach, describe, expect, it } from 'vitest'
import type { SessionContent } from './library/model'
import {
	getCheckpointData,
	getSession,
	getSessionData,
	listCheckpoints,
	listSessions,
} from './library/store'
import { UNKNOWN_SCHEMA_ERROR } from './library/upgrade'
import type { PushInfo } from '@papaya/protocol/promise'
import { forgetReadPushes, openPushedLibrary } from './pushed'

const content = (...urls: string[]): SessionContent => ({
	tabs: urls.map((url) => ({
		url,
		title: url,
		favIconUrl: '',
		windowId: 1,
		groupId: -1,
		active: false,
	})),
	groups: [],
	windows: [{ id: 1 }],
})

const push: PushInfo = {
	id: 'psh_2',
	browserId: 'b-mac',
	seq: 2,
	parent: 'psh_1',
	at: '2026-12-02T15:00:00.000Z',
	name: 'MacBook',
	epoch: 'e',
	revision: 9,
	schemaVersion: 4,
	openSessionId: 'trip',
	sessions: 2,
	tabs: 3,
	bytes: 100,
}

function fakeServer(schemaVersion = 4) {
	const entries: Record<string, SessionContent> = {
		'c-trip': content('https://flights.example', 'https://hotel.example'),
		'c-home': content('https://news.example'),
		'k-trip': content('https://flights.example'),
	}
	const asked: string[][] = []
	const reads: string[] = []
	return {
		asked,
		reads,
		api: {
			read: async (id: string) => {
				expect(id).toBe('psh_2')
				reads.push(id)
				return {
					push,
					index: {
						tables: {
							sessions: {
								trip: {
									name: 'Trip',
									contentId: 'c-trip',
									tabCount: 2,
									updatedAt: 5,
								},
								home: {
									name: 'Home',
									kind: 'home',
									contentId: 'c-home',
									tabCount: 1,
								},
							},
							checkpoints: {
								'k-trip': {
									sessionId: 'trip',
									createdAt: 3,
									reason: 'switch',
									tabCount: 1,
								},
							},
						},
						values: { schemaVersion },
					},
				}
			},
			readEntries: async (ids: ReadonlyArray<string>) => {
				asked.push([...ids])
				return {
					entries: Object.fromEntries(
						ids.filter((id) => id in entries).map((id) => [id, entries[id]]),
					),
					missing: ids.filter((id) => !(id in entries)),
				}
			},
		},
	}
}

describe("another browser's library, as it pushed it", () => {
	beforeEach(() => forgetReadPushes())

	it('lists its sessions, open as that browser had them', async () => {
		const { api } = fakeServer()
		const { lib, push: pushed } = await openPushedLibrary(api, 'psh_2')
		expect(pushed.name).toBe('MacBook')
		expect(listSessions(lib).map((s) => [s.id, s.name, s.status])).toEqual([
			['trip', 'Trip', 'open'],
			['home', 'Home', 'closed'],
		])
		expect(getSession(lib, 'trip')).toMatchObject({ tabCount: 2, color: 'grey' })
		expect(listCheckpoints(lib, 'trip').map((c) => [c.id, c.reason])).toEqual([
			['k-trip', 'switch'],
		])
	})

	it('reads saved tabs from the server once, when they are wanted', async () => {
		const server = fakeServer()
		const { lib } = await openPushedLibrary(server.api, 'psh_2')
		expect(server.asked).toEqual([])
		expect((await getSessionData(lib, 'trip'))?.tabs.map((t) => t.url)).toEqual([
			'https://flights.example',
			'https://hotel.example',
		])
		await getSessionData(lib, 'trip')
		expect(server.asked).toEqual([['c-trip']])
		expect((await getCheckpointData(lib, 'k-trip'))?.tabs).toHaveLength(1)
		expect(server.asked).toEqual([['c-trip'], ['k-trip']])
	})

	it('opens a push read before at once, without asking the server again', async () => {
		const server = fakeServer()
		const first = await openPushedLibrary(server.api, 'psh_2')
		first.lib.store.setCell('sessions', 'trip', 'name', 'Changed live')
		const again = await openPushedLibrary(server.api, 'psh_2')
		expect(server.reads).toEqual(['psh_2'])
		// Each opens a library of its own: what changed in one isn't in the other
		expect(getSession(again.lib, 'trip')?.name).toBe('Trip')
		forgetReadPushes()
		await openPushedLibrary(server.api, 'psh_2')
		expect(server.reads).toEqual(['psh_2', 'psh_2'])
	})

	it('is refused when a newer Papaya pushed it', async () => {
		const { api } = fakeServer(5)
		await expect(openPushedLibrary(api, 'psh_2')).rejects.toThrow(UNKNOWN_SCHEMA_ERROR)
	})

	it('cannot be changed', async () => {
		const { api } = fakeServer()
		const { lib } = await openPushedLibrary(api, 'psh_2')
		await expect(lib.blobs.set({ x: content() })).rejects.toThrow(/can't be changed/)
		await expect(lib.blobs.delete(['c-trip'])).rejects.toThrow(/can't be changed/)
		await expect(lib.dropEntries(['c-trip'])).rejects.toThrow(/can't be changed/)
	})
})
