/**
 * The dashboard: papaya-sync serves this build (dist) at its own address. Its pages are the
 * Sessions pages from @papaya/features, over each browser's pushes.
 */
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
	plugins: [tailwindcss(), vue()],
})
