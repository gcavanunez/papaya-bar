import { beforeEach, describe, expect, it } from 'vitest'
import type { MergeableContent, MergeableStore } from 'tinybase'
import { installFakeChrome } from '@/test/fakeChrome'
import { sampleV1Store } from '@/test/libraryV1'
import { sampleV2Entries, sampleV2Store, tabsOf } from '@/test/libraryV2'
import { VERSION_KEY_PREFIX } from './blobs'
import { INDEX_KEY, OLD_INDEX_KEY, fromMergeable, parseIndex, INDEX_COPY_PREFIX } from './persist'
import { createLibraryClient } from './client'
import {
	isOneGroup,
	makePreview,
	type SessionContent,
} from '@papaya/features/sessions/library/model'
import { openLibrary } from './runtime'
import { DEVICE_KEY } from './state'
import {
	createLibrary,
	getOpenSessionId,
	getSession,
	getSessionData,
	listCheckpoints,
	listSessions,
	referencedEntries,
	type Library,
} from '@papaya/features/sessions/library/store'
import { UNKNOWN_SCHEMA_ERROR, upgradeLibrary } from '@papaya/features/sessions/library/upgrade'
import libraryErrorCard from '@/components/LibraryError.vue?raw'
import { createLibraryWriter } from './writer'

const settle = async () => {
	for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 5))
}

type Tables = ReturnType<MergeableStore['getTables']>

/** A stashed group's tabs as the session it becomes at schema 4: one window, one group */
function asGroupContent(data: SessionContent, name: string, color: string): SessionContent {
	return {
		tabs: data.tabs.map((tab, i) => ({ ...tab, windowId: 1, groupId: 1, active: i === 0 })),
		groups: [{ id: 1, title: name, color, collapsed: false, windowId: 1 }],
		windows: [{ id: 1 }],
	}
}

/**
 * What an old index's tables should be at schema 4: everything kept; status moved
 * (schema 1); each newest version that is stored becomes its session's content, every
 * other stored version a checkpoint; each stored stashed group a session of its own;
 * nothing points at an entry that is not stored
 */
function expectedTables(old: MergeableStore, entries: Record<string, SessionContent>): Tables {
	const stored = Object.keys(entries)
	const tables = structuredClone(old.getTables())
	const heads = new Set<string>()
	for (const row of Object.values(tables.sessions)) {
		if (row.status !== undefined) {
			row.archivedAt = row.status === 'archived' ? row.updatedAt : 0
			delete row.status
		}
		if (row.kind === 'parked') row.kind = 'normal'
		const head = String(row.headVersionId ?? '')
		delete row.headVersionId
		heads.add(head)
		if (stored.includes(head)) {
			row.contentId = head
		} else {
			row.contentId = ''
			if (head) Object.assign(row, { tabCount: 0, preview: '[]' })
		}
	}
	const checkpoints: Tables[string] = {}
	for (const [id, row] of Object.entries(tables.versions ?? {})) {
		if (!heads.has(id) && stored.includes(id)) checkpoints[id] = row
	}
	delete tables.versions
	if (Object.keys(checkpoints).length) tables.checkpoints = checkpoints
	for (const [id, row] of Object.entries(tables.stashed ?? {})) {
		if (!entries[id]?.tabs.length) continue
		const [name, color] = [String(row.name), String(row.color)]
		const content = asGroupContent(entries[id], name, color)
		tables.sessions[id] = {
			name,
			description: `Was a stashed group in ${tables.sessions[String(row.sessionId)].name}`,
			color,
			kind: 'normal',
			archivedAt: 0,
			createdAt: row.createdAt,
			updatedAt: row.createdAt,
			lastOpenedAt: 0,
			contentId: id,
			tabCount: content.tabs.length,
			preview: makePreview(content),
			origin: 'stashed-group',
			originId: id,
		}
	}
	delete tables.stashed
	return tables
}

