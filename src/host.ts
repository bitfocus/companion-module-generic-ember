import { isIP } from 'node:net'
import { Regex } from '@companion-module/base'

/** Companion Regex.* values are `/pattern/flags` strings, not RegExp objects. */
function compileCompanionRegex(source: string): RegExp {
	const match = /^\/(.*)\/(.*)$/.exec(source)
	if (!match) {
		throw new Error(`Invalid Companion regex string: ${source}`)
	}
	return new RegExp(match[1], match[2])
}

const HOSTNAME_RE = compileCompanionRegex(Regex.HOSTNAME)

/** Dotted numbers that are not a valid IPv4 address (e.g. 256.1.1.1). */
const DOTTED_NUMERIC_RE = /^\d+(?:\.\d+)+$/

export type NormalizedHost = { host: string } | { error: string }

/**
 * Accept IPv4, IPv6 (optional [brackets]), or a DNS hostname.
 * Returns the host string to pass to TCPHelper (brackets stripped).
 */
export function normalizeTargetHost(input: string | undefined): NormalizedHost {
	const raw = (input ?? '').trim()
	if (!raw) return { error: 'Target Host is required' }

	const hadBrackets = raw.startsWith('[') && raw.endsWith(']') && raw.length >= 2
	const candidate = hadBrackets ? raw.slice(1, -1) : raw

	const ipKind = isIP(candidate)
	if (ipKind === 4 || ipKind === 6) {
		return { host: candidate }
	}

	if (hadBrackets) {
		return { error: 'Target Host must be an IPv4 address, IPv6 address, or hostname' }
	}

	if (DOTTED_NUMERIC_RE.test(candidate)) {
		return { error: 'Target Host must be an IPv4 address, IPv6 address, or hostname' }
	}

	if (HOSTNAME_RE.test(candidate)) {
		return { host: candidate }
	}

	return { error: 'Target Host must be an IPv4 address, IPv6 address, or hostname' }
}
