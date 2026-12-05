/**
 * Contents stored apart from the library index: one entry per session content or
 * checkpoint. Entries never change once written. Where they're kept is up to whoever opens
 * the library: in memory here, in chrome.storage in the extension, on papaya-sync for a
 * pushed library.
 */
import type { SessionContent } from './model'

export interface ContentBlobs {
	get(id: string): Promise<SessionContent | null>
	getMany(ids: string[]): Promise<Map<string, SessionContent>>
	set(entries: Record<string, SessionContent>): Promise<void>
	delete(ids: string[]): Promise<void>
	/** Every stored entry's id */
	ids(): Promise<string[]>
}

export function memoryBlobs(): ContentBlobs {
	const data = new Map<string, string>()
	return {
		async get(id) {
			const raw = data.get(id)
			return raw ? (JSON.parse(raw) as SessionContent) : null
		},
		async getMany(ids) {
			return new Map(
				ids
					.filter((id) => data.has(id))
					.map((id) => [id, JSON.parse(data.get(id)!) as SessionContent]),
			)
		},
		async set(entries) {
			for (const [id, value] of Object.entries(entries)) data.set(id, JSON.stringify(value))
		},
		async delete(ids) {
			for (const id of ids) data.delete(id)
		},
		async ids() {
			return [...data.keys()]
		},
	}
}
