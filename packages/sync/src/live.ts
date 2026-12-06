/**
 * Live libraries: each browser's library index, followed as it changes. TinyBase's own sync
 * server (WsServer) does the work, on Bun's WebSockets through the small adapter below, and
 * keeps each browser's store in the service's SQLite file, a table each.
 *
 * A WebSocket is opened with a ticket (POST /api/live/ticket): one use, within a minute, for
 * one browser's library. The browser itself may write its own; your other browsers and the
 * dashboard only follow it (TinyBase refuses their writes). Pushes are unchanged, and still
 * keep every version; this is only the live view.
 */
import { Database } from 'bun:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { IncomingMessage } from 'node:http'
import type { Server, ServerWebSocket, WebSocketHandler } from 'bun'
import { createMergeableStore } from 'tinybase'
import { createSqliteBunPersister } from 'tinybase/persisters/persister-sqlite-bun'
import { createWsServer, type WsServer } from 'tinybase/synchronizers/synchronizer-ws-server'
import * as Log from './log'

/** Where a ticket's WebSocket is opened */
export const LIVE_SOCKET_PATH = '/api/live/socket'

const TICKET_TTL = 60_000
const MAX_TICKETS = 10_000

interface Grant {
	/** The library's path on the server: whose and which browser's */
	readonly pathId: string
	/** The browser itself, which writes its own library; anyone else only follows */
	readonly writer: boolean
	readonly expires: number
}

interface SocketData extends Grant {
	readonly key: string
}

const json = (body: unknown, status: number) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
	})

// ---------- TinyBase's WsServer on Bun's WebSockets ----------

/**
 * A Bun WebSocket as TinyBase's server uses one (the `ws` module's shape): events for what
 * arrives and when it closes, and send, close, readyState and bufferedAmount.
 */
class Socket extends EventEmitter {
	readonly OPEN = 1
	readonly protocol = ''
	constructor(private readonly ws: ServerWebSocket<SocketData>) {
		super()
	}
	get readyState() {
		return this.ws.readyState
	}
	get bufferedAmount() {
		return this.ws.getBufferedAmount()
	}
	send(data: string) {
		this.ws.send(data)
	}
	close(code?: number, reason?: string) {
		this.ws.close(code, reason)
	}
}

/**
 * Bun's server as TinyBase's sees one: it hears of each WebSocket opened, and is told to
 * close when TinyBase's is destroyed (Bun.serve itself stops with the service)
 */
class SocketServer extends EventEmitter {
	close(callback?: (error?: Error) => void) {
		callback?.()
	}
}

/** What TinyBase reads of the request that opened a WebSocket, and the grant behind it */
interface Opened {
	readonly url: string
	readonly headers: { 'sec-websocket-key': string }
	readonly grant: Grant
}

/** The table a library's store is kept in: one per path, named by a hash of it */
export const tableOf = (pathId: string) =>
	`live_${createHash('sha256').update(pathId).digest('hex').slice(0, 24)}`

export interface Live {
	/** Leave to open a browser's live library once */
	issue(grant: {
		readonly userId: string
		readonly browserId: string
		readonly writer: boolean
	}): { readonly path: string; readonly writer: boolean; readonly expires: string }
	/** Turn a request for LIVE_SOCKET_PATH into a WebSocket, or say why not */
	upgrade(request: Request, server: Server<SocketData>): Response | undefined
	readonly websocket: WebSocketHandler<SocketData>
	destroy(): Promise<void>
}

export function createLive(options: {
	/** The service's SQLite file; each library's store is a table in it */
	readonly database: string
	readonly now?: () => number
}): Live {
	const now = options.now ?? Date.now
	const tickets = new Map<string, Grant>()
	const sockets = new Map<ServerWebSocket<SocketData>, Socket>()
	const db = new Database(options.database, { create: true })
	db.run('PRAGMA journal_mode = WAL')
	db.run('PRAGMA busy_timeout = 5000')

	const server = new SocketServer()
	const wsServer: WsServer = createWsServer(
		server as unknown as Parameters<typeof createWsServer>[0],
		{
			createPersisterForPath: (pathId) =>
				createSqliteBunPersister(createMergeableStore(), db, {
					mode: 'json',
					storeTableName: tableOf(pathId),
				}),
			// Whoever opened it with a ticket: the browser itself writes, anyone else follows
			authorize: (_pathId, request) => {
				const { grant } = request as unknown as Opened
				return grant ? { readOnly: !grant.writer } : undefined
			},
			onIgnoredError: (error) => {
				const reason = error instanceof Error ? error.message : String(error)
				// A client hanging up is no error
				if (!reason.endsWith(':destroyed')) Log.warn('live sync', { reason })
			},
		},
	)

	const prune = () => {
		for (const [ticket, grant] of tickets) if (grant.expires <= now()) tickets.delete(ticket)
		while (tickets.size >= MAX_TICKETS) tickets.delete(tickets.keys().next().value!)
	}

	return {
		issue({ userId, browserId, writer }) {
			prune()
			const ticket = randomBytes(24).toString('base64url')
			const expires = now() + TICKET_TTL
			tickets.set(ticket, { pathId: `${userId}/${browserId}`, writer, expires })
			return {
				path: `${LIVE_SOCKET_PATH}?ticket=${ticket}`,
				writer,
				expires: new Date(expires).toISOString(),
			}
		},

		upgrade(request, bun) {
			if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
				return json(
					{ _tag: 'UpgradeRequired', message: 'Open this as a WebSocket, with a ticket' },
					426,
				)
			const ticket = new URL(request.url).searchParams.get('ticket') ?? ''
			const grant = tickets.get(ticket)
			tickets.delete(ticket)
			const key = request.headers.get('sec-websocket-key')
			if (!grant || grant.expires <= now() || !key)
				return json({ _tag: 'Unauthorized', message: 'Ask for a new ticket' }, 401)
			return bun.upgrade(request, { data: { ...grant, key } })
				? undefined
				: json({ _tag: 'InvalidInput', message: "That isn't a WebSocket request" }, 400)
		},

		websocket: {
			open(ws) {
				const socket = new Socket(ws)
				sockets.set(ws, socket)
				const { key, ...grant } = ws.data
				const opened: Opened = {
					url: `/${grant.pathId}`,
					headers: { 'sec-websocket-key': key },
					grant,
				}
				server.emit('connection', socket, opened as unknown as IncomingMessage)
			},
			message(ws, message) {
				sockets.get(ws)?.emit('message', message)
			},
			close(ws) {
				const socket = sockets.get(ws)
				sockets.delete(ws)
				socket?.emit('close')
			},
		},

		async destroy() {
			for (const ws of sockets.keys()) ws.close(1001, 'papaya-sync is stopping')
			await wsServer.destroy()
			db.close()
		},
	}
}
