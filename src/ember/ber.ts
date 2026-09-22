import { BerClass, UniversalType } from './constants.js'

export type BerTag = {
	berClass: BerClass
	constructed: boolean
	number: number
	size: number
}

export type BerLength = {
	size: number
	length: number
	indefinite: boolean
}

export type BerNode =
	| {
			kind: 'primitive'
			berClass: BerClass
			number: number
			value: Buffer
	  }
	| {
			kind: 'container'
			berClass: BerClass
			number: number
			children: BerNode[]
	  }

export function encodeTag(berClass: BerClass, constructed: boolean, tagNumber: number): Buffer {
	const classBits = (berClass & 0x03) << 6
	const pc = constructed ? 0x20 : 0x00
	if (tagNumber < 31) {
		return Buffer.from([classBits | pc | (tagNumber & 0x1f)])
	}

	const parts: number[] = []
	let n = tagNumber
	parts.push(n & 0x7f)
	n >>= 7
	while (n > 0) {
		parts.push(0x80 | (n & 0x7f))
		n >>= 7
	}
	parts.reverse()
	return Buffer.from([classBits | pc | 0x1f, ...parts])
}

export function encodeDefiniteLength(length: number): Buffer {
	if (length < 0x80) return Buffer.from([length])
	if (length <= 0xff) return Buffer.from([0x81, length])
	if (length <= 0xffff) return Buffer.from([0x82, (length >> 8) & 0xff, length & 0xff])
	if (length <= 0xffffff) {
		return Buffer.from([0x83, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff])
	}
	return Buffer.from([0x84, (length >> 24) & 0xff, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff])
}

/**
 * Encode an Ember-style Sequence with a custom tag class/number.
 * Outer tag + Universal Sequence of children (e.g. empty A-32 → 7F 20 02 30 00).
 */
export function encodeTaggedSequence(berClass: BerClass, tagNumber: number, children: Buffer[]): Buffer {
	const seqContents = Buffer.concat(children)
	const sequence = Buffer.concat([
		encodeTag(BerClass.Universal, true, UniversalType.Sequence),
		encodeDefiniteLength(seqContents.length),
		seqContents,
	])
	const tag = encodeTag(berClass, true, tagNumber)
	return Buffer.concat([tag, encodeDefiniteLength(sequence.length), sequence])
}

/** Universal primitive TLV (INTEGER, BOOLEAN, UTF8String, …). */
export function encodeUniversalPrimitive(type: UniversalType, value: Buffer): Buffer {
	return Buffer.concat([encodeTag(BerClass.Universal, false, type), encodeDefiniteLength(value.length), value])
}

/**
 * Application property with an explicit Universal typed leaf
 * (VariantLeaf-style, used for A-3 Value etc.).
 */
export function encodeApplicationLeaf(tagNumber: number, type: UniversalType, value: Buffer): Buffer {
	const inner = encodeUniversalPrimitive(type, value)
	return Buffer.concat([encodeTag(BerClass.Application, true, tagNumber), encodeDefiniteLength(inner.length), inner])
}

/** Minimal two's-complement BER INTEGER contents. */
export function encodeIntegerContents(value: number): Buffer {
	let n = Math.trunc(value)
	if (n === 0) return Buffer.from([0x00])

	const bytes: number[] = []
	let more = true
	while (more) {
		bytes.unshift(n & 0xff)
		n = n >> 8
		const signBit = (bytes[0] & 0x80) !== 0
		if (n === 0 && !signBit) more = false
		else if (n === -1 && signBit) more = false
	}
	return Buffer.from(bytes)
}

export function encodeBooleanContents(value: boolean): Buffer {
	return Buffer.from([value ? 0xff : 0x00])
}

/** Unsigned big-endian integer contents (positive BigInt). */
function encodeUnsignedBigInt(value: bigint): Buffer {
	if (value === 0n) return Buffer.from([0x00])
	let n = value < 0n ? -value : value
	const bytes: number[] = []
	while (n > 0n) {
		bytes.unshift(Number(n & 0xffn))
		n >>= 8n
	}
	// BER INTEGER: leading 0 if high bit set (positive)
	if ((bytes[0] & 0x80) !== 0) bytes.unshift(0x00)
	return Buffer.from(bytes)
}

function decodeUnsignedBigInt(value: Buffer): bigint {
	let n = 0n
	for (const b of value) n = (n << 8n) | BigInt(b)
	return n
}

function float64ToBits(value: number): bigint {
	const u8 = new Uint8Array(8)
	new DataView(u8.buffer).setFloat64(0, value, false)
	let bits = 0n
	for (const b of u8) bits = (bits << 8n) | BigInt(b)
	return bits
}

function bitsToFloat64(bits: bigint): number {
	const u8 = new Uint8Array(8)
	let tmp = bits
	for (let i = 7; i >= 0; i--) {
		u8[i] = Number(tmp & 0xffn)
		tmp >>= 8n
	}
	return new DataView(u8.buffer).getFloat64(0, false)
}

