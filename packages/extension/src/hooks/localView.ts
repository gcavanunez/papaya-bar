/**
 * This browser's own library, as the Sessions pages (@papaya/features) read it: everything
 * that changes it, and the extension's own parts the pages show with it.
 */
import { markRaw, ref, type Ref } from 'vue'
import type { BrowserChoice, LibraryView, LocalParts } from '@papaya/features/sessions/view'
import LibraryError from '@/components/LibraryError.vue'
import LibraryMoveCard from '@/components/LibraryMoveCard.vue'
import SavedStatus from '@/components/SavedStatus.vue'
import UnlinkedBanner from '@/components/UnlinkedBanner.vue'
import { useLibrary } from './useLibrary'

const parts: LocalParts = markRaw({ LibraryError, LibraryMoveCard, SavedStatus, UnlinkedBanner })

export function localView(browsers: Ref<BrowserChoice[]> = ref([])): LibraryView {
	const lib = useLibrary()
	return {
		pushed: ref(null),
		ready: lib.ready,
		migrated: lib.migrated,
		sessions: lib.sessions,
		openSession: lib.openSession,
		archived: lib.archived,
		revision: lib.revision,
		needsChoice: lib.needsChoice,
		openError: lib.openError,
		lastUsed: lib.lastUsed,
		library: lib.library,
		getData: lib.getData,
		getContent: lib.getContent,
		listCheckpoints: lib.listCheckpoints,
		sessionRoute: (id) => ({ name: 'sessions.show', params: { uid: id } }),
		indexRoute: () => ({ name: 'sessions' }),
		local: {
			switchTo: lib.switchTo,
			saveCopy: () => lib.saveCopy(),
			createSession: lib.createSession,
			rename: lib.rename,
			setNotes: lib.setNotes,
			saveEdits: lib.saveEdits,
			restoreCheckpoint: lib.restoreCheckpoint,
			archive: lib.archive,
			unarchive: lib.unarchive,
			remove: lib.remove,
			parts,
		},
		openCopy: lib.openCopy,
		browsers,
	}
}
