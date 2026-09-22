import { BerClass, FRAME_PREFIX, FRAME_SUFFIX, Glow } from './constants.js'
import {
	decodePrimitiveValue,
	decodeTypedPrimitive,
	encodeTaggedSequence,
	parseBerNode,
	tidyEnumeration,
	tidyFormatString,
	unwrapContainerChildren,
	type BerNode,
} from './ber.js'

export type EmberPathSegment = {
	/** Context = node, Private = parameter */
	berClass: BerClass.Context | BerClass.Private
	number: number
}

export type EmberTreeNode = {
	berClass: BerClass.Context | BerClass.Private | BerClass.Application
	number: number
	path: string
	identifier?: string
	description?: string
	value?: string | number | boolean
	/** BER type of Glow Value when known (drives Set value Auto). */
	valueType?: 'integer' | 'real' | 'boolean' | 'string'
	writeable?: boolean
	minimum?: number
	maximum?: number
	format?: string
	enumeration?: string
	/** Glow Factor: display = wire / factor; set = display * factor (when present and ≠ 0). */
	factor?: number
	children: EmberTreeNode[]
}

/** Wrap Glow payload in the indefinite Ember Frame. */
export function wrapEmberFrame(payload: Buffer): Buffer {
	return Buffer.concat([FRAME_PREFIX, payload, FRAME_SUFFIX])
}

/**
 * Encode GetDirectory (A-32) for a path.
 * Empty path = root directory. Path uses Context numbers for nodes (e.g. [1] = System).
 */
export function encodeDirectoryRequest(path: EmberPathSegment[] = []): Buffer {
	let payload = encodeTaggedSequence(BerClass.Application, Glow.Directory, [])

	for (let i = path.length - 1; i >= 0; i--) {
		const seg = path[i]
		payload = encodeTaggedSequence(seg.berClass, seg.number, [payload])
	}

	return wrapEmberFrame(payload)
}

/** Parse "1", "1.2.3", "C1.P2" style paths into segments (default class = Context). */
export function parsePathString(path: string): EmberPathSegment[] {
	const trimmed = path.trim()
	if (!trimmed) return []

	const parts = trimmed
		.split(/[./]/)
		.map((p) => p.trim())
		.filter(Boolean)
	const segments: EmberPathSegment[] = []

	for (const part of parts) {
		const match = /^(?:([cCpP])[-_]?)?(\d+)$/.exec(part)
		if (!match) {
			throw new Error(`Invalid Ember path segment "${part}" (use e.g. 1, 1.2, C1.P3)`)
		}
		const prefix = match[1]?.toUpperCase()
		const number = Number(match[2])
		const berClass = prefix === 'P' ? BerClass.Private : BerClass.Context
		segments.push({ berClass, number })
	}

	return segments
}

export function pathToString(path: EmberPathSegment[]): string {
	if (path.length === 0) return '(root)'
	return path.map((s) => `${s.berClass === BerClass.Private ? 'P' : 'C'}${s.number}`).join('.')
}

/**
 * Decode the Glow tree inside a complete Ember Frame.
 * Alive / empty frames return [].
 */
export function decodeEmberFrameTree(frame: Buffer): EmberTreeNode[] {
	if (frame.length <= FRAME_PREFIX.length + FRAME_SUFFIX.length) return []

	const root = parseBerNode(frame, 0)
	if (!root || root.node.kind !== 'container') return []

	const children = unwrapContainerChildren(root.node)
	return children.map((child, index) => glowNodeFromBer(child, '', index)).filter((n): n is EmberTreeNode => n !== null)
}

function glowNodeFromBer(node: BerNode, parentPath: string, siblingIndex: number): EmberTreeNode | null {
	// Skip pure Universal wrappers by unwrapping first when needed
	if (node.berClass === BerClass.Universal && node.kind === 'container') {
		const kids = node.children
			.map((c, i) => glowNodeFromBer(c, parentPath, i))
			.filter((n): n is EmberTreeNode => n !== null)
		if (kids.length === 1) return kids[0]
		return {
			berClass: BerClass.Application,
			number: node.number,
			path: parentPath || `U${node.number}`,
			children: kids,
		}
	}

	if (node.berClass === BerClass.Application && node.number === Glow.Directory) {
		return null
	}

	const isElement =
		node.berClass === BerClass.Context || node.berClass === BerClass.Private || node.berClass === BerClass.Application

	if (!isElement) return null

	const classLetter = node.berClass === BerClass.Private ? 'P' : node.berClass === BerClass.Context ? 'C' : 'A'
	const path = parentPath ? `${parentPath}.${classLetter}${node.number}` : `${classLetter}${node.number}`

	const result: EmberTreeNode = {
		berClass: node.berClass as EmberTreeNode['berClass'],
		number: node.number,
		path,
		children: [],
	}

	const logicalChildren = unwrapContainerChildren(node)

	for (const child of logicalChildren) {
		if (child.berClass === BerClass.Application) {
			applyGlowProperty(result, child)
			continue
		}

		const nested = glowNodeFromBer(child, path, siblingIndex)
		if (nested) result.children.push(nested)
	}

	return result
}

