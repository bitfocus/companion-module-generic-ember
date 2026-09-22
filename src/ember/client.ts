import { EventEmitter } from 'node:events'
import { TCPHelper } from '@companion-module/base'
import { encodeDirectoryRequest, type EmberPathSegment } from './directory.js'
import { encodeAliveFrame, tryConsumeEmberFrame } from './frame.js'
import { encodeSetValue, encodeSubscribe, encodeUnsubscribe, type EmberValue, type EmberValueType } from './values.js'

export type EmberClientOptions = {
	host: string
	port: number
	/** Alive send timeout ToW (seconds) */
	aliveSendTimeout: number
	/** Alive receive timeout ToR (seconds) */
	aliveRecvTimeout: number
}

type EmberClientEvents = {
	connected: []
	disconnected: [reason?: string]
	error: [err: Error]
	frame: [frame: Buffer]
	aliveSent: []
}

/**
 * Legacy Ember TCP client with empty-Frame alive management (not Ember+ / S101).
 */
export class EmberClient extends EventEmitter<EmberClientEvents> {
	readonly #options: EmberClientOptions
	#tcp: TCPHelper | undefined
	#rxBuffer = Buffer.alloc(0)
	#aliveSendTimer: NodeJS.Timeout | undefined
	#aliveRecvTimer: NodeJS.Timeout | undefined
	#destroyed = false

	constructor(options: EmberClientOptions) {
		super()
		this.#options = options
	}

	get isConnected(): boolean {
		return this.#tcp?.isConnected === true
	}

	start(): void {
		if (this.#destroyed) throw new Error('EmberClient is destroyed')
		this.#createSocket()
	}

	/**
	 * Send a raw Ember message. Resets the alive-send (ToW) timer.
	 */
	send(message: Buffer): boolean {
		if (!this.#tcp?.isConnected) return false
		if (message.length === 0) return false
		const ok = this.#tcp.send(message)
		if (ok) this.#armAliveSendTimer()
		return ok
	}

	/**
	 * Request directory for a path (empty = root). Uses Glow A-32.
	 */
	requestDirectory(path: EmberPathSegment[] = []): boolean {
		return this.send(encodeDirectoryRequest(path))
	}

	/** Subscribe / read parameter (GetDirectory on parameter path). */
	subscribe(path: EmberPathSegment[]): boolean {
		return this.send(encodeSubscribe(path))
	}

	/** Unsubscribe parameter (A-33). */
	unsubscribe(path: EmberPathSegment[]): boolean {
		return this.send(encodeUnsubscribe(path))
	}

	/** Set parameter value (A-3). */
	setValue(path: EmberPathSegment[], value: EmberValue, valueType: EmberValueType): boolean {
		return this.send(encodeSetValue(path, value, valueType))
	}

	destroy(): void {
		this.#destroyed = true
		this.#stopTimers()
		this.#destroySocket()
		this.removeAllListeners()
	}

	#createSocket(): void {
		this.#destroySocket()

		const tcp = new TCPHelper(this.#options.host, this.#options.port, {
			reconnect: true,
			reconnect_interval: 5000,
		})
		this.#tcp = tcp

		tcp.on('connect', () => {
			this.#rxBuffer = Buffer.alloc(0)
			this.#armAliveSendTimer()
			this.#armAliveRecvTimer()
			this.emit('connected')
		})

		tcp.on('data', (data) => {
			this.#onData(data)
		})

		tcp.on('error', (err) => {
			this.#stopTimers()
			this.emit('error', err)
		})

		tcp.on('end', () => {
			this.#stopTimers()
			this.emit('disconnected', 'socket end')
		})
	}

	#destroySocket(): void {
		if (!this.#tcp) return
		this.#tcp.removeAllListeners()
		this.#tcp.destroy()
		this.#tcp = undefined
	}

	#onData(data: Buffer): void {
		this.#rxBuffer = Buffer.concat([this.#rxBuffer, data])

		while (this.#rxBuffer.length > 0) {
			const result = tryConsumeEmberFrame(this.#rxBuffer)
			if (!result) break

			this.#rxBuffer = this.#rxBuffer.subarray(result.bytesConsumed)
			if (result.frame.length === 0) continue

			// Any complete Ember Frame counts as a valid message → reset ToR
			this.#armAliveRecvTimer()
			this.emit('frame', result.frame)
		}

		if (this.#rxBuffer.length > 1024 * 1024) {
			this.#rxBuffer = Buffer.alloc(0)
			this.emit('error', new Error('Receive buffer overflow — discarding'))
		}
	}

	#armAliveSendTimer(): void {
		if (this.#aliveSendTimer) clearTimeout(this.#aliveSendTimer)
		const ms = this.#options.aliveSendTimeout * 1000
		this.#aliveSendTimer = setTimeout(() => {
			this.#aliveSendTimer = undefined
			if (!this.#tcp?.isConnected) return
			if (this.#tcp.send(encodeAliveFrame())) {
				this.emit('aliveSent')
				this.#armAliveSendTimer()
			}
		}, ms)
	}

	#armAliveRecvTimer(): void {
		if (this.#aliveRecvTimer) clearTimeout(this.#aliveRecvTimer)
		const ms = this.#options.aliveRecvTimeout * 1000
		this.#aliveRecvTimer = setTimeout(() => {
			this.#aliveRecvTimer = undefined
			this.#stopTimers()
			this.emit('disconnected', 'alive receive timeout (ToR)')
			if (!this.#destroyed) {
				// Drop socket so TCPHelper reconnect cycle can start cleanly
				this.#createSocket()
			}
		}, ms)
	}

	#stopTimers(): void {
		if (this.#aliveSendTimer) {
			clearTimeout(this.#aliveSendTimer)
			this.#aliveSendTimer = undefined
		}
		if (this.#aliveRecvTimer) {
			clearTimeout(this.#aliveRecvTimer)
			this.#aliveRecvTimer = undefined
		}
	}
}