/** A library holding what an old mergeable index held, as the worker converts it */
const libraryFrom = (content: MergeableContent, entries: Record<string, SessionContent> = {}) => {
	const lib = createLibrary()
	lib.store.setContent(fromMergeable(structuredClone(content))!)
	void lib.blobs.set(entries)
	return lib
}

/** An old index's content as a plain stored index */
function plainIndex(old: MergeableStore, epoch = 'e1', revision = 7) {
	const [tables, values] = fromMergeable(old.getMergeableContent())!
	return { epoch, revision, tables, values }
}

/** The tables of the plain index the worker stored */
const storedTables = () => parseIndex(fake.storage.get(INDEX_KEY))?.content[0]

/** The device state as stored, with the id and name this browser got when the library opened */
const withIdentity = (state: object) => ({
	...state,
	browserId: expect.any(String),
	browserName: expect.any(String),
})

/** Entries stored as the extension stores them */
function storeEntries(entries: Record<string, SessionContent>) {
	for (const [id, data] of Object.entries(entries))
		fake.storage.set(VERSION_KEY_PREFIX + id, JSON.stringify(data))
}

const V1_ENTRIES = {
	w1: tabsOf('https://jira.com'),
	w0: tabsOf('https://old-jira.com'),
	s1: tabsOf('https://saved.com'),
	'stash-1': tabsOf('https://docs.com'),
}

let fake: ReturnType<typeof installFakeChrome>
beforeEach(() => {
	fake = installFakeChrome()
})

