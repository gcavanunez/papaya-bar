import { describe, expect, it, vi } from 'vitest'
import { createLibrary, createSession, startLibrary } from './store'
import {
	LIBRARY_SCHEMA_VERSION,
	OLD_SCHEMA_ERROR,
	UNKNOWN_SCHEMA_ERROR,
	upgradeLibrary,
} from './upgrade'

describe('upgrading the library', () => {
	it('leaves one at the current schema, or with nothing in it, as it is', async () => {
		const current = createLibrary()
		startLibrary(current, 1)
		await createSession(current, { name: 'Taxes' })
		const before = current.store.getContent()
		const keepCopy = vi.fn(async () => undefined)
		await upgradeLibrary(current, { keepCopy })
		expect(current.store.getContent()).toEqual(before)

		await upgradeLibrary(createLibrary(), { keepCopy })
		expect(keepCopy).not.toHaveBeenCalled()
	})

	it('refuses one from before schema 4, or from a newer Papaya, having changed nothing', async () => {
		for (const [version, error] of [
			[0, OLD_SCHEMA_ERROR],
			[3, OLD_SCHEMA_ERROR],
			[LIBRARY_SCHEMA_VERSION + 1, UNKNOWN_SCHEMA_ERROR],
		] as const) {
			const lib = createLibrary()
			lib.store.setRow('sessions', 'trip', { name: 'Trip' })
			lib.store.setValues({ schemaVersion: version })
			const before = lib.store.getContent()
			const keepCopy = vi.fn(async () => undefined)
			await expect(upgradeLibrary(lib, { keepCopy })).rejects.toThrow(error)
			expect(lib.store.getContent()).toEqual(before)
			expect(keepCopy).not.toHaveBeenCalled()
		}
	})
})
