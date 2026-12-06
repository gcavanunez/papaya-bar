/**
 * Indexes stored by TinyBase 7.3: schemas 1 and 2 kept the index as a mergeable store, in
 * chrome.storage's JSON (which turns its marks for deleted things into null). They're still
 * read, from the rollback copy and from older backup files, so a later TinyBase must read
 * them exactly as 7.3 did (test/fixtures/tinybase7-indexes.json, written by 7.3.0).
 */
import { describe, expect, it } from 'vitest'
import fixture from '@/test/fixtures/tinybase7-indexes.json'
import { fromMergeable } from './persist'

describe('an index stored by TinyBase 7.3', () => {
	for (const schema of ['v1', 'v2'] as const) {
		it(`reads as 7.3 read it (schema ${schema.slice(1)}), its deleted row still deleted`, () => {
			const { stored, content, deletedVersion } = fixture[schema]
			const read = fromMergeable(structuredClone(stored))
			expect(read).toEqual(content)
			expect(read?.[0].versions).not.toHaveProperty(deletedVersion)
		})
	}
})
