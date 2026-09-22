import type { DropdownChoice } from '@companion-module/base'

export enum NumberComparitor {
	Equal = 'eq',
	NotEqual = 'ne',
	LessThan = 'lt',
	LessThanEqual = 'lte',
	GreaterThan = 'gt',
	GreaterThanEqual = 'gte',
}

export const comparitorOptions = [
	{ id: NumberComparitor.Equal, label: '==' },
	{ id: NumberComparitor.NotEqual, label: '!=' },
	{ id: NumberComparitor.LessThan, label: '<' },
	{ id: NumberComparitor.LessThanEqual, label: '<=' },
	{ id: NumberComparitor.GreaterThan, label: '>' },
	{ id: NumberComparitor.GreaterThanEqual, label: '>=' },
] as const satisfies DropdownChoice[]

export function compareNumber(target: number, comparitor: NumberComparitor, currentValue: number): boolean {
	const targetValue = Number(target)
	if (isNaN(targetValue)) return false
	switch (comparitor) {
		case NumberComparitor.GreaterThan:
			return currentValue > targetValue
		case NumberComparitor.GreaterThanEqual:
			return currentValue >= targetValue
		case NumberComparitor.LessThan:
			return currentValue < targetValue
		case NumberComparitor.LessThanEqual:
			return currentValue <= targetValue
		case NumberComparitor.NotEqual:
			return currentValue != targetValue
		case NumberComparitor.Equal:
		default:
			return currentValue === targetValue
	}
}

/** Parse common escape characters (Ember+-style). */
export function parseEscapeCharacters(msg: string): string {
	return msg
		.replaceAll('\\n', '\n')
		.replaceAll('\\r', '\r')
		.replaceAll('\\t', '\t')
		.replaceAll('\\f', '\f')
		.replaceAll('\\v', '\v')
		.replaceAll('\\b', '\b')
}

/** Reverse of parseEscapeCharacters for Learn / display. */
export function substituteEscapeCharacters(msg: string): string {
	return msg
		.replaceAll('\n', '\\n')
		.replaceAll('\r', '\\r')
		.replaceAll('\t', '\\t')
		.replaceAll('\f', '\\f')
		.replaceAll('\v', '\\v')
		.replaceAll('\b', '\\b')
}

/** Companion option values can be objects; never stringify those to `[object Object]`. */
export function optionText(value: unknown, fallback = ''): string {
	if (typeof value === 'string') return value
	if (typeof value === 'number' || typeof value === 'boolean') return String(value)
	return fallback
}

/** Comma-separated monitor paths from config (no bracket extraction). */
export function parseMonitorPathList(text: string | undefined): string[] {
	if (!text?.trim()) return []
	return text
		.split(/[,\n]+/)
		.map((s) => s.trim())
		.filter((s) => s.length > 0)
}

/** Serialise async work so Set/Toggle/Inc do not race on the wire. */
export class WriteQueue {
	#tail: Promise<void> = Promise.resolve()

	add(task: () => void | Promise<void>): void {
		this.#tail = this.#tail
			.then(async () => task())
			.catch(() => {
				/* errors logged by caller */
			})
	}
}