/**
 * REAL encode/decode for this Glow stack (IEEE-754 based).
 * Pure X.690 REAL is not what these stacks typically speak — using X.690
 * here produced huge garbage values in logs.
 */
export function encodeRealContents(value: number): Buffer {
	if (!Number.isFinite(value)) {
		if (Number.isNaN(value)) return Buffer.from([0x42])
		return Buffer.from([value > 0 ? 0x40 : 0x41])
	}
	if (Object.is(value, -0)) return Buffer.from([0x43])
	if (value === 0) return Buffer.alloc(0) // libember: +0 → empty contents

	const bits = float64ToBits(value)
	const exponent = Number((bits >> 52n) & 0x7ffn) - 1023
	let mantissa = bits & 0x000fffffffffffffn
	mantissa |= 0x0010000000000000n

	while ((mantissa & 0xffn) === 0n) mantissa >>= 8n
	while ((mantissa & 0x01n) === 0n) mantissa >>= 1n

	const expBytes = encodeIntegerContents(exponent)
	const mantBytes = encodeUnsignedBigInt(mantissa)

	// libember: preamble = 0x80 | (exponentLength - 1); sign bit 0x40 (same bit as X.690,
	// but mantissa/exponent come from IEEE-754 bits — not a canonical X.690 Real).
	let preamble = 0x80 | ((expBytes.length - 1) & 0x03)
	if (value < 0) preamble |= 0x40

	return Buffer.concat([Buffer.from([preamble]), expBytes, mantBytes])
}

export function decodeReal(value: Buffer): number {
	if (value.length === 0) return 0
	const preamble = value[0]

	if (value.length === 1) {
		if (preamble === 0x40) return Number.POSITIVE_INFINITY
		if (preamble === 0x41) return Number.NEGATIVE_INFINITY
		if (preamble === 0x42) return Number.NaN
		if (preamble === 0x43) return -0
		if (preamble === 0x00) return 0
	}

	if (preamble & 0x80) {
		const sign = (preamble & 0x40) !== 0
		const exponentLength = 1 + (preamble & 3)
		const mantissaShift = (preamble >> 2) & 3
		if (1 + exponentLength > value.length) return 0

		const exponent = decodeInteger(value.subarray(1, 1 + exponentLength))
		let mantissa = decodeUnsignedBigInt(value.subarray(1 + exponentLength))
		mantissa <<= BigInt(mantissaShift)

		if (mantissa !== 0n) {
			while ((mantissa & 0x7ffff00000000000n) === 0n) mantissa <<= 8n
			while ((mantissa & 0x7ff0000000000000n) === 0n) mantissa <<= 1n
		}

		mantissa &= 0x0fffffffffffffn
		let bits = (BigInt(exponent + 1023) << 52n) | mantissa
		if (sign) bits |= 0x8000000000000000n
		const result = bitsToFloat64(bits)
		return Number.isFinite(result) ? result : 0
	}

	// ISO 6093 character forms
	const text = value.subarray(1).toString('ascii').trim()
	if (text) {
		const parsed = Number(text)
		if (Number.isFinite(parsed)) return parsed
	}
	const whole = value.toString('ascii').trim()
	const parsedWhole = Number(whole)
	return Number.isFinite(parsedWhole) ? parsedWhole : 0
}

export function readTag(buf: Buffer, offset: number): BerTag | null {
	if (offset >= buf.length) return null
	const first = buf[offset]
	const berClass = (first >> 6) & 0x03
	const constructed = (first & 0x20) !== 0
	let number = first & 0x1f
	let size = 1

	if (number === 0x1f) {
		number = 0
		while (offset + size < buf.length) {
			const b = buf[offset + size]
			size++
			number = (number << 7) | (b & 0x7f)
			if ((b & 0x80) === 0) {
				return { berClass, constructed, number, size }
			}
		}
		return null
	}

	return { berClass, constructed, number, size }
}

export function readLength(buf: Buffer, offset: number): BerLength | null {
	if (offset >= buf.length) return null
	const first = buf[offset]
	if (first === 0x80) return { size: 1, length: -1, indefinite: true }
	if ((first & 0x80) === 0) return { size: 1, length: first, indefinite: false }

	const count = first & 0x7f
	if (count === 0 || offset + 1 + count > buf.length) return null
	let length = 0
	for (let i = 0; i < count; i++) length = (length << 8) | buf[offset + 1 + i]
	return { size: 1 + count, length, indefinite: false }
}

/**
 * Parse one BER TLV starting at `offset`. Returns the node and absolute end offset.
 */
