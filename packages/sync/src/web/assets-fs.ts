import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { PAGE, typeOf, type WebAssets } from './assets'

/** The dashboard app's files from a folder, read when asked (a new build needs no restart) */
export function folderAssets(root: string): WebAssets {
	const base = path.resolve(root)
	/** A path inside the folder, or undefined for one that would leave it */
	const inside = (requested: string) => {
		let decoded: string
		try {
			decoded = decodeURIComponent(requested)
		} catch {
			return undefined
		}
		const file = path.resolve(base, `.${decoded}`)
		return file.startsWith(base + path.sep) ? file : undefined
	}
	const read = async (file: string) => {
		try {
			if (!(await stat(file)).isFile()) return undefined
			return await readFile(file)
		} catch {
			return undefined
		}
	}
	return {
		async page() {
			return (await read(path.join(base, PAGE)))?.toString('utf8')
		},
		async file(requested) {
			const file = inside(requested)
			if (!file || path.basename(file) === PAGE) return undefined
			const body = await read(file)
			return body ? { body, type: typeOf(file) } : undefined
		},
	}
}
