import { ALIVE_FRAME, FRAME_PREFIX } from './constants.js'

export function encodeAliveFrame(): Buffer {
	return Buffer.from(ALIVE_FRAME)
}

/**
 * Try to consume one complete Ember Frame from the start of `buffer`.
 * Returns bytes consumed, or null if more data is needed / sync lost.
 *
 * Handles the indefinite-length Ember Frame (outer Application tag
 * + inner Sequence, each closed with 00 00).
 */
export function tryConsumeEmberFrame(buffer: Buffer): { frame: Buffer; bytesConsumed: number } | null {
	if (buffer.length < FRAME_PREFIX.length + 4) return null

	const start = buffer.indexOf(FRAME_PREFIX.subarray(0, 6))
	if (start < 0) {
		// Keep last few bytes in case a tag is split across packets
		if (buffer.length > 16) {
			return { frame: Buffer.alloc(0), bytesConsumed: buffer.length - 16 }
		}
		return null
	}

	if (start > 0) {
		return { frame: Buffer.alloc(0), bytesConsumed: start }
	}

	// Parse from offset 0 assuming FRAME_PREFIX-style indefinite containers.
	let offset = 0
	const tag = readTag(buffer, offset)
	if (!tag) return null
	offset += tag.size

	const len = readLength(buffer, offset)
	if (!len) return null
	offset += len.size

	if (!len.indefinite) {
		if (buffer.length < offset + len.length) return null
		const end = offset + len.length
		return { frame: buffer.subarray(0, end), bytesConsumed: end }
	}

	const contentEnd = findIndefiniteEnd(buffer, offset)
	if (contentEnd === null) return null
	return { frame: buffer.subarray(0, contentEnd), bytesConsumed: contentEnd }
}

function readTag(buf: Buffer, offset: number): { size: number } | null {
	if (offset >= buf.length) return null
	const first = buf[offset]
	let size = 1
	if ((first & 0x1f) === 0x1f) {
		while (offset + size < buf.length) {
			const b = buf[offset + size]
			size++
			if ((b & 0x80) === 0) return { size }
		}
		return null
	}
	return { size }
}

function readLength(buf: Buffer, offset: number): { size: number; length: number; indefinite: boolean } | null {
	if (offset >= buf.length) return null
	const first = buf[offset]
	if (first === 0x80) return { size: 1, length: -1, indefinite: true }
	if ((first & 0x80) === 0) return { size: 1, length: first, indefinite: false }
	const count = first & 0x7f
	if (offset + 1 + count > buf.length) return null
	let length = 0
	for (let i = 0; i < count; i++) length = (length << 8) | buf[offset + 1 + i]
	return { size: 1 + count, length, indefinite: false }
}

/**
 * Walk BER value starting at `offset` (contents of an indefinite container)
 * until the matching EOC (00 00) for this nesting level is found.
 * Returns absolute end index (after EOC), or null if incomplete.
 */
function findIndefiniteEnd(buf: Buffer, offset: number): number | null {
	let pos = offset
	while (pos + 1 < buf.length) {
		if (buf[pos] === 0x00 && buf[pos + 1] === 0x00) {
			return pos + 2
		}

		const tag = readTag(buf, pos)
		if (!tag) return null
		pos += tag.size

		const len = readLength(buf, pos)
		if (!len) return null
		pos += len.size

		if (len.indefinite) {
			const innerEnd = findIndefiniteEnd(buf, pos)
			if (innerEnd === null) return null
			pos = innerEnd
		} else {
			pos += len.length
			if (pos > buf.length) return null
		}
	}
	return null
}
