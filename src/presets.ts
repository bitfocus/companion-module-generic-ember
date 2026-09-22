import type ModuleInstance from './main.js'
import { browseIdleChoiceId, browseNavFieldId, REGISTERED_NONE_ID } from './path-choices.js'

export function UpdatePresets(self: ModuleInstance): void {
	const navId = browseNavFieldId()
	self.setPresetDefinitions(
		[
			{
				id: 'setup',
				name: 'Setup / utility',
				description:
					'Tools for discovering Ember paths. Not for the show surface — Learn, press once, then remove if you like.',
				definitions: ['add_monitor_path'],
			},
		],
		{
			add_monitor_path: {
				type: 'simple',
				name: 'Add path to monitor (setup) — Learn then press once; not for show',
				keywords: ['setup', 'monitor', 'browse', 'learn', 'utility'],
				style: {
					text: 'SETUP\nAdd to\nmonitor',
					size: 'auto',
					color: 0xffffff,
					bgcolor: 0x444444,
				},
				steps: [
					{
						down: [
							{
								actionId: 'add_monitor_path',
								options: {
									[navId]: browseIdleChoiceId(),
									path: REGISTERED_NONE_ID,
									usePathVar: false,
									pathVar: '',
									ember_path: '',
								},
							},
						],
						up: [],
					},
				],
				feedbacks: [],
			},
		},
	)
}