export function parseBerNode(buf: Buffer, offset: number): { node: BerNode; end: number } | null {
	const tag = readTag(buf, offset)
	if (!tag) return null
	let pos = offset + tag.size

	const len = readLength(buf, pos)
	if (!len) return null
	pos += len.size

	if (!tag.constructed) {
		if (len.indefinite) return null
		if (pos + len.length > buf.length) return null
		return {
			node: {
				kind: 'primitive',
				berClass: tag.berClass,
				number: tag.number,
				value: buf.subarray(pos, pos + len.length),
			},
			end: pos + len.length,
		}
	}

	const children: BerNode[] = []
	if (len.indefinite) {
		while (pos + 1 < buf.length) {
			if (buf[pos] === 0x00 && buf[pos + 1] === 0x00) {
				return {
					node: { kind: 'container', berClass: tag.berClass, number: tag.number, children },
					end: pos + 2,
				}
			}
			const child = parseBerNode(buf, pos)
			if (!child) return null
			children.push(child.node)
			pos = child.end
		}
		return null
	}

	const end = pos + len.length
	if (end > buf.length) return null
	while (pos < end) {
		const child = parseBerNode(buf, pos)
		if (!child) return null
		children.push(child.node)
		pos = child.end
	}

	return {
		node: { kind: 'container', berClass: tag.berClass, number: tag.number, children },
		end,
	}
}

/** Unwrap Ember's "tagged Sequence/Set" containers to their logical children. */
export function unwrapContainerChildren(node: BerNode): BerNode[] {
	if (node.kind !== 'container') return []

	// Explicit: outer tag → Universal Sequence/Set → real children
	if (
		node.children.length === 1 &&
		node.children[0].kind === 'container' &&
		node.children[0].berClass === BerClass.Universal &&
		(universalTag(node.children[0].number) === UniversalType.Sequence ||
			universalTag(node.children[0].number) === UniversalType.Set)
	) {
		return node.children[0].children
	}

	// Implicit: children already at this level (may mix Sequence markers)
	return node.children
}

export function decodeInteger(value: Buffer): number {
	if (value.length === 0) return 0
	let n = value[0]
	if (n & 0x80) n = n - 0x100
	for (let i = 1; i < value.length; i++) n = (n << 8) | value[i]
	return n
}

export function decodeBoolean(value: Buffer): boolean {
	return value.length > 0 && value[0] !== 0
}

/**
 * Ember "UTF8String" is limited to ANSI Western bytes 0–255.
 * Decode as Latin-1 so high bytes (e.g. NBSP 0xA0) stay intact instead of U+FFFD.
 */
export function encodeStringContents(value: string): Buffer {
	return Buffer.from(value, 'latin1')
}

export function decodeString(value: Buffer): string {
	return value.toString('latin1')
}

function universalTag(number: number): UniversalType {
	return number
}

/** Collapse control chars / odd separators for logs and single-line UI text. */
export function tidyEmberText(value: string): string {
	return (
		value
			// Ember strings can contain C0/C1 controls; collapse them for logs/UI.
			// eslint-disable-next-line no-control-regex -- strip C0/C1 and replacement char
			.replace(/[\u0000-\u001f\u007f-\u009f\ufffd]+/g, ' ')
			.replace(/\s+/g, ' ')
			.trim()
	)
}

/**
 * Glow Format strings: keep ASCII printf + unit text.
 * Some providers embed a bad byte that shows as ° between `%.1f` and `dB`.
 */
export function tidyFormatString(value: string): string {
	return tidyEmberText(value)
		.replace(/[^\x20-\x7E]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
}

/**
 * Glow enumeration: keep newline-separated labels (index 0, 1, …).
 * Other control characters are stripped per line.
 */
export function tidyEnumeration(value: string): string {
	return (
		value
			.replace(/\r\n/g, '\n')
			.replace(/\r/g, '\n')
			.split('\n')
			// eslint-disable-next-line no-control-regex -- keep newlines; strip other C0/C1
			.map((line) => line.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffd]+/g, '').trim())
			.join('\n')
	)
}

export function decodePrimitiveValue(node: BerNode): string | number | boolean | undefined {
	return decodeTypedPrimitive(node).value
}

/** Decode a Glow typed leaf and remember the Ember value kind for Set-value Auto. */
export function decodeTypedPrimitive(node: BerNode): {
	value: string | number | boolean | undefined
	valueType?: 'integer' | 'real' | 'boolean' | 'string'
} {
	if (node.kind !== 'primitive') {
		if (node.kind === 'container' && node.children.length === 1) {
			return decodeTypedPrimitive(node.children[0])
		}
		return { value: undefined }
	}

	switch (universalTag(node.number)) {
		case UniversalType.Boolean:
			return { value: decodeBoolean(node.value), valueType: 'boolean' }
		case UniversalType.Integer:
		case UniversalType.Enumerated:
			return { value: decodeInteger(node.value), valueType: 'integer' }
		case UniversalType.Real:
			return { value: decodeReal(node.value), valueType: 'real' }
		case UniversalType.Null:
			return { value: undefined }
		default:
			return { value: decodeString(node.value), valueType: 'string' }
	}
}
