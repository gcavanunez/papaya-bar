/**
 * The dashboard at papaya-sync's address: your browsers' sessions, as each pushed them,
 * on the extension's own Sessions pages. papaya-sync signs you in (an emailed code, then a
 * cookie) and serves this app; it reads pushes through the same API the extension does.
 */
import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import 'focus-visible'
import './styles.css'
import WebApp from './WebApp.vue'

// Follow the system's light or dark setting
const dark = window.matchMedia('(prefers-color-scheme: dark)')
const applyTheme = () => document.documentElement.classList.toggle('dark', dark.matches)
applyTheme()
dark.addEventListener('change', applyTheme)

const router = createRouter({
	history: createWebHistory(),
	routes: [
		{ path: '/', component: () => import('./WebHome.vue'), name: 'home' },
		{
			path: '/browsers/:browser',
			component: () => import('./WebBrowser.vue'),
			props: true,
			children: [
				{
					path: '',
					component: () => import('@/views/SessionsIndex.vue'),
					name: 'sessions',
				},
				{
					path: 'sessions/:uid',
					component: () => import('@/views/SessionsShow.vue'),
					name: 'sessions.show',
					props: true,
				},
			],
		},
		{ path: '/:rest(.*)*', redirect: '/' },
	],
})

createApp(WebApp).use(router).mount('#app')