function applyGlowProperty(target: EmberTreeNode, prop: BerNode): void {
	switch (prop.number) {
		case Glow.Identifier: {
			const v = decodePrimitiveValue(prop)
			if (typeof v === 'string') target.identifier = v
			else if (v !== undefined) target.identifier = String(v)
			break
		}
		case Glow.Description: {
			const v = decodePrimitiveValue(prop)
			if (typeof v === 'string') target.description = v
			else if (v !== undefined) target.description = String(v)
			break
		}
		case Glow.Value: {
			const decoded = decodeTypedPrimitive(prop)
			target.value = decoded.value
			if (decoded.valueType) target.valueType = decoded.valueType
			break
		}
		case Glow.Minimum: {
			const v = decodePrimitiveValue(prop)
			if (typeof v === 'number') target.minimum = v
			break
		}
		case Glow.Maximum: {
			const v = decodePrimitiveValue(prop)
			if (typeof v === 'number') target.maximum = v
			break
		}
		case Glow.Writeable: {
			const v = decodePrimitiveValue(prop)
			if (typeof v === 'boolean') target.writeable = v
			else if (typeof v === 'number') target.writeable = v !== 0
			break
		}
		case Glow.Format: {
			const v = decodePrimitiveValue(prop)
			if (typeof v === 'string') target.format = tidyFormatString(v)
			break
		}
		case Glow.Enumeration: {
			const v = decodePrimitiveValue(prop)
			if (typeof v === 'string') target.enumeration = tidyEnumeration(v)
			break
		}
		case Glow.Factor: {
			const v = decodePrimitiveValue(prop)
			if (typeof v === 'number' && Number.isFinite(v) && v !== 0) {
				target.factor = Math.trunc(v)
			}
			break
		}
		case Glow.Directory:
			// Command echo — ignore
			break
		default: {
			// Unknown Application child that is itself a container of elements
			const nested = glowNodeFromBer(prop, target.path, 0)
			if (nested && nested.children.length > 0) {
				target.children.push(...nested.children)
			} else if (nested && (nested.identifier || nested.description || nested.value !== undefined)) {
				target.children.push(nested)
			}
			break
		}
	}
}

/** Flatten tree nodes into a path → node map (shallow merge friendly). */
export function flattenTree(
	nodes: EmberTreeNode[],
	into: Map<string, EmberTreeNode> = new Map(),
): Map<string, EmberTreeNode> {
	for (const node of nodes) {
		into.set(node.path, { ...node, children: [...node.children] })
		flattenTree(node.children, into)
	}
	return into
}

function accessLabel(node: EmberTreeNode): string {
	if (node.berClass !== BerClass.Private) return ''
	if (node.writeable === true) return '[RW]'
	if (node.writeable === false) return '[R]'
	return '[?]'
}

function kindLabel(node: EmberTreeNode): string {
	if (node.berClass === BerClass.Private) return 'param'
	if (node.berClass === BerClass.Context) return 'node'
	return 'app'
}

/** One human-readable line for logs / variables. */
export function formatNodeLine(node: EmberTreeNode, indent = ''): string {
	const parts: string[] = [`${indent}${node.path}`, kindLabel(node)]
	const access = accessLabel(node)
	if (access) parts.push(access)

	if (node.identifier) parts.push(`id=${JSON.stringify(node.identifier)}`)
	if (node.description && node.description !== node.identifier) {
		parts.push(`desc=${JSON.stringify(node.description)}`)
	}
	if (node.value !== undefined) parts.push(`value=${JSON.stringify(node.value)}`)
	if (node.format) parts.push(`format=${JSON.stringify(node.format)}`)
	if (node.enumeration) parts.push(`enum=${JSON.stringify(node.enumeration)}`)
	if (node.factor !== undefined) parts.push(`factor=${node.factor}`)
	if (node.minimum !== undefined || node.maximum !== undefined) {
		parts.push(`range=${node.minimum ?? '?'}..${node.maximum ?? '?'}`)
	}

	return parts.join(' ')
}

export function summarizeTree(nodes: EmberTreeNode[], maxLines = 40): string {
	const lines: string[] = []

	const walk = (list: EmberTreeNode[], depth: number): void => {
		for (const n of list) {
			if (lines.length >= maxLines) return
			lines.push(formatNodeLine(n, '  '.repeat(depth)))
			walk(n.children, depth + 1)
		}
	}

	walk(nodes, 0)
	if (lines.length >= maxLines) lines.push('…')
	return lines.join('\n')
}

/** Collect all nodes that currently carry a Value property. */
export function collectValuedNodes(nodes: EmberTreeNode[]): EmberTreeNode[] {
	const out: EmberTreeNode[] = []
	const walk = (list: EmberTreeNode[]): void => {
		for (const n of list) {
			if (n.value !== undefined) out.push(n)
			walk(n.children)
		}
	}
	walk(nodes)
	return out
}

/** Prefer Private parameter nodes from a response (with or without value yet). */
export function collectParameterNodes(nodes: EmberTreeNode[]): EmberTreeNode[] {
	const out: EmberTreeNode[] = []
	const walk = (list: EmberTreeNode[]): void => {
		for (const n of list) {
			if (n.berClass === BerClass.Private) out.push(n)
			walk(n.children)
		}
	}
	walk(nodes)
	return out
}
