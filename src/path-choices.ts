import { BerClass } from './ember/constants.js'
import { parsePathString, pathToString } from './ember/directory.js'
import type { EmberTreeNode } from './ember/directory.js'
import type { EmberTreeState } from './ember/tree.js'
import { optionText } from './util.js'

export type PathDropdownChoice = {
	id: string
	label: string
}

/** Idle Browse selection after Learn — closed field looks empty; open list to continue. */
export const BROWSE_PICK_ID = '__pick__'

/** Placeholder when the current folder has no loaded children yet. */
export const BROWSE_EMPTY_ID = '__empty__'

/** Non-selectable separator in the Browse dropdown (Learn = refresh current folder). */
export const BROWSE_SEP_UP_ID = '__sep_up__'
export const BROWSE_SEP_TAIL_ID = '__sep_tail__'

/** Extra “up” entries at list bottom (unique ids; same Learn behaviour as root/parent). */
export const BROWSE_QUICK_ROOT_ID = '__quick_root__'
export const BROWSE_QUICK_PARENT_ID = '__quick_parent__'

/** Browse dropdown id for root (empty string is unreliable as a Companion choice id). */
export const BROWSE_ROOT_ID = '__root__'

/** @deprecated kept so old Learn selections still resolve */
export const BROWSE_PARENT_ID = '__parent__'

const BROWSE_NAV_TOKENS = new Set([
	BROWSE_PICK_ID,
	BROWSE_ROOT_ID,
	BROWSE_QUICK_ROOT_ID,
	BROWSE_QUICK_PARENT_ID,
	BROWSE_EMPTY_ID,
	BROWSE_PARENT_ID,
	BROWSE_SEP_UP_ID,
	BROWSE_SEP_TAIL_ID,
])

/** True for a Browse choice id (token or Ember wire path), not leftover labels / empty / NBSP. */
export function isRecognizedBrowseNav(text: string): boolean {
	const t = text.trim()
	if (!t) return false
	if (BROWSE_NAV_TOKENS.has(t)) return true
	return isEmberWirePath(t)
}

/** Persist idle `__pick__` when Browse has empty, whitespace, or a leftover label. */
export function storedBrowseNavOrIdle(value: unknown): string {
	const t = optionText(value).trim()
	if (!t || t === BROWSE_PICK_ID) return BROWSE_PICK_ID
	if (isRecognizedBrowseNav(t)) return t
	return BROWSE_PICK_ID
}

/**
 * Companion dropdown labels are plain text (no HTML). Approximate bold with
 * Mathematical Bold Unicode so the current folder still stands out.
 */
function unicodeBold(text: string): string {
	let out = ''
	for (const ch of text) {
		const c = ch.codePointAt(0)!
		if (c >= 0x41 && c <= 0x5a) out += String.fromCodePoint(0x1d400 + (c - 0x41))
		else if (c >= 0x61 && c <= 0x7a) out += String.fromCodePoint(0x1d41a + (c - 0x61))
		else if (c >= 0x30 && c <= 0x39) out += String.fromCodePoint(0x1d7ce + (c - 0x30))
		else out += ch
	}
	return out
}

/** Human name for one node: id, or id+desc, with (P#) for parameters. */
export function nodeDisplayName(node: EmberTreeNode): string {
	const id = node.identifier?.trim()
	const desc = node.description?.trim()
	let name: string
	if (id && desc && id !== desc) name = `${id}+${desc}`
	else if (id) name = id
	else if (desc) name = desc
	else name = node.berClass === BerClass.Private ? `P${node.number}` : `C${node.number}`

	if (node.berClass === BerClass.Private) {
		return `${name}(P${node.number})`
	}
	return name
}

/** e.g. range=0..40 when Glow Minimum/Maximum are known. */
export function formatRange(node: EmberTreeNode): string {
	if (node.minimum === undefined && node.maximum === undefined) return ''
	return `range=${node.minimum ?? '?'}..${node.maximum ?? '?'}`
}