describe('upgrading a schema 1 library', () => {
	it('loads a stored v1 index and upgrades it through both links with nothing lost', async () => {
		const v1 = sampleV1Store()
		const stored = structuredClone(v1.getMergeableContent())
		fake.storage.set(OLD_INDEX_KEY, structuredClone(stored))
		storeEntries(V1_ENTRIES)

		const { lib } = await openLibrary()
		const expected = expectedTables(v1, V1_ENTRIES)
		expect(lib.store.getTables()).toEqual(expected)
		expect(lib.store.getValues()).toEqual({ schemaVersion: 4, migratedAt: 90 })
		expect(getOpenSessionId(lib)).toBe('ctx-work')
		expect(
			listSessions(lib)
				.map((s) => [s.id, s.status, s.kind])
				.sort(),
		).toEqual([
			['ctx-trip', 'archived', 'normal'],
			['ctx-work', 'open', 'normal'],
			['home', 'closed', 'home'],
			['parked', 'closed', 'normal'],
			['saved-a', 'closed', 'normal'],
			['stash-1', 'closed', 'normal'],
		])
		expect(getSession(lib, 'ctx-trip')?.archivedAt).toBe(250)
		expect(getSession(lib, 'ctx-work')?.contentId).toBe('w1')
		expect(listCheckpoints(lib, 'ctx-work').map((c) => [c.id, c.reason])).toEqual([
			['w0', 'manual'],
		])
		expect((await getSessionData(lib, 'saved-a'))?.tabs[0].url).toBe('https://saved.com')

		await settle()
		// Stored as a plain index; the old one stays as it was, and the device state is stored
		expect(storedTables()).toEqual(expected)
		expect(fake.storage.get(OLD_INDEX_KEY)).toEqual(stored)
		expect(fake.storage.get(DEVICE_KEY)).toEqual(
			withIdentity({ openSessionId: 'ctx-work', adoptLive: true }),
		)
		// What is stored now opens the same way in the next page
		const { lib: later } = await openLibrary()
		expect(later.store.getTables()).toEqual(expected)
		expect(getOpenSessionId(later)).toBe('ctx-work')
		expect(fake.storage.get(OLD_INDEX_KEY)).toEqual(stored)
	})

	it('a page and the worker opening at once agree', async () => {
		const v1 = sampleV1Store()
		fake.storage.set(OLD_INDEX_KEY, structuredClone(v1.getMergeableContent()))
		storeEntries(V1_ENTRIES)
		const writer = createLibraryWriter()
		chrome.runtime.onMessage.addListener(writer.onMessage)
		// The page waits for the worker to open (and upgrade) before it reads
		const [panel, worker] = await Promise.all([
			createLibraryClient().getLibrary(),
			writer.library(),
		])
		await settle()
		const expected = expectedTables(v1, V1_ENTRIES)
		for (const lib of [panel, worker]) {
			expect(lib.store.getTables()).toEqual(expected)
			// The page's fresh store has default values, but the stored ones win
			expect(lib.store.getValues()).toEqual({ schemaVersion: 4, migratedAt: 90 })
			expect(getOpenSessionId(lib)).toBe('ctx-work')
		}
		const { lib: later } = await openLibrary()
		expect(later.store.getTables()).toEqual(expected)
	})

	it('changes nothing when run again', async () => {
		const lib = libraryFrom(sampleV1Store().getMergeableContent(), V1_ENTRIES)
		await upgradeLibrary(lib)
		const once = structuredClone(lib.store.getContent())
		await upgradeLibrary(lib)
		expect(lib.store.getContent()).toEqual(once)
		// Even the links themselves, if the version were somehow behind again
		const tables = lib.store.getTables()
		lib.store.setValue('schemaVersion', 1)
		await upgradeLibrary(lib)
		expect(lib.store.getTables()).toEqual(tables)
		expect(lib.store.getValue('schemaVersion')).toBe(4)
	})

	it('two copies upgraded apart, at different times, come out the same', async () => {
		const v1 = sampleV1Store()
		const content = v1.getMergeableContent()
		const a = libraryFrom(content, V1_ENTRIES)
		const b = libraryFrom(content, V1_ENTRIES)
		await upgradeLibrary(a)
		await new Promise((resolve) => setTimeout(resolve, 5))
		await upgradeLibrary(b)
		for (const lib of [a, b]) {
			expect(lib.store.getTables()).toEqual(expectedTables(v1, V1_ENTRIES))
			expect(lib.store.getValues()).toEqual({ schemaVersion: 4, migratedAt: 90 })
			expect(getOpenSessionId(lib)).toBe('ctx-work')
		}
	})

	it("keeps the device's own open session", async () => {
		const lib = libraryFrom(sampleV1Store().getMergeableContent())
		await lib.device.set({ openSessionId: 'saved-a' })
		await upgradeLibrary(lib)
		expect(getOpenSessionId(lib)).toBe('saved-a')
	})

	it('keeps a copy before changing anything, and changes nothing if it cannot', async () => {
		const lib = libraryFrom(sampleV1Store().getMergeableContent())
		const before = structuredClone(lib.store.getContent())
		const failing = () => Promise.reject(new Error('disk full'))
		await expect(upgradeLibrary(lib, { keepCopy: failing })).rejects.toThrow('disk full')
		expect(lib.store.getContent()).toEqual(before)
		expect(getOpenSessionId(lib)).toBe('')

		const order: string[] = []
		lib.store.addValuesListener(() => order.push('changed'))
		await upgradeLibrary(lib, { keepCopy: async () => void order.push('copied') })
		expect(order[0]).toBe('copied')
	})

	it('keeps a plain index as it was before upgrading it, never overwriting that copy', async () => {
		const plain = plainIndex(sampleV2Store())
		fake.storage.set(INDEX_KEY, structuredClone(plain))
		storeEntries(sampleV2Entries())
		await openLibrary()
		expect(fake.storage.get(INDEX_COPY_PREFIX + 2)).toEqual(plain)
		// Upgraded in place: the same index, one revision on
		expect(fake.storage.get(INDEX_KEY)).toMatchObject({ epoch: 'e1', revision: 8 })
		expect(parseIndex(fake.storage.get(INDEX_KEY))?.content[1].schemaVersion).toBe(4)

		fake = installFakeChrome()
		fake.storage.set(INDEX_COPY_PREFIX + 2, 'the first copy')
		fake.storage.set(INDEX_KEY, structuredClone(plain))
		await openLibrary()
		expect(fake.storage.get(INDEX_COPY_PREFIX + 2)).toBe('the first copy')
	})

	it('leaves an empty library alone, but gives this browser its id and name', async () => {
		const { lib: empty } = await openLibrary()
		expect(empty.store.getValues()).toEqual({ schemaVersion: 0, migratedAt: 0 })
		expect(fake.storage.has(INDEX_KEY)).toBe(false)
		expect([...fake.storage.keys()].filter((k) => k.startsWith(INDEX_COPY_PREFIX))).toEqual([])
		expect(fake.storage.get(DEVICE_KEY)).toEqual(
			withIdentity({ openSessionId: '', adoptLive: false }),
		)
	})
})

