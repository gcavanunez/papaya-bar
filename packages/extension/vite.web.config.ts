/**
 * The Sessions pages as a web app, for papaya-sync to serve at its own address: the same
 * views as the extension, over the pushes on the server. Built into dist-web.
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
			'@': fileURLToPath(new URL('./src', import.meta.url)),
		},
	},
	build: {
		outDir: 'dist-web',
		emptyOutDir: true,
		rollupOptions: {
			input: fileURLToPath(new URL('./web.html', import.meta.url)),
		},
	},
})