/** Short badges only — keep Browse rows scannable. */
function appendParamMeta(label: string, node: EmberTreeNode): string {
	if (node.berClass !== BerClass.Private) return label
	if (node.writeable === true) return `${label} [RW]`
	if (node.writeable === false) return `${label} [R]`
	return label
}

/** Shared Browse help for action/feedback editors. */
export const BROWSE_HELP_TEXT =
	'Browse the Ember tree here, then use the Learn Values button to move up or down.\n' +
	'The bold (●) entry is your current level; only the next level below it is listed.'

export const BROWSE_FIELD_TOOLTIP =
	'Select a folder or parameter, then click Learn Values to move up/down or save a parameter to Path.'

export type BrowseFolderStatus = {
	/** Directory request in flight for the current browse folder. */
	loading: boolean
	/** A directory response has been waited for this folder at least once. */
	fetched: boolean
}

/**
 * Friendly path like root/System/Mixer/Inp Mono 1 — used for the ancestor chain.
 */
export function friendlyPath(tree: EmberTreeState, path: string): string {
	const trimmed = path.trim()
	if (!trimmed) return 'root'

	const parts = trimmed.split('.')
	const segments: string[] = ['root']
	let acc = ''
	for (const part of parts) {
		acc = acc ? `${acc}.${part}` : part
		const node = tree.get(acc)
		segments.push(node ? nodeDisplayName(node) : part)
	}
	return segments.join('/')
}

/** Path from root down to browsePath (inclusive). */
export function ancestorChain(browsePath: string): string[] {
	const trimmed = browsePath.trim()
	if (!trimmed) return []
	const parts = trimmed.split('.')
	const out: string[] = []
	for (let i = 0; i < parts.length; i++) {
		out.push(parts.slice(0, i + 1).join('.'))
	}
	return out
}

export function browseNavFieldId(_generation?: number): string {
	// Stable id — nav_${generation} made Companion show Browse as "undefined" after reconnect.
	return 'nav'
}

/**
 * Path (saved) for humans + technical wire path in brackets (persists across reload).
 * Example: root/…/Value(P1) [RW] [C1.C1.C1.C1.C1.C1.C2.P1]
 */
export function formatPathSaved(path: string, tree: EmberTreeState): string {
	const emberPath = normalizeBrowsePath(path)
	if (!emberPath) return 'root'
	if (
		emberPath === BROWSE_PARENT_ID ||
		emberPath === BROWSE_QUICK_PARENT_ID ||
		emberPath === BROWSE_EMPTY_ID ||
		emberPath === BROWSE_SEP_UP_ID ||
		emberPath === BROWSE_SEP_TAIL_ID ||
		emberPath === BROWSE_PICK_ID
	) {
		return ''
	}
	if (!isEmberWirePath(emberPath)) return ''

	const node = tree.get(emberPath)
	const friendly = node ? appendParamMeta(friendlyPath(tree, emberPath), node) : friendlyPath(tree, emberPath)
	return `${friendly} [${emberPath}]`
}

export function extractEmberPath(text: string): string {
	const trimmed = text.trim()
	if (!trimmed || trimmed === BROWSE_ROOT_ID || trimmed === BROWSE_QUICK_ROOT_ID) return ''
	if (
		trimmed === BROWSE_PARENT_ID ||
		trimmed === BROWSE_QUICK_PARENT_ID ||
		trimmed === BROWSE_EMPTY_ID ||
		trimmed === BROWSE_SEP_UP_ID ||
		trimmed === BROWSE_SEP_TAIL_ID ||
		trimmed === BROWSE_PICK_ID
	) {
		if (trimmed === BROWSE_QUICK_PARENT_ID) return BROWSE_PARENT_ID
		if (trimmed === BROWSE_SEP_TAIL_ID || trimmed === BROWSE_PICK_ID) return BROWSE_SEP_UP_ID
		return trimmed
	}

	// Prefer [C1.C2.P3] embedded in Path (saved) — survives reload when ember_path is hidden.
	for (const m of trimmed.matchAll(/\[([^\]]+)\]/g)) {
		const inner = m[1]?.trim() ?? ''
		if (isEmberWirePath(inner)) {
			try {
				return pathToString(parsePathString(inner))
			} catch {
				return inner
			}
		}
	}

	const match = /^(?:[CP]\d+)(?:\.[CP]\d+)*/i.exec(trimmed)
	const token = match?.[0] ?? ''
	if (!token) return ''

	try {
		return pathToString(parsePathString(token))
	} catch {
		return token
	}
}

