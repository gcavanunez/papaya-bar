/**
 * The dashboard: papaya-sync serves this build (dist) at its own address. Its pages are the
 * extension's Sessions pages, read from the extension's source: `@` is that source, as the
 * extension's own files import each other through it. That goes when the Sessions pages
 * have a package of their own.
 */
import { fileURLToPath, URL } from 'node:url'
import { execSync } from 'node:child_process'
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'

let lastCommitHash = ''
try {
	lastCommitHash = execSync('git rev-parse --short HEAD').toString().trim()
} catch {
	// Not a checkout
}

export default defineConfig({
	define: {
		__COMMIT_HASH__: JSON.stringify(lastCommitHash),
	},
	plugins: [tailwindcss(), vue()],
	resolve: {
		alias: {
			'@': fileURLToPath(new URL('../extension/src', import.meta.url)),
		},
	},
})