describe('upgrading a schema 2 library', () => {
	const V2_STORED = Object.keys(sampleV2Entries())

	it('loads a stored v2 index: newest versions become contents, the rest checkpoints', async () => {
		const v2 = sampleV2Store()
		const stored = structuredClone(v2.getMergeableContent())
		fake.storage.set(OLD_INDEX_KEY, structuredClone(stored))
		fake.storage.set(DEVICE_KEY, { openSessionId: 'work' })
		storeEntries(sampleV2Entries())

		const { lib } = await openLibrary()
		const expected = expectedTables(v2, sampleV2Entries())
		expect(lib.store.getTables()).toEqual(expected)
		expect(lib.store.getValues()).toEqual({ schemaVersion: 4, migratedAt: 90 })
		expect(getSession(lib, 'work')).toMatchObject({ contentId: 'w2', tabCount: 2 })
		expect(listCheckpoints(lib, 'work').map((c) => [c.id, c.reason, c.createdAt])).toEqual([
			['w1', 'manual', 150],
			['w0', 'migrated', 120],
		])
		expect(getSession(lib, 'trip')).toMatchObject({ contentId: 't1', archivedAt: 250 })
		expect(listCheckpoints(lib, 'trip')).toEqual([])
		// Its newest version was never stored: no content, rather than one that points at nothing
		expect(getSession(lib, 'lost')).toMatchObject({ contentId: '', tabCount: 0, preview: '[]' })
		expect(listCheckpoints(lib, 'lost').map((c) => c.id)).toEqual(['l0'])
		expect(getSession(lib, 'home')).toMatchObject({ contentId: '', description: 'notes' })
		// Every entry has one owner, and every owner's entry is stored
		const owned = [...referencedEntries(lib)].sort()
		expect(owned).toEqual([...V2_STORED].sort())

		await settle()
		expect(fake.storage.get(DEVICE_KEY)).toEqual(
			withIdentity({ openSessionId: 'work', adoptLive: true }),
		)
		expect(storedTables()).toEqual(expected)
		expect(fake.storage.get(OLD_INDEX_KEY)).toEqual(stored)
		// Nothing was deleted
		for (const id of V2_STORED) expect(fake.storage.has(VERSION_KEY_PREFIX + id)).toBe(true)

		// Opening again finds it upgraded and writes nothing
		const before = structuredClone(fake.storage.get(INDEX_KEY))
		const { lib: later } = await openLibrary()
		await settle()
		expect(later.store.getTables()).toEqual(expected)
		expect(fake.storage.get(INDEX_KEY)).toEqual(before)
	})

	it('changes nothing when run again, even from schema 2 again', async () => {
		const lib = libraryFrom(sampleV2Store().getMergeableContent(), sampleV2Entries())
		await upgradeLibrary(lib)
		const once = structuredClone(lib.store.getContent())
		await upgradeLibrary(lib)
		expect(lib.store.getContent()).toEqual(once)
		const tables = lib.store.getTables()
		lib.store.setValue('schemaVersion', 2)
		await upgradeLibrary(lib)
		expect(lib.store.getTables()).toEqual(tables)
		expect(lib.store.getValue('schemaVersion')).toBe(4)
	})

	it('keeps a content written since, making the old newest version a checkpoint', async () => {
		const lib = libraryFrom(sampleV2Store().getMergeableContent(), {
			...sampleV2Entries(),
			fresh: tabsOf('https://fresh.com'),
		})
		lib.store.setCell('sessions', 'work', 'contentId', 'fresh')
		await upgradeLibrary(lib)
		expect(getSession(lib, 'work')?.contentId).toBe('fresh')
		expect(listCheckpoints(lib, 'work').map((c) => c.id)).toEqual(['w2', 'w1', 'w0'])
	})

	it('two copies upgraded apart, at different times, come out the same', async () => {
		const v2 = sampleV2Store()
		const a = libraryFrom(v2.getMergeableContent(), sampleV2Entries())
		const b = libraryFrom(v2.getMergeableContent(), sampleV2Entries())
		await upgradeLibrary(a)
		await new Promise((resolve) => setTimeout(resolve, 5))
		await upgradeLibrary(b)
		for (const lib of [a, b] as Library[]) {
			expect(lib.store.getTables()).toEqual(expectedTables(v2, sampleV2Entries()))
		}
	})

	it('refuses an index at a version it does not know, in plain words, changing nothing', async () => {
		for (const [form, schemaVersion] of ['mergeable', 'plain'].flatMap((f) =>
			[99, 2.5, -1].map((v) => [f, v] as const),
		)) {
			fake = installFakeChrome()
			const v2 = sampleV2Store()
			v2.setValue('schemaVersion', schemaVersion)
			const [key, stored] =
				form === 'mergeable'
					? [OLD_INDEX_KEY, structuredClone(v2.getMergeableContent())]
					: [INDEX_KEY, plainIndex(v2)]
			fake.storage.set(key, structuredClone(stored))
			fake.storage.set(DEVICE_KEY, { openSessionId: 'work' })
			storeEntries(sampleV2Entries())
			const keys = [...fake.storage.keys()].sort()

			await expect(openLibrary()).rejects.toThrow(UNKNOWN_SCHEMA_ERROR)
			// What a page shows as the reason
			chrome.runtime.onMessage.addListener(createLibraryWriter().onMessage)
			await expect(createLibraryClient().getLibrary()).rejects.toThrow(UNKNOWN_SCHEMA_ERROR)
			await settle()
			expect(fake.storage.get(key)).toEqual(stored)
			expect(fake.storage.get(DEVICE_KEY)).toEqual({ openSessionId: 'work' })
			expect([...fake.storage.keys()].sort()).toEqual(keys)
		}
		expect(UNKNOWN_SCHEMA_ERROR).toMatch(/newer version of Papaya/)
	})

	it('the could-not-open card says once that nothing was changed', () => {
		const said = (text: string) => text.match(/nothing was changed/gi)?.length ?? 0
		expect(said(libraryErrorCard)).toBe(1)
		expect(said(UNKNOWN_SCHEMA_ERROR)).toBe(0)
	})

	it('a failed upgrade leaves what is stored untouched', async () => {
		const v2 = sampleV2Store()
		fake.storage.set(OLD_INDEX_KEY, structuredClone(v2.getMergeableContent()))
		storeEntries(sampleV2Entries())
		const getKeys = fake.chrome.storage.local.getKeys
		fake.chrome.storage.local.getKeys = () => Promise.reject(new Error('storage is busy'))
		await expect(openLibrary()).rejects.toThrow('storage is busy')
		await settle()
		expect(fake.storage.get(OLD_INDEX_KEY)).toEqual(v2.getMergeableContent())
		expect(fake.storage.has(INDEX_KEY)).toBe(false)
		fake.chrome.storage.local.getKeys = getKeys
		const { lib } = await openLibrary()
		expect(lib.store.getValue('schemaVersion')).toBe(4)
	})
})

