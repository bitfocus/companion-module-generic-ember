import type ModuleInstance from './main.js'
import { formatEmberLearnValue, inferEmberValueType, parseEnumerationLabels, toDisplayNumber } from './ember/values.js'
import { BerClass } from './ember/constants.js'
import {
	browseIdleChoiceId,
	browseNavFieldId,
	browseSelectionFromOptions,
	extractEmberPath,
	formatPathSaved,
	resolveEventPath,
} from './path-choices.js'
import { pathEditorFields } from './path-fields.js'
import { optionText, parseEscapeCharacters, substituteEscapeCharacters } from './util.js'

export type ActionsSchema = {
	set_value: {
		options: Record<string, string | number | boolean | undefined>
	}
	toggle: {
		options: Record<string, string | number | boolean | undefined>
	}
	add_monitor_path: {
		options: Record<string, string | number | boolean | undefined>
	}
}

function rangeFields() {
	return [
		{
			type: 'textinput' as const,
			id: 'range_min' as const,
			label: 'Range min',
			default: '',
			tooltip:
				'Lowest allowed result for a Relative step (display units). A step that would go below this is skipped (value unchanged) so the step size stays aligned. Learn fills from the Ember parameter when available.',
			useVariables: true,
			isVisibleExpression: '!!$(options:relative)',
		},
		{
			type: 'textinput' as const,
			id: 'range_max' as const,
			label: 'Range max',
			default: '',
			tooltip:
				'Highest allowed result for a Relative step (display units). A step that would go above this is skipped (value unchanged) so the step size stays aligned — e.g. at 9.5 with step 1.5 and max 10, further +steps do nothing instead of clamping to 10. Learn fills from the Ember parameter when available.',
			useVariables: true,
			isVisibleExpression: '!!$(options:relative)',
		},
	]
}

function parseOptionalNumber(text: unknown): number | undefined {
	const s = optionText(text).trim()
	if (!s) return undefined
	const n = Number(s)
	return Number.isFinite(n) ? n : undefined
}

function clampFromOptions(options: Record<string, unknown>): { min?: number; max?: number } {
	return {
		min: parseOptionalNumber(options.range_min),
		max: parseOptionalNumber(options.range_max),
	}
}

function wantsConnectionVariable(options: Record<string, unknown>): boolean {
	return Boolean(options.variable || options.toggle || options.relative || options.asEnum)
}

function optStr(v: unknown): string {
	return optionText(v)
}

async function learnPathResult(
	self: ModuleInstance,
	options: Record<string, unknown>,
): Promise<Record<string, string | boolean>> {
	const fromBrowse = browseSelectionFromOptions(options)
	const selected = fromBrowse !== null ? fromBrowse : resolveEventPath(options)
	const ember = await self.expandPathForLearn(selected)
	const learnedPath = ember ? extractEmberPath(ember) || ember : ''
	const navId = browseNavFieldId(self.browseGeneration)
	const result: Record<string, string | boolean> = {
		[navId]: browseIdleChoiceId(),
		usePathVar: false,
	}

	const node = learnedPath ? self.tree.get(learnedPath) : undefined
	if (node?.berClass === BerClass.Private) {
		const saved = formatPathSaved(learnedPath, self.tree)
		result.path = learnedPath
		result.pathVar = saved
		result.ember_path = learnedPath
	} else {
		result.path = ''
		result.pathVar = ''
		result.ember_path = ''
	}

	return result
}

async function learnSetValueResult(
	self: ModuleInstance,
	options: Record<string, unknown>,
): Promise<Record<string, string | boolean | number>> {
	const learned = await learnPathResult(self, options)
	const node = self.tree.get(String(learned.ember_path ?? ''))
	const inferred = inferEmberValueType(node)
	const factorOn = self.config.factoriseParameters !== false
	const relative = Boolean(options.relative)
	let current =
		node?.value !== undefined
			? formatEmberLearnValue(node.value, factorOn ? node : { ...node, factor: undefined })
			: optStr(options.value)

	// Relative Set: keep the step amount already in Value; only fill path/range/type.
	if (!relative && inferred === 'string' && options.parseEscapeChars !== false) {
		current = substituteEscapeCharacters(current)
	}
	if (relative) {
		current = optStr(options.useVar ? options.valueVar : options.value) || '1'
	}

	const labels = parseEnumerationLabels(node?.enumeration)
	const asEnum = !relative && labels.length > 0 && inferred === 'integer'
	const enumValue = asEnum ? current : optStr(options.enumValue)

	return {
		...learned,
		value_type: (inferred ?? options.value_type ?? 'auto') as string,
		value: current,
		valueVar: current,
		useVar: false,
		relative,
		toggle: false,
		asEnum,
		enumValue,
		factor: node?.factor !== undefined ? String(node.factor) : optStr(options.factor) || '1',
		range_min:
			node?.minimum !== undefined
				? String(factorOn ? toDisplayNumber(node.minimum, node.factor) : node.minimum)
				: optStr(options.range_min),
		range_max:
			node?.maximum !== undefined
				? String(factorOn ? toDisplayNumber(node.maximum, node.factor) : node.maximum)
				: optStr(options.range_max),
		variable: Boolean(options.variable),
		parseEscapeChars: options.parseEscapeChars !== false,
	}
}

