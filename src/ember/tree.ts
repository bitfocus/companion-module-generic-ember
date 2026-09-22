import type { EmberTreeNode } from './directory.js'
import { flattenTree } from './directory.js'
import { BerClass } from './constants.js'

/**
 * In-memory Ember gadget tree learned via directory responses.
 * Paths are like "C1", "C1.C2", "C1.P3".
 */
export class EmberTreeState {
	#byPath = new Map<string, EmberTreeNode>()
	#roots: EmberTreeNode[] = []

	clear(): void {
		this.#byPath.clear()
		this.#roots = []
	}

	get roots(): readonly EmberTreeNode[] {
		return this.#roots
	}

	get size(): number {
		return this.#byPath.size
	}

	get(path: string): EmberTreeNode | undefined {
		return this.#byPath.get(path)
	}

	/** Direct children of a path ('' = root level). */
	listDirectChildren(parentPath: string): EmberTreeNode[] {
		const out: EmberTreeNode[] = []
		for (const node of this.#byPath.values()) {
			if (parentPath === '') {
				if (!node.path.includes('.')) out.push(node)
				continue
			}
			if (!node.path.startsWith(parentPath + '.')) continue
			const rest = node.path.slice(parentPath.length + 1)
			if (!rest.includes('.')) out.push(node)
		}
		out.sort((a, b) => a.number - b.number || a.path.localeCompare(b.path, undefined, { numeric: true }))
		return out
	}

	/**
	 * Drop expansions under sibling folders so only the current browse folder
	 * keeps deep children. Keeps the ancestor chain and sibling folder nodes
	 * themselves (so "up" still shows Inp Mono 1/2/3, but not their contents).
	 *
	 * `preservePaths` (wanted / monitor / subscribed) and their ancestors are
	 * never dropped — otherwise Select registered path falls back to wire-only labels.
	 */
	pruneToBrowseContext(browsePath: string, preservePaths: readonly string[] = []): void {
		const keep = new Set<string>()

		const keepChain = (path: string): void => {
			let cur = path.trim()
			while (cur) {
				keep.add(cur)
				const idx = cur.lastIndexOf('.')
				cur = idx < 0 ? '' : cur.slice(0, idx)
			}
		}

		keepChain(browsePath)

		for (const path of preservePaths) {
			keepChain(path)
		}

		const folders: string[] = ['']
		if (browsePath.trim()) {
			const parts = browsePath.trim().split('.')
			for (let i = 0; i < parts.length; i++) {
				folders.push(parts.slice(0, i + 1).join('.'))
			}
		}

		for (const folder of folders) {
			for (const child of this.listDirectChildren(folder)) {
				keep.add(child.path)
			}
		}

		const prefix = browsePath.trim() ? browsePath.trim() + '.' : ''
		if (prefix) {
			for (const path of this.#byPath.keys()) {
				if (path.startsWith(prefix)) keep.add(path)
			}
		}

		let removed = 0
		for (const path of [...this.#byPath.keys()]) {
			if (keep.has(path)) continue
			this.#byPath.delete(path)
			removed++
		}
		if (removed > 0) this.#rebuildRoots()
	}

	/** Flat list of known nodes for UI dropdowns. */
	list(mode: 'all' | 'nodes' | 'parameters' = 'all'): EmberTreeNode[] {
		const out: EmberTreeNode[] = []
		for (const node of this.#byPath.values()) {
			if (mode === 'nodes' && node.berClass !== BerClass.Context) continue
			if (mode === 'parameters' && node.berClass !== BerClass.Private) continue
			out.push(node)
		}
		out.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }))
		return out
	}

	/** Merge a directory response into the stored tree. */
	merge(nodes: EmberTreeNode[]): void {
		if (nodes.length === 0) return

		const flat = flattenTree(nodes)
		for (const [path, node] of flat) {
			const existing = this.#byPath.get(path)
			if (!existing) {
				this.#byPath.set(path, { ...node, children: [...node.children] })
				continue
			}

			this.#byPath.set(path, {
				...existing,
				identifier: node.identifier ?? existing.identifier,
				description: node.description ?? existing.description,
				value: node.value !== undefined ? node.value : existing.value,
				valueType: node.valueType ?? existing.valueType,
				writeable: node.writeable ?? existing.writeable,
				minimum: node.minimum ?? existing.minimum,
				maximum: node.maximum ?? existing.maximum,
				format: node.format ?? existing.format,
				enumeration: node.enumeration ?? existing.enumeration,
				factor: node.factor ?? existing.factor,
				children: mergeChildLists(existing.children, node.children),
			})
		}

		this.#rebuildRoots()
	}

	#rebuildRoots(): void {
		const roots: EmberTreeNode[] = []
		for (const node of this.#byPath.values()) {
			if (!node.path.includes('.')) {
				roots.push(this.#materialize(node.path))
			}
		}
		roots.sort((a, b) => a.number - b.number)
		this.#roots = roots
	}

	#materialize(path: string): EmberTreeNode {
		const stored = this.#byPath.get(path)
		if (!stored) {
			throw new Error(`Missing tree node ${path}`)
		}

		const childPaths = [...this.#byPath.keys()]
			.filter((p) => {
				if (!p.startsWith(path + '.')) return false
				const rest = p.slice(path.length + 1)
				return !rest.includes('.')
			})
			.sort()

		return {
			...stored,
			children: childPaths.map((p) => this.#materialize(p)),
		}
	}
}

function mergeChildLists(existing: EmberTreeNode[], incoming: EmberTreeNode[]): EmberTreeNode[] {
	const map = new Map<string, EmberTreeNode>()
	for (const c of existing) map.set(c.path, c)
	for (const c of incoming) {
		const prev = map.get(c.path)
		map.set(c.path, prev ? { ...prev, ...c, children: mergeChildLists(prev.children, c.children) } : c)
	}
	return [...map.values()].sort((a, b) => a.number - b.number)
}
