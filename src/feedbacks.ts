import type ModuleInstance from './main.js'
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
import {
	comparitorOptions,
	NumberComparitor,
	optionText,
	parseEscapeCharacters,
	substituteEscapeCharacters,
} from './util.js'
import { formatEmberLearnValue, toDisplayNumber } from './ember/values.js'

export type FeedbacksSchema = {
	parameter_equals_string: {
		type: 'boolean'
		options: Record<string, string | number | boolean | undefined>
	}
	parameter_compare: {
		type: 'boolean'
		options: Record<string, string | number | boolean | undefined>
	}
	parameter_true: {
		type: 'boolean'
		options: Record<string, string | number | boolean | undefined>
	}
	parameter_enum_equals: {
		type: 'boolean'
		options: Record<string, string | number | boolean | undefined>
	}
	parameter_value_display: {
		type: 'value'
		options: Record<string, string | number | boolean | undefined>
	}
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
		// path choice id must be the wire path (matches registered dropdown).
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

export function UpdateFeedbacks(self: ModuleInstance): void {
	/**
	 * Companion module-base 2.x (Companion 5): feedbacks have unsubscribe only — no subscribe hook.
	 * Do not call context.parseVariablesInString (removed in API 2.0; Ember+ on base 1.14 still has it).
	 * Variables in textinputs with useVariables:true are pre-parsed by Companion.
	 * Do not A-33 / drop wanted paths on remount.
	 */
	const unsubscribeFb = async (feedback: { id: string }): Promise<void> => {
		self.unbindFeedbackPath(feedback.id)
	}

	const pathFromFeedback = (feedback: { id: string; options: Record<string, unknown> }): string =>
		self.resolveFeedbackPathOrFallback(feedback.id, feedback.options)

	self.setFeedbackDefinitions({
		parameter_equals_string: {
			type: 'boolean',
			name: 'Parameter Equals String',
			description: 'True when the parameter matches the text (enumeration name, formatted display, or raw value).',
			defaultStyle: {
				bgcolor: 0xffffff,
				color: 0x000000,
			},
			options: [
				...pathEditorFields(self, false),
				{
					type: 'textinput',
					id: 'value',
					label: 'Value',
					default: '',
					useVariables: true,
					multiline: true,
				},
				{
					type: 'checkbox',
					id: 'parseEscapeChars',
					label: 'Parse escape characters',
					default: true,
				},
			],
			learnTimeout: 5000,
			learn: async (feedback) => {
				const learned = await learnPathResult(self, feedback.options)
				const node = self.tree.get(String(learned.ember_path ?? ''))
				let value =
					node?.value !== undefined
						? formatEmberLearnValue(
								node.value,
								self.config.factoriseParameters !== false ? node : { ...node, factor: undefined },
							)
						: optStr(feedback.options.value)
				if (feedback.options.parseEscapeChars !== false) value = substituteEscapeCharacters(value)
				return { ...learned, value }
			},
			unsubscribe: unsubscribeFb,
			callback: async (feedback) => {
				const path = pathFromFeedback(feedback)
				if (path) self.ensureFeedbackParameter(feedback.id, path, true)
				let expected = optStr(feedback.options.value)
				if (feedback.options.parseEscapeChars !== false) expected = parseEscapeCharacters(expected)
				return self.parameterValueEquals(path, expected)
			},
		},
		parameter_compare: {
			type: 'boolean',
			name: 'Parameter Compare Number',
			description: 'Compare the current numeric parameter value (Ember+ style).',
			defaultStyle: {
				bgcolor: 0xffffff,
				color: 0x000000,
			},
			options: [
				...pathEditorFields(self, false),
				{
					type: 'dropdown',
					id: 'comparitor',
					label: 'Comparitor',
					default: NumberComparitor.Equal,
					choices: [...comparitorOptions],
				},
				{
					type: 'checkbox',
					id: 'useVar',
					label: 'Use Variable?',
					default: false,
					disableAutoExpression: true,
				},
				{
					type: 'textinput',
					id: 'value',
					label: 'Value',
					default: '0',
					useVariables: false,
					disableAutoExpression: true,
					isVisibleExpression: '!$(options:useVar)',
				},
				{
					type: 'textinput',
					id: 'valueVar',
					label: 'Value',
					default: '0',
					useVariables: true,
					isVisibleExpression: '!!$(options:useVar)',
				},
			],
			learnTimeout: 5000,
			learn: async (feedback) => {
				const learned = await learnPathResult(self, feedback.options)
				const node = self.tree.get(String(learned.ember_path ?? ''))
				const n =
					node?.value !== undefined && typeof node.value === 'number'
						? self.config.factoriseParameters !== false
							? toDisplayNumber(node.value, node.factor)
							: node.value
						: Number(feedback.options.value ?? 0)
				return { ...learned, value: String(n), valueVar: String(n), useVar: false }
			},
			unsubscribe: unsubscribeFb,
			callback: async (feedback) => {
				const path = pathFromFeedback(feedback)
				if (path) self.ensureFeedbackParameter(feedback.id, path, true)
				const raw = feedback.options.useVar ? optStr(feedback.options.valueVar) : optStr(feedback.options.value)
				const target = Number(raw)
				return self.parameterCompareNumber(
					path,
					(feedback.options.comparitor as NumberComparitor) ?? NumberComparitor.Equal,
					target,
				)
			},
		},
		parameter_true: {
			type: 'boolean',
			name: 'Parameter True',
			description: 'True when the parameter value is truthy (Ember+ style).',
			defaultStyle: {
				bgcolor: 0xffffff,
				color: 0x000000,
			},
			options: pathEditorFields(self, false),
			learnTimeout: 5000,
			learn: async (feedback) => learnPathResult(self, feedback.options),
			unsubscribe: unsubscribeFb,
			callback: async (feedback) => {
				const path = pathFromFeedback(feedback)
				if (path) self.ensureFeedbackParameter(feedback.id, path, true)
				return self.parameterIsTruthy(path)
			},
		},
		parameter_enum_equals: {
			type: 'boolean',
			name: 'Parameter ENUM Equals String',
			description: 'Compare the current enumeration label to a string (Ember+ style).',
			defaultStyle: {
				bgcolor: 0xffffff,
				color: 0x000000,
			},
			options: [
				...pathEditorFields(self, false),
				{
					type: 'textinput',
					id: 'value',
					label: 'Value',
					default: '',
					useVariables: true,
				},
			],
			learnTimeout: 5000,
			learn: async (feedback) => {
				const learned = await learnPathResult(self, feedback.options)
				const node = self.tree.get(String(learned.ember_path ?? ''))
				const value =
					node?.value !== undefined ? formatEmberLearnValue(node.value, node) : optStr(feedback.options.value)
				return { ...learned, value }
			},
			unsubscribe: unsubscribeFb,
			callback: async (feedback) => {
				const path = pathFromFeedback(feedback)
				if (path) self.ensureFeedbackParameter(feedback.id, path, true)
				return self.parameterEnumEquals(path, optStr(feedback.options.value))
			},
		},
		parameter_value_display: {
			type: 'value',
			name: 'Parameter Value',
			description:
				'Stores the current parameter value in a local variable (put $(local:…) on the button text). Keeps the path subscribed. Connection variables $(ember:val_…) are also published for wanted paths.',
			options: [
				...pathEditorFields(self, false),
				{
					type: 'checkbox',
					id: 'asEnum',
					label: 'Return ENUM',
					default: false,
					tooltip: 'For enumeration parameters, return the label instead of the index.',
					disableAutoExpression: true,
				},
				{
					type: 'static-text',
					id: 'info',
					label: '',
					value:
						'Put the value on the button via a local variable from this feedback, or use the connection variable $(ember:val_C1_…) / $(ember:last_value).',
				},
			],
			learnTimeout: 5000,
			learn: async (feedback) => learnPathResult(self, feedback.options),
			unsubscribe: unsubscribeFb,
			callback: async (feedback) => {
				const path = pathFromFeedback(feedback)
				if (path) self.ensureFeedbackParameter(feedback.id, path, false)
				else return self.getLastValueText()

				if (feedback.options.asEnum) {
					const enumLabel = self.getParameterEnumLabel(path)
					if (enumLabel) return enumLabel
				}
				const text = self.getParameterValueText(path)
				return text || self.getLastValueText()
			},
		},
	})
}