/** Normalize Browse / Learn / saved path tokens to a wire path ('' = root). */
export function normalizeBrowsePath(text: string): string {
	return extractEmberPath(text)
}

/**
 * Browse dropdown value for Learn. Prefers nav when the user actually picked something
 * in Browse; returns null for idle/__pick__ so Learn uses Select registered path instead.
 */
export function browseSelectionFromOptions(options: Record<string, unknown>): string | null {
	const rawNav = ((): string | null => {
		if (Object.prototype.hasOwnProperty.call(options, 'nav')) {
			return optionText(options.nav).trim()
		}
		// Legacy nav_0 / nav_1 / … from older builds
		let found = false
		let navVal = ''
		for (const [k, v] of Object.entries(options)) {
			if (!k.startsWith('nav_')) continue
			found = true
			navVal = optionText(v).trim()
		}
		if (!found) return null
		return navVal
	})()

	if (rawNav === null) return null
	if (!rawNav || rawNav === BROWSE_PICK_ID || rawNav === browseIdleChoiceId()) return null
	if (!isRecognizedBrowseNav(rawNav)) return null
	return normalizeBrowsePath(rawNav)
}

/**
 * Resolve wire path for actions/feedbacks from saved Path / ember_path only.
 * Never use Browse selection at runtime (that caused Subscribe on folder C1).
 */
export function pathFromOptions(options: Record<string, unknown>): string {
	return resolveEventPath(options)
}

/**
 * Ember+-style path resolve:
 * - Path from String → pathVar (supports label [C1.…P1])
 * - else registered/custom path field
 * - ember_path as fallback wire path
 * Never uses Browse (nav_*) at runtime.
 */
/** Placeholder when nothing is registered yet — must not be '' (Companion can wipe Learn paths). */
export const REGISTERED_NONE_ID = '__none__'

export function resolveEventPath(options: Record<string, unknown>): string {
	const usePathVar = Boolean(options.usePathVar)
	if (usePathVar) {
		const fromVar = extractEmberPath(optionText(options.pathVar))
		if (fromVar && isEmberWirePath(fromVar)) return fromVar
	} else {
		const rawPath = optionText(options.path).trim()
		if (rawPath && rawPath !== REGISTERED_NONE_ID) {
			const fromPath = extractEmberPath(rawPath)
			if (fromPath && isEmberWirePath(fromPath)) return fromPath
		}
	}

	const ember = optionText(options.ember_path).trim()
	if (ember && isEmberWirePath(ember)) {
		return extractEmberPath(ember) || ember
	}

	return ''
}

/** Dropdown of registered / monitored parameter paths.
 * Choice id is the stable wire path (C1.…P1). Label is friendly root/…/name [wire].
 */
export function buildRegisteredPathChoices(
	paths: readonly string[],
	tree: EmberTreeState,
	writeableOnly = false,
): PathDropdownChoice[] {
	const choices: PathDropdownChoice[] = []
	for (const path of paths) {
		if (!path || path === REGISTERED_NONE_ID) continue
		const node = tree.get(path)
		if (writeableOnly && node?.writeable === false) continue
		// Prefer friendly label even if the leaf is briefly missing from the tree
		// (e.g. mid-browse); fall back to wire path only when nothing better exists.
		const saved = formatPathSaved(path, tree)
		choices.push({
			id: path,
			label: saved || path,
		})
	}
	if (choices.length === 0) {
		choices.push({ id: REGISTERED_NONE_ID, label: 'No paths registered — Learn or add monitor paths' })
	}
	return choices
}

