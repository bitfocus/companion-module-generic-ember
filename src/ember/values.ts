import { BerClass, Glow, UniversalType } from './constants.js'
import {
	encodeApplicationLeaf,
	encodeBooleanContents,
	encodeIntegerContents,
	encodeRealContents,
	encodeStringContents,
	encodeTaggedSequence,
} from './ber.js'
import {
	encodeDirectoryRequest,
	parsePathString,
	pathToString,
	wrapEmberFrame,
	type EmberPathSegment,
} from './directory.js'

export type EmberValueType = 'integer' | 'real' | 'boolean' | 'string'

export type EmberValue = string | number | boolean

/** Infer Set-value wire type from a discovered tree node. */
export function inferEmberValueType(
	node:
		| {
				value?: EmberValue
				valueType?: EmberValueType
				format?: string
		  }
		| undefined,
): EmberValueType | undefined {
	if (!node) return undefined
	if (node.valueType) return node.valueType

	if (typeof node.value === 'boolean') return 'boolean'
	if (typeof node.value === 'string') return 'string'
	if (typeof node.value === 'number') {
		return Number.isInteger(node.value) ? 'integer' : 'real'
	}

	const f = (node.format ?? '').toLowerCase()
	if (!f) return undefined
	if (f.includes('bool')) return 'boolean'
	if (f.includes('%f') || f.includes('float') || f.includes('real')) return 'real'
	if (f.includes('%d') || f.includes('%i') || f.includes('int')) return 'integer'
	if (f.includes('%s') || f.includes('str')) return 'string'
	return undefined
}

/**
 * Nest a leaf payload under a Glow path (Context nodes / Private parameter).
 */
export function wrapPathPayload(path: EmberPathSegment[], leaf: Buffer): Buffer {
	let payload = leaf
	for (let i = path.length - 1; i >= 0; i--) {
		const seg = path[i]
		payload = encodeTaggedSequence(seg.berClass, seg.number, [payload])
	}
	return wrapEmberFrame(payload)
}

/**
 * Ensure the last path segment is a Parameter (Private).
 * `C1.C2.5` → `C1.C2.P5`
 */
export function asParameterPath(path: EmberPathSegment[]): EmberPathSegment[] {
	if (path.length === 0) {
		throw new Error('Parameter path is required (e.g. C1.C1.P3)')
	}
	const copy = path.map((s) => ({ ...s }))
	const last = copy[copy.length - 1]
	copy[copy.length - 1] = { berClass: BerClass.Private, number: last.number }
	return copy
}

/**
 * Resolve a user path for subscribe/set.
 * Known Context nodes are rejected (use Learn to expand, then pick a P… parameter).
 */
export function resolveParameterPath(
	pathText: string,
	lookup: (path: string) => { berClass: BerClass } | undefined,
): EmberPathSegment[] {
	const trimmed = pathText.trim()
	if (trimmed === '__parent__' || trimmed === '__empty__') {
		throw new Error('Select a parameter path (P…), not a browse control')
	}

	const segments = parsePathString(pathText)
	if (segments.length === 0) {
		throw new Error('Parameter path is required (e.g. C1.C1.P3)')
	}

	const asWritten = pathToString(segments)
	const known = lookup(asWritten)
	if (known?.berClass === BerClass.Context) {
		throw new Error(`"${asWritten}" is a node. Click Learn to load children, then select a parameter (P…).`)
	}
	if (known?.berClass === BerClass.Private) {
		return segments.map((s, i) =>
			i === segments.length - 1 ? { berClass: BerClass.Private as const, number: s.number } : { ...s },
		)
	}

	return asParameterPath(segments)
}

/**
 * Subscribe / read current value.
 * In legacy Ember, GetDirectory (A-32) on a parameter returns its
 * contents and registers interest in updates.
 */
export function encodeSubscribe(path: EmberPathSegment[]): Buffer {
	return encodeDirectoryRequest(asParameterPath(path))
}

/** Unsubscribe (A-33) for a parameter path. */
export function encodeUnsubscribe(path: EmberPathSegment[]): Buffer {
	const paramPath = asParameterPath(path)
	const leaf = encodeTaggedSequence(BerClass.Application, Glow.Unsubscribe, [])
	return wrapPathPayload(paramPath, leaf)
}

export function encodeValueLeaf(value: EmberValue, valueType: EmberValueType): Buffer {
	switch (valueType) {
		case 'integer': {
			const n = typeof value === 'number' ? value : Number(value)
			if (!Number.isFinite(n)) throw new Error(`Invalid integer value: ${String(value)}`)
			return encodeApplicationLeaf(Glow.Value, UniversalType.Integer, encodeIntegerContents(n))
		}
		case 'real': {
			const n = typeof value === 'number' ? value : Number(value)
			if (!Number.isFinite(n)) throw new Error(`Invalid real value: ${String(value)}`)
			return encodeApplicationLeaf(Glow.Value, UniversalType.Real, encodeRealContents(n))
		}
		case 'boolean': {
			const b =
				typeof value === 'boolean' ? value : value === 1 || value === '1' || String(value).toLowerCase() === 'true'
			return encodeApplicationLeaf(Glow.Value, UniversalType.Boolean, encodeBooleanContents(b))
		}
		case 'string': {
			const s = String(value)
			return encodeApplicationLeaf(Glow.Value, UniversalType.UTF8String, encodeStringContents(s))
		}
		default:
			throw new Error(`Unsupported value type: ${String(valueType)}`)
	}
}