describe('upgrading a schema 3 library', () => {
	const tab = (url: string) => ({
		url,
		title: url,
		favIconUrl: '',
		windowId: 0,
		groupId: -1,
		active: false,
	})

	/** Work, open, with three stashed groups: Docs (two tabs), Lost (its entry missing), Empty */
	async function schema3() {
		const lib = createLibrary()
		lib.store.setRow('sessions', 'work', { name: 'Work', contentId: '' })
		lib.store.setRow('stashed', 'stash-docs', {
			sessionId: 'work',
			name: 'Docs',
			color: 'blue',
			tabCount: 2,
			preview: '[]',
			createdAt: 160,
		})
		lib.store.setRow('stashed', 'stash-lost', {
			sessionId: 'work',
			name: 'Lost',
			createdAt: 170,
		})
		lib.store.setRow('stashed', 'stash-empty', { sessionId: 'gone', name: '', createdAt: 180 })
		lib.store.setValues({ schemaVersion: 3, migratedAt: 90 })
		await lib.blobs.set({
			'stash-docs': {
				tabs: [tab('https://a.com'), tab('https://b.com')],
				groups: [],
				windows: [],
			},
			'stash-empty': { tabs: [], groups: [], windows: [] },
		})
		await lib.device.set({ openSessionId: 'work' })
		return lib
	}

	it('each stashed group becomes a closed session whose content is that one group', async () => {
		const lib = await schema3()
		await upgradeLibrary(lib)
		expect(lib.store.getValue('schemaVersion')).toBe(4)
		expect(lib.store.getTable('stashed')).toEqual({})
		expect(getSession(lib, 'stash-docs')).toMatchObject({
			name: 'Docs',
			color: 'blue',
			description: 'Was a stashed group in Work',
			status: 'closed',
			createdAt: 160,
			contentId: 'stash-docs',
			tabCount: 2,
			origin: 'stashed-group',
		})
		const content = (await getSessionData(lib, 'stash-docs'))!
		expect(isOneGroup(content)).toBe(true)
		expect(content.groups[0]).toMatchObject({ title: 'Docs', color: 'blue' })
		expect(content.tabs.map((t) => t.url)).toEqual(['https://a.com', 'https://b.com'])
		// A stash whose tabs were never stored, or held none, is dropped
		expect(getSession(lib, 'stash-lost')).toBeNull()
		expect(getSession(lib, 'stash-empty')).toBeNull()
		// The open session stays open
		expect(getOpenSessionId(lib)).toBe('work')
	})

	it('changes nothing when run again, and keeps a session already made from a stash', async () => {
		const lib = await schema3()
		await upgradeLibrary(lib)
		lib.store.setCell('sessions', 'stash-docs', 'name', 'Renamed')
		const once = structuredClone(lib.store.getTables())
		lib.store.setRow('stashed', 'stash-docs', {
			sessionId: 'work',
			name: 'Docs',
			createdAt: 160,
		})
		lib.store.setValue('schemaVersion', 3)
		await upgradeLibrary(lib)
		expect(lib.store.getTables()).toEqual(once)
		expect(getSession(lib, 'stash-docs')?.name).toBe('Renamed')
	})

	it('two copies upgraded apart, at different times, come out the same', async () => {
		const a = await schema3()
		const b = createLibrary()
		b.store.setContent(structuredClone(a.store.getContent()))
		await b.blobs.set(Object.fromEntries(await a.blobs.getMany(await a.blobs.ids())))
		await upgradeLibrary(a)
		await new Promise((resolve) => setTimeout(resolve, 5))
		await upgradeLibrary(b)
		expect(a.store.getTables()).toEqual(b.store.getTables())
		expect(Object.keys(a.store.getTable('sessions')).sort()).toEqual(['stash-docs', 'work'])
	})
})