const pathSubscribeOptions = ['path', 'pathVar', 'usePathVar', 'ember_path'] as const

export function UpdateActions(self: ModuleInstance): void {
	/** module-base 2.x: action subscribe + optionsToMonitorForSubscribe (not optionsToIgnoreForSubscribe). */
	const subscribePath = async (action: { options: Record<string, unknown> }): Promise<void> => {
		const path = resolveEventPath(action.options)
		if (path) self.registerParameter(path, wantsConnectionVariable(action.options))
	}

	self.setActionDefinitions({
		set_value: {
			name: 'Set parameter value',
			description:
				'Write a parameter value, or step it up/down with Relative (increment / decrement). Stays subscribed while this action is on the button (Ember+ style). Value type defaults to Auto from the Ember tree.',
			options: [
				...pathEditorFields(self, true),
				{
					type: 'dropdown',
					id: 'value_type',
					label: 'Value type',
					default: 'auto',
					tooltip: 'Auto uses the type of the parameter value from the Ember tree (after Learn / directory).',
					disableAutoExpression: true,
					choices: [
						{ id: 'auto', label: 'Auto (from Ember tree)' },
						{ id: 'integer', label: 'Integer' },
						{ id: 'real', label: 'Real (float)' },
						{ id: 'boolean', label: 'Boolean' },
						{ id: 'string', label: 'String' },
					],
				},
				{
					type: 'checkbox',
					id: 'toggle',
					label: 'Toggle',
					default: false,
					tooltip: 'Flip boolean / 0↔1 / Off↔On from the last known value. Auto-creates a connection variable.',
					disableAutoExpression: true,
					isVisibleExpression: '!$(options:asEnum) && !$(options:relative)',
				},
				{
					type: 'checkbox',
					id: 'asEnum',
					label: 'Set from Enumeration Value?',
					default: false,
					tooltip: 'Write using the enumeration label (e.g. Off / On) instead of a numeric index.',
					disableAutoExpression: true,
					isVisibleExpression: '!$(options:toggle) && !$(options:relative)',
				},
				{
					type: 'textinput',
					id: 'enumValue',
					label: 'Enumeration',
					default: '',
					useVariables: true,
					tooltip: 'Must match a Glow enumeration label.',
					isVisibleExpression: '!!$(options:asEnum)',
				},
				{
					type: 'checkbox',
					id: 'relative',
					label: 'Relative (increment / decrement)',
					default: false,
					tooltip:
						'Each press adds Value to the current parameter (positive = up, negative = down). If the next value would pass Range min/max, the press is ignored so the step lattice stays intact (no soft clamp to the limit). Example: Value 1.5, max 10, at 9.5 → further +steps do nothing. Learn fills Range from the Ember parameter and keeps Relative on. Creates a connection variable automatically.',
					disableAutoExpression: true,
					isVisibleExpression: '!$(options:toggle) && !$(options:asEnum)',
				},
				...rangeFields(),
				{
					type: 'textinput',
					id: 'factor',
					label: 'Factor',
					default: '1',
					useVariables: true,
					tooltip:
						'Override Glow Factor for this write (display → wire). Default 1 uses tree Factor when factorise is on.',
					isVisibleExpression:
						'!$(options:toggle) && !$(options:asEnum) && ($(options:value_type) == "integer" || $(options:value_type) == "auto")',
				},
				{
					type: 'checkbox',
					id: 'useVar',
					label: 'Use Variable?',
					default: false,
					disableAutoExpression: true,
					isVisibleExpression: '!$(options:toggle) && !$(options:asEnum)',
				},
				{
					type: 'textinput',
					id: 'value',
					label: 'Value',
					default: '0',
					tooltip:
						'Absolute write when Relative is off. With Relative on: step size each press (display units) — positive increments, negative decrements. Boolean: true/false or 1/0.',
					useVariables: false,
					disableAutoExpression: true,
					isVisibleExpression: '!$(options:useVar) && !$(options:toggle) && !$(options:asEnum)',
				},
				{
					type: 'textinput',
					id: 'valueVar',
					label: 'Value',
					default: '0',
					useVariables: true,
					tooltip:
						'Same as Value: absolute write, or Relative step size (positive = up, negative = down). Companion variables allowed.',
					isVisibleExpression: '!!$(options:useVar) && !$(options:toggle) && !$(options:asEnum)',
				},
				{
					type: 'checkbox',
					id: 'parseEscapeChars',
					label: 'Parse escape characters',
					default: true,
					tooltip: 'Parse \\n \\r \\t in string values.',
					isVisibleExpression: '$(options:value_type) == "string"',
				},
				{
					type: 'checkbox',
					id: 'variable',
					label: 'Auto Create Variable',
					default: false,
					tooltip: 'Create a connection variable for this path while the action is present.',
					isVisibleExpression: '!$(options:relative) && !$(options:toggle) && !$(options:asEnum)',
				},
			],
			optionsToMonitorForSubscribe: [...pathSubscribeOptions],
			skipUnsubscribeOnOptionsChange: true,
			learnTimeout: 5000,
			learn: async (action) => learnSetValueResult(self, action.options),
			subscribe: subscribePath,
			callback: async (action) => {
				const opts = action.options as Record<string, unknown>
				const path = resolveEventPath(opts)
				if (!path) {
					self.log('error', 'Set value needs a parameter path (Learn or Path from String).')
					return
				}

				if (opts.toggle) {
					self.enqueueWrite(() => self.toggleParameter(path))
					return
				}

				let valueText = opts.useVar ? optStr(opts.valueVar) : optStr(opts.value)

				if (opts.asEnum) {
					valueText = optStr(opts.enumValue)
				}

				if (opts.parseEscapeChars !== false && optStr(opts.value_type) === 'string') {
					valueText = parseEscapeCharacters(valueText)
				}

				let factorOverride: number | undefined
				const factorNum = Number(optStr(opts.factor))
				if (Number.isFinite(factorNum) && factorNum !== 0) factorOverride = factorNum

				self.enqueueWrite(() =>
					self.setParameterValue(path, valueText, optStr(opts.value_type) || 'auto', {
						relative: Boolean(opts.relative),
						clamp: clampFromOptions(opts),
						factorOverride,
						asEnum: Boolean(opts.asEnum),
					}),
				)
			},
		},
		toggle: {
			name: 'Toggle parameter',
			description: 'Flip a parameter (boolean / 0↔1 / Off↔On). Keeps the path subscribed while on the button.',
			options: [
				...pathEditorFields(self, true),
				{
					type: 'checkbox',
					id: 'variable',
					label: 'Auto Create Variable',
					default: true,
				},
			],
			optionsToMonitorForSubscribe: [...pathSubscribeOptions],
			skipUnsubscribeOnOptionsChange: true,
			learnTimeout: 5000,
			learn: async (action) => {
				const learned = await learnPathResult(self, action.options)
				return { ...learned, variable: true }
			},
			subscribe: subscribePath,
			callback: async (action) => {
				const path = resolveEventPath(action.options)
				if (!path) return
				self.enqueueWrite(() => self.toggleParameter(path))
			},
		},
		add_monitor_path: {
			name: 'Add path to monitor list (setup)',
			description:
				'SETUP ONLY — not for show use. Browse/Learn a parameter, then press once to append it to connection “Paths to parameters to monitor”. After that the path stays subscribed and gets $(ember:val_…) without this button. Put this on a hidden utility page; do not press it during a show.',
			options: [
				{
					type: 'static-text',
					id: 'setup_help',
					label: 'How to use (read this)',
					value:
						'This is a setup tool, not a live control.\n\n' +
						'1) Put this action on a utility / unused page (not your show surface).\n' +
						'2) Use Browse + Learn Values to walk the Ember tree and select a parameter (same as on Set).\n' +
						'3) Press the button ONCE to add that wire path to “Paths to parameters to monitor” in the connection config.\n' +
						'4) You can then delete this button — monitoring continues from the config list.\n\n' +
						'Do not press repeatedly in a show. Duplicate paths are ignored. Prefer Learn on Set/Toggle when you only need a control button.',
				},
				...pathEditorFields(self, false),
			],
			learnTimeout: 5000,
			learn: async (action) => learnPathResult(self, action.options),
			callback: async (action) => {
				const path = resolveEventPath(action.options)
				if (!path) {
					self.log('error', 'Add to monitor: Learn a parameter (or Path from String) first, then press once.')
					return
				}
				self.addPathToMonitorList(path)
			},
		},
	})
}
