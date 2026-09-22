import type ModuleInstance from './main.js'

export type VariablesSchema = {
	root_identifier: string
	root_description: string
	node_count: number
	last_directory_path: string
	tree_summary: string
	last_value_path: string
	last_value: string
	subscribed_count: number
	subscribed_paths: string
	subscribed_values: string
	/** Dynamic: one `val_…` entry per path with Auto Create Variable / monitor / feedback */
	[id: string]: string | number | undefined
}

/** Stable Companion variable id for an Ember path (generic, not vendor-specific). */
export function emberPathToVariableId(path: string): string {
	const cleaned = path.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
	return `val_${cleaned || 'root'}`
}

export function UpdateVariableDefinitions(self: ModuleInstance, subscribedPaths: readonly string[] = []): void {
	const definitions: Record<string, { name: string }> = {
		root_identifier: { name: 'Root node identifier' },
		root_description: { name: 'Root node description' },
		node_count: { name: 'Known Ember nodes (after directory)' },
		last_directory_path: { name: 'Last directory path requested' },
		tree_summary: { name: 'Short text summary of known tree' },
		last_value_path: { name: 'Path of last received parameter value' },
		last_value: { name: 'Last received parameter value (text)' },
		subscribed_count: { name: 'Number of subscribed parameters' },
		subscribed_paths: { name: 'Subscribed parameter paths' },
		subscribed_values: { name: 'Subscribed paths with current values' },
	}

	for (const path of subscribedPaths) {
		const id = emberPathToVariableId(path)
		definitions[id] = { name: `Value ${path}` }
	}

	self.setVariableDefinitions(definitions)
}