/** Set parameter value (path + A-3 Value). */
export function encodeSetValue(path: EmberPathSegment[], value: EmberValue, valueType: EmberValueType): Buffer {
	const paramPath = asParameterPath(path)
	return wrapPathPayload(paramPath, encodeValueLeaf(value, valueType))
}

export function formatEmberValue(value: EmberValue | undefined): string {
	if (value === undefined) return ''
	if (typeof value === 'string') return value
	if (typeof value === 'boolean') return value ? 'true' : 'false'
	return String(value)
}

export type EmberDisplayHints = {
	format?: string
	enumeration?: string
	/** Glow Factor: display = wire / factor when set and ≠ 0. */
	factor?: number
}

/** Valid Glow factor for scale conversion, or undefined. */
export function glowFactor(hints?: { factor?: number } | null): number | undefined {
	const f = hints?.factor
	if (f === undefined || !Number.isFinite(f) || f === 0) return undefined
	return f
}

/** Wire → display number (divide by factor). */
export function toDisplayNumber(wire: number, factor?: number): number {
	const f = glowFactor({ factor })
	return f !== undefined ? wire / f : wire
}

/** Display → wire number (multiply by factor). */
export function toWireNumber(display: number, factor?: number): number {
	const f = glowFactor({ factor })
	return f !== undefined ? display * f : display
}

/**
 * Display text for variables / feedbacks:
 * enumeration label → else (wire/factor) with Glow format → else scaled/raw.
 * Never throws.
 */
export function formatEmberDisplay(value: EmberValue | undefined, hints?: EmberDisplayHints): string {
	if (value === undefined) return ''

	const enumLabel = lookupEnumerationLabel(value, hints?.enumeration)
	if (enumLabel !== undefined) return enumLabel

	const factor = glowFactor(hints)
	let forFormat: EmberValue = value
	if (factor !== undefined) {
		const n = toFiniteNumber(value)
		if (n !== undefined) forFormat = toDisplayNumber(n, factor)
	}

	const format = hints?.format?.trim()
	if (format) {
		const formatted = tryApplyGlowFormat(format, forFormat)
		if (formatted !== null) return formatted
	}

	if (factor !== undefined && typeof forFormat === 'number') {
		return formatEmberValue(forFormat)
	}

	return formatEmberValue(value)
}

/**
 * Value field for Learn on Set: enum label, or plain display number (no "dB" suffix),
 * so the text can be sent back without parsing format decorations.
 */
export function formatEmberLearnValue(value: EmberValue | undefined, hints?: EmberDisplayHints): string {
	if (value === undefined) return ''

	const enumLabel = lookupEnumerationLabel(value, hints?.enumeration)
	if (enumLabel !== undefined) return enumLabel

	const n = toFiniteNumber(value)
	if (n !== undefined) {
		return String(toDisplayNumber(n, hints?.factor))
	}

	return formatEmberValue(value)
}

/**
 * Parse a user/Companion value field into a wire value.
 * Accepts enum labels, plain numbers (display units), and numbers with a trailing unit.
 */
