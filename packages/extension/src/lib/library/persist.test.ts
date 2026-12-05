import { createMergeableStore } from 'tinybase'
import { beforeEach, describe, expect, it } from 'vitest'
import { installFakeChrome } from '@/test/fakeChrome'
import {
	INDEX_KEY,
	followLibraryIndex,
	fromMergeable,
	parseIndex,
	readIndex,
	writeIndex,
} from './persist'
import {
	createLibrary,
	createSession,
	deleteSession,
	listSessions,
	updateSession,
} from '@papaya/features/sessions/library/store'

const settle = async () => {
	for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 5))
}

const names = (lib: ReturnType<typeof createLibrary>) =>
	listSessions(lib)
		.map((s) => s.name)
		.sort()

/** A page's copy, following what is stored */
async function openPage() {
	const lib = createLibrary()
	const index = await followLibraryIndex(lib.store)
	return { lib, index, names: () => names(lib) }
}

let fake: ReturnType<typeof installFakeChrome>
beforeEach(() => {
	fake = installFakeChrome()
})

describe('the stored index', () => {
	it('is plain JSON: tables, values, its epoch and revision', async () => {
		const lib = createLibrary()
		const id = await createSession(lib, { name: 'Taxes' })
		await writeIndex(lib.store, 'e1', 1)
		const stored = fake.storage.get(INDEX_KEY) as Record<string, unknown>
		expect(Object.keys(stored).sort()).toEqual(['epoch', 'revision', 'tables', 'values'])
		expect(stored).toMatchObject({ epoch: 'e1', revision: 1 })
		expect(
			(stored.tables as Record<string, Record<string, unknown>>).sessions[id],
		).toMatchObject({ name: 'Taxes' })
		expect((await readIndex())?.content).toEqual(lib.store.getContent())
	})

	it('keeps nothing of a deleted session', async () => {
		const lib = createLibrary()
		const keep = await createSession(lib, { name: 'Keep' })
		const gone = await createSession(lib, { name: 'Gone' })
		await deleteSession(lib, gone)
		await writeIndex(lib.store, 'e1', 1)
		expect(JSON.stringify(fake.storage.get(INDEX_KEY))).not.toContain(gone)
		const later = await openPage()
		expect(listSessions(later.lib).map((s) => s.id)).toEqual([keep])
	})

	it('anything else is not an index', () => {
		expect(parseIndex(undefined)).toBeUndefined()
		expect(parseIndex([[{}, '', 0], [{}, '', 0], 1])).toBeUndefined()
		expect(parseIndex({ epoch: 'e1', tables: {}, values: {} })).toBeUndefined()
		expect(parseIndex({ epoch: 'e1', revision: 2, tables: {}, values: {} })).toEqual({
			epoch: 'e1',
			revision: 2,
			content: [{}, {}],
		})
	})

	it("says why it couldn't be stored", async () => {
		const lib = createLibrary()
		chrome.storage.local.set = () => Promise.reject(new Error('QUOTA_BYTES quota exceeded'))
		await expect(writeIndex(lib.store, 'e1', 1)).rejects.toThrow(
			/could not save your sessions \(QUOTA_BYTES quota exceeded\)/,
		)
	})
})

describe("a page's copy", () => {
	it('loads what is stored, then takes each later write', async () => {
		const worker = createLibrary()
		const id = await createSession(worker, { name: 'Trip' })
		await writeIndex(worker.store, 'e1', 1)
		const page = await openPage()
		expect(page.names()).toEqual(['Trip'])

		updateSession(worker, id, { name: 'Trip to Lisbon' })
		await writeIndex(worker.store, 'e1', 2)
		await settle()
		expect(page.names()).toEqual(['Trip to Lisbon'])

		await deleteSession(worker, id)
		await writeIndex(worker.store, 'e1', 3)
		await settle()
		expect(page.names()).toEqual([])
	})

	it('never goes back to an older revision, heard late or pulled', async () => {
		const worker = createLibrary()
		await createSession(worker, { name: 'First' })
		await writeIndex(worker.store, 'e1', 1)
		const older = structuredClone(fake.storage.get(INDEX_KEY))
		await createSession(worker, { name: 'Second' })
		await writeIndex(worker.store, 'e1', 2)
		const page = await openPage()
		expect(page.names()).toEqual(['First', 'Second'])

		await chrome.storage.local.set({ [INDEX_KEY]: older })
		await settle()
		expect(page.names()).toEqual(['First', 'Second'])
		await page.index.pull()
		expect(page.names()).toEqual(['First', 'Second'])
	})

	it('takes an index started afresh, whatever its revision', async () => {
		const worker = createLibrary()
		await createSession(worker, { name: 'Old' })
		await writeIndex(worker.store, 'e1', 5)
		const page = await openPage()

		const fresh = createLibrary()
		await createSession(fresh, { name: 'New' })
		await writeIndex(fresh.store, 'e2', 1)
		await settle()
		expect(page.names()).toEqual(['New'])
	})

	it('stops following when stopped', async () => {
		const worker = createLibrary()
		const page = await openPage()
		page.index.stop()
		await createSession(worker, { name: 'Unseen' })
		await writeIndex(worker.store, 'e1', 1)
		await settle()
		expect(page.names()).toEqual([])
	})
})

describe('the mergeable index of schemas 1 to 4', () => {
	/** A mergeable index as chrome.storage kept it: JSON, so each deletion mark is null */
	function storedMergeable(build: (store: ReturnType<typeof createMergeableStore>) => void) {
		const store = createMergeableStore('papaya-library')
		build(store)
		return JSON.parse(JSON.stringify(store.getMergeableContent())) as unknown
	}

	it('converts to what it held, without its deletions', () => {
		const stored = storedMergeable((store) => {
			store.setRow('sessions', 'keep', { name: 'Keep', updatedAt: 2 })
			store.setRow('sessions', 'gone', { name: 'Gone', updatedAt: 1 })
			store.delRow('sessions', 'gone')
			store.setCell('sessions', 'keep', 'description', 'notes')
			store.delCell('sessions', 'keep', 'description')
			store.setValue('schemaVersion', 4)
		})
		expect(fromMergeable(stored)).toEqual([
			{ sessions: { keep: { name: 'Keep', updatedAt: 2 } } },
			{ schemaVersion: 4 },
		])
	})

	it('keeps tables and cells no schema declares, for the upgrade to move', () => {
		const stored = storedMergeable((store) => {
			store.setRow('stashed', 's1', { name: 'Reading', oldCell: true })
		})
		expect(fromMergeable(stored)?.[0]).toEqual({
			stashed: { s1: { name: 'Reading', oldCell: true } },
		})
	})

	it('is not a plain index, and a plain index is not it', () => {
		const stored = storedMergeable((store) => store.setValue('schemaVersion', 4))
		expect(parseIndex(stored)).toBeUndefined()
		expect(fromMergeable({ epoch: 'e1', revision: 1, tables: {}, values: {} })).toBeUndefined()
	})
})
