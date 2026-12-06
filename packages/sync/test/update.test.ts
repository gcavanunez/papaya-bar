/**
 * `service update` runs in the checkout papaya-sync runs from: finding it, its commit, and
 * running a step there. (The update itself is checked on a real server, where it pulls for real.)
 */
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { checkoutRoot, currentCommit, run, tail } from '../src/update'

describe('the checkout', () => {
	test('is the repository holding packages/sync', () => {
		const root = checkoutRoot()
		expect(existsSync(path.join(root, 'pnpm-workspace.yaml'))).toBe(true)
		expect(existsSync(path.join(root, 'packages', 'sync', 'bin', 'papaya-sync'))).toBe(true)
	})

	test('says which commit it is at', () => {
		const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
			cwd: checkoutRoot(),
			encoding: 'utf8',
		}).stdout.trim()
		expect(currentCommit()).toBe(head)
	})

	test('runs a step there, and says when one fails or is missing', () => {
		expect(run('git', ['rev-parse', '--show-toplevel'])).toMatchObject({ ok: true })
		const failed = run('git', ['no-such-command'])
		expect(failed.ok).toBe(false)
		expect(failed.output).toContain('no-such-command')
		expect(run('papaya-no-such-tool', [])).toMatchObject({ ok: false })
		expect(run('papaya-no-such-tool', []).output).toContain("isn't installed")
		expect(tail('a\nb\nc', 2)).toBe('b\nc')
	})
})