/** True for technical Glow paths like C1.C2.P1 (not Browse UI tokens). */
export function isEmberWirePath(text: string): boolean {
	return /^(?:[CP]\d+)(?:\.[CP]\d+)*$/i.test(text.trim())
}

/**
 * Browse tree: ancestors/root flush left; ● current one step in; children one more step.
 * Extra ▴ root/parent at the bottom so Companion’s scroll-to-selection still leaves an “up” exit.
 */
export function buildBrowseChoices(
	tree: EmberTreeState,
	browsePath: string,
	folderStatus: BrowseFolderStatus = { loading: false, fetched: false },
): PathDropdownChoice[] {
	const choices: PathDropdownChoice[] = []
	const chain = ancestorChain(browsePath)
	const atRoot = browsePath.trim() === ''
	const parentPath = parentBrowsePath(browsePath)
	const parentNode = parentPath ? tree.get(parentPath) : undefined
	const parentLabel = parentNode ? nodeDisplayName(parentNode) : parentPath || 'parent'
	const step = '\u00A0\u00A0\u00A0\u00A0' // NBSP — normal spaces are often stripped in Companion dropdowns
	const padCurrent = step
	const padChild = step + step

	// Visually empty closed-field value after Learn (must be a real choice id).
	choices.push({
		id: BROWSE_PICK_ID,
		label: '\u00A0',
	})

	choices.push({
		id: BROWSE_ROOT_ID,
		label: atRoot ? `${padCurrent}● ${unicodeBold('root')}` : '▴ root',
	})

	for (let i = 0; i < chain.length; i++) {
		const path = chain[i]
		const friendly = friendlyPath(tree, path)
		const isCurrent = i === chain.length - 1
		const main = isCurrent ? `● ${unicodeBold(friendly)}` : `▴ ${friendly}`
		choices.push({
			id: path,
			label: isCurrent ? `${padCurrent}${main}` : main,
		})
	}

	const children = tree.listDirectChildren(browsePath)
	for (const node of children) {
		const icon = node.berClass === BerClass.Private ? '⚙' : '▾'
		choices.push({
			id: node.path,
			label: `${padChild}${icon} ${appendParamMeta(nodeDisplayName(node), node)}`,
		})
	}

	if (children.length === 0) {
		let emptyLabel: string
		if (folderStatus.loading) emptyLabel = '(loading…)'
		else if (folderStatus.fetched) emptyLabel = '(empty folder)'
		else emptyLabel = '(not loaded — Learn on ● to load)'
		choices.push({
			id: BROWSE_EMPTY_ID,
			label: padChild + emptyLabel,
		})
	}

	if (!atRoot) {
		choices.push({
			id: BROWSE_SEP_TAIL_ID,
			label: '── quick up ──',
		})
		choices.push({
			id: BROWSE_QUICK_PARENT_ID,
			label: `▴ up to ${parentLabel}`,
		})
		choices.push({
			id: BROWSE_QUICK_ROOT_ID,
			label: '▴ root',
		})
	}

	return choices
}

/** Browse value after Learn / on remount: empty-looking idle (open list to continue). */
export function browseIdleChoiceId(): string {
	return BROWSE_PICK_ID
}

export function parentBrowsePath(path: string): string {
	const trimmed = path.trim()
	if (!trimmed) return ''
	const idx = trimmed.lastIndexOf('.')
	if (idx < 0) return ''
	return trimmed.slice(0, idx)
}

export function formatBrowsePath(path: string): string {
	return path.trim() === '' ? 'root' : path.trim()
}
