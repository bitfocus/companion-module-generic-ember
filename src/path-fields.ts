import type { SomeCompanionFeedbackInputField } from '@companion-module/base'
import type ModuleInstance from './main.js'
import {
	browseIdleChoiceId,
	browseNavFieldId,
	buildBrowseChoices,
	buildRegisteredPathChoices,
	BROWSE_FIELD_TOOLTIP,
	BROWSE_HELP_TEXT,
	REGISTERED_NONE_ID,
} from './path-choices.js'

/** Shared Browse + registered path + Path from String fields (Ember+ layout + our Browse). */
export function pathEditorFields(self: ModuleInstance, writeableOnly = false): SomeCompanionFeedbackInputField[] {
	const navId = browseNavFieldId(self.browseGeneration)
	const browseChoices = buildBrowseChoices(self.tree, self.browsePath, self.browseFolderStatus)
	const registered = buildRegisteredPathChoices(self.registeredPaths, self.tree, writeableOnly)
	const location = self.browsePathLabel
	const idle = browseIdleChoiceId()

	return [
		{
			type: 'static-text' as const,
			id: 'browse_info',
			label: 'Tree Navigation',
			value: BROWSE_HELP_TEXT,
		},
		{
			type: 'dropdown' as const,
			id: navId,
			label: `Browse (${location})`,
			default: idle,
			tooltip: BROWSE_FIELD_TOOLTIP,
			choices: browseChoices,
			// allowCustom: Companion otherwise label-filters the list. No regex: leftover
			// empty/NBSP/labels used to fail parse and block Set (Browse is editor-only).
			allowCustom: true,
			minChoicesForSearch: 1000000,
		},
		{
			type: 'dropdown' as const,
			id: 'path' as const,
			label: 'Select registered path',
			default: registered.find((c) => c.id && c.id !== REGISTERED_NONE_ID)?.id ?? REGISTERED_NONE_ID,
			tooltip:
				'Registered parameters (choice id = wire path C1.…P1; label is readable). Use Path from String to type or paste.',
			choices: registered,
			allowCustom: true,
			isVisibleExpression: '!$(options:usePathVar)',
		},
		{
			type: 'checkbox' as const,
			id: 'usePathVar' as const,
			label: 'Path from String',
			default: false,
			// API 2.x: fields referenced by isVisibleExpression must disable auto-expression.
			disableAutoExpression: true,
		},
		{
			type: 'textinput' as const,
			id: 'pathVar' as const,
			label: 'Path',
			default: '',
			tooltip: 'Wire path C1.…P1, or friendly text with brackets: …/Value(P1) [C1.…P1]. Companion variables supported.',
			useVariables: true,
			isVisibleExpression: '!!$(options:usePathVar)',
		},
		{
			type: 'textinput' as const,
			id: 'ember_path' as const,
			label: 'Ember path',
			default: '',
			tooltip: 'Technical Glow path (C1.C1.P2). Hidden — used on the wire.',
			useVariables: false,
			disableAutoExpression: true,
			isVisibleExpression: 'false',
		},
	]
}