export function parseUserValueForSet(
	text: string,
	valueType: EmberValueType,
	hints?: EmberDisplayHints,
): EmberValue | undefined {
	const trimmed = text.trim()
	if (valueType === 'boolean') {
		return trimmed === '1' || trimmed.toLowerCase() === 'true'
	}
	if (valueType === 'string') {
		return text
	}

	const labels = parseEnumerationLabels(hints?.enumeration)
	if (labels.length > 0) {
		const idx = labels.findIndex((l) => l.toLowerCase() === trimmed.toLowerCase())
		if (idx >= 0) return idx
	}

	const n = Number(trimmed)
	if (Number.isFinite(n)) {
		const wire = toWireNumber(n, hints?.factor)
		return valueType === 'integer' ? Math.round(wire) : wire
	}

	// e.g. "-6.0 dB" from a pasted display string
	const m = trimmed.match(/^([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/)
	if (m) {
		const parsed = Number(m[1])
		if (Number.isFinite(parsed)) {
			const wire = toWireNumber(parsed, hints?.factor)
			return valueType === 'integer' ? Math.round(wire) : wire
		}
	}

	return undefined
}

/** True if expected matches raw wire, display text, or enum label. */
export function emberValueEqualsDisplay(
	value: EmberValue | undefined,
	expected: string,
	hints?: EmberDisplayHints,
): boolean {
	if (value === undefined) return false
	const exp = expected.trim()
	if (!exp) return formatEmberValue(value) === ''

	if (formatEmberValue(value) === exp) return true
	if (formatEmberDisplay(value, hints) === exp) return true

	const label = lookupEnumerationLabel(value, hints?.enumeration)
	if (label !== undefined && label.localeCompare(exp, undefined, { sensitivity: 'accent' }) === 0) {
		return true
	}

	const factor = glowFactor(hints)
	if (factor !== undefined) {
		const n = toFiniteNumber(value)
		if (n !== undefined && String(toDisplayNumber(n, factor)) === exp) return true
	}

	return false
}

/**
 * Glow enumeration: newline-separated labels (index 0, 1, …).
 * Also accepts space-separated lists when newlines were lost historically.
 */
export function parseEnumerationLabels(enumeration: string | undefined): string[] {
	if (!enumeration?.trim()) return []
	if (enumeration.includes('\n')) {
		return enumeration.split('\n').map((s) => s.trim())
	}
	return enumeration
		.trim()
		.split(/\s+/)
		.filter((s) => s.length > 0)
}

export function lookupEnumerationLabelForExport(
	value: EmberValue,
	enumeration: string | undefined,
): string | undefined {
	return lookupEnumerationLabel(value, enumeration)
}

function lookupEnumerationLabel(value: EmberValue, enumeration: string | undefined): string | undefined {
	const labels = parseEnumerationLabels(enumeration)
	if (labels.length === 0) return undefined

	let index: number | undefined
	if (typeof value === 'boolean') index = value ? 1 : 0
	else if (typeof value === 'number' && Number.isFinite(value)) index = Math.trunc(value)
	else return undefined

	if (index < 0 || index >= labels.length) return undefined
	const label = labels[index]
	return label !== undefined && label.length > 0 ? label : undefined
}

/** One conversion specifier; surrounding text kept. Returns null if unsupported. */
// Note: keep '-' at end of the flags class so '.' is not treated as a flag (range bug).
const GLOW_FORMAT_RE = /^(.*?)%([+0 #-]*)(\d*)(?:\.(\d+))?([diufFeEgGcs])(.*)$/s

function tryApplyGlowFormat(format: string, value: EmberValue): string | null {
	// Reject multiple conversion specs (keep it simple / safe).
	const percentCount = (format.match(/%/g) ?? []).length
	const escapedPercentCount = (format.match(/%%/g) ?? []).length
	if (percentCount - escapedPercentCount * 2 > 1) return null

	const pctPlaceholder = '\0'
	const normalized = format.replace(/%%/g, pctPlaceholder)
	const m = normalized.match(GLOW_FORMAT_RE)
	if (!m) return null

	const prefix = (m[1] ?? '').replaceAll(pctPlaceholder, '%')
	const flags = m[2] ?? ''
	const widthStr = m[3] ?? ''
	const precStr = m[4]
	const type = m[5] ?? 's'
	const suffix = (m[6] ?? '').replaceAll(pctPlaceholder, '%')

	const width = widthStr ? Number(widthStr) : undefined
	const precision = precStr !== undefined && precStr !== '' ? Number(precStr) : undefined

	let body: string
	const t = type.toLowerCase()

	try {
		if (t === 's' || t === 'c') {
			body = typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value)
		} else if (t === 'd' || t === 'i' || t === 'u') {
			const n = toFiniteNumber(value)
			if (n === undefined) return null
			body = String(Math.trunc(n))
		} else if (t === 'f' || t === 'e' || t === 'g') {
			const n = toFiniteNumber(value)
			if (n === undefined) return null
			// Default 1 decimal for %f when precision omitted (common for levels).
			const prec = precision ?? (t === 'f' ? 1 : 6)
			if (t === 'e') {
				body = n.toExponential(prec)
			} else if (t === 'g') {
				body = n.toPrecision(prec)
				if (!/[eE]/.test(body) && body.includes('.')) {
					body = body.replace(/\.?0+$/, '')
				}
			} else {
				body = n.toFixed(prec)
			}
		} else {
			return null
		}
	} catch {
		return null
	}

	if (flags.includes('+') && /^-/.test(body) === false && /^-?\d/.test(body)) {
		body = `+${body}`
	}

	if (width !== undefined && Number.isFinite(width) && width > body.length) {
		const pad = flags.includes('0') && !flags.includes('-') ? '0' : ' '
		if (flags.includes('-')) body = body.padEnd(width, ' ')
		else if (pad === '0' && /^[+-]/.test(body)) {
			body = body[0] + body.slice(1).padStart(width - 1, '0')
		} else body = body.padStart(width, pad)
	}

	return `${prefix}${body}${suffix}`
}

function toFiniteNumber(value: EmberValue): number | undefined {
	if (typeof value === 'number' && Number.isFinite(value)) return value
	if (typeof value === 'boolean') return value ? 1 : 0
	if (typeof value === 'string' && value.trim() !== '') {
		const n = Number(value)
		if (Number.isFinite(n)) return n
	}
	return undefined
}

export { pathToString }
