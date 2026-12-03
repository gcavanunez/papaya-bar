/// <reference types="vite/client" />

declare namespace chrome.history {
	interface VisitItem {
		isLocal: boolean
	}
}

interface ImportMetaEnv {
	/** Your papaya-sync's address, filled in when signing in (packages/extension/.env.local) */
	readonly VITE_PAPAYA_SYNC_URL?: string
}
