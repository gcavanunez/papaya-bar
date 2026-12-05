/**
 * What keeps the design system general: buttons, menus and the theme, for any app. It never
 * calls Chrome, and knows nothing of Papaya's sessions or papaya-sync; those are
 * @papaya/features', on top of it.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

const SRC = fileURLToPath(new URL('.', import.meta.url))
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
	dependencies?: Record<string, string>
	peerDependencies?: Record<string, string>
	devDependencies?: Record<string, string>
}
const declared = new Set(
	Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.devDependencies }),
)

const withoutComments = (code: string) =>
	code
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/(^|[^:])\/\/.*$/gm, '$1')

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
	.filter((file) => /\.(ts|vue)$/.test(file) && !file.endsWith('boundaries.test.ts'))
	.map((file) => ({ file, code: withoutComments(readFileSync(path.join(SRC, file), 'utf8')) }))

const SPECIFIER = /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g
const packageOf = (spec: string) =>
	spec
		.split('/')
		.slice(0, spec.startsWith('@') ? 2 : 1)
		.join('/')

describe('@papaya/ui', () => {
	test('never calls Chrome', () => {
		expect(
			files.filter(({ code }) => /\bchrome\s*\./.test(code)).map(({ file }) => file),
		).toEqual([])
	})

	test('imports only its own files and the packages it declares', () => {
		const strays: string[] = []
		for (const { file, code } of files)
			for (const [, spec] of code.matchAll(SPECIFIER)) {
				if (spec.startsWith('.')) {
					const target = path.resolve(path.dirname(path.join(SRC, file)), spec)
					if (!target.startsWith(SRC)) strays.push(`${file}: ${spec}`)
				} else if (spec.startsWith('node:')) {
					if (!file.endsWith('.test.ts')) strays.push(`${file}: ${spec}`)
				} else if (!declared.has(packageOf(spec))) strays.push(`${file}: ${spec}`)
			}
		expect(strays).toEqual([])
	})

	test("depends on no app, no feature, and none of the library's or the API's packages", () => {
		const domain = ['extension', '@papaya/web', '@papaya/features', '@papaya/protocol']
		const libraries = ['tinybase', 'effect', '@types/chrome']
		expect([...declared].filter((name) => [...domain, ...libraries].includes(name))).toEqual([])
	})
})
