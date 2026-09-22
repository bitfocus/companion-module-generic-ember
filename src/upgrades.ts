import type {
	CompanionStaticUpgradeProps,
	CompanionStaticUpgradeResult,
	CompanionStaticUpgradeScript,
	CompanionUpgradeContext,
} from '@companion-module/base'
import type { ModuleConfig } from './config.js'
import { extractEmberPath, isEmberWirePath, storedBrowseNavOrIdle } from './path-choices.js'
import { optionText, parseMonitorPathList } from './util.js'

type UpgradeScript = CompanionStaticUpgradeScript<ModuleConfig>
type UpgradeProps = CompanionStaticUpgradeProps<ModuleConfig, undefined>
type UpgradeResult = CompanionStaticUpgradeResult<ModuleConfig, undefined>

function emptyUpgradeResult(): UpgradeResult {
	return {
		updatedConfig: null,
		updatedActions: [],
		updatedFeedbacks: [],
	}
}

/**
 * UX alignment with Ember+:
 * - Convert Subscribe parameter → Set parameter value (Auto Create Variable)
 * - Drop Unsubscribe parameter actions (mapped to inert set_value)
 * - Ensure Path from String fields exist on migrated entities
 * - Default new config fields
 */
const upgradeConfigAndPathFields: UpgradeScript = (
	_context: CompanionUpgradeContext<ModuleConfig>,
	props: UpgradeProps,
): UpgradeResult => {
	const result = emptyUpgradeResult()

	if (props.config) {
		const cfg = { ...props.config }
		let changed = false
		if (cfg.monitoredParametersString === undefined) {
			cfg.monitoredParametersString = ''
			changed = true
		}
		if (cfg.persistedWantedPaths === undefined) {
			cfg.persistedWantedPaths = ''
			changed = true
		}
		if (cfg.factoriseParameters === undefined) {
			cfg.factoriseParameters = true
			changed = true
		}
		if (changed) result.updatedConfig = cfg
	}

	for (const action of props.actions) {
		const opts = action.options as Record<string, unknown>

		if (action.actionId === 'unsubscribe') {
			action.actionId = 'set_value'
			Object.assign(opts, {
				usePathVar: false,
				pathVar: optionText(opts.pathVar ?? opts.path),
				variable: false,
				value: '0',
				valueVar: '0',
				useVar: false,
				relative: false,
				toggle: false,
				asEnum: false,
				enumValue: '',
				parseEscapeChars: true,
				factor: '1',
				value_type: 'auto',
				range_min: '',
				range_max: '',
			})
			result.updatedActions.push(action)
			continue
		}

		if (action.actionId === 'subscribe') {
			const pathRaw = optionText(opts.path)
			const ember = optionText(opts.ember_path)
			const wire = (ember && isEmberWirePath(ember) ? ember : '') || extractEmberPath(pathRaw) || ember
			action.actionId = 'set_value'
			Object.assign(opts, {
				path: wire || pathRaw,
				pathVar: pathRaw,
				usePathVar: false,
				ember_path: wire,
				variable: true,
				value: '0',
				valueVar: '0',
				useVar: false,
				relative: false,
				toggle: false,
				asEnum: false,
				enumValue: '',
				parseEscapeChars: true,
				factor: '1',
				value_type: 'auto',
				range_min: '',
				range_max: '',
			})
			result.updatedActions.push(action)
			continue
		}

		if (action.actionId === 'set_value' || action.actionId === 'toggle') {
			const pathRaw = optionText(opts.path)
			const ember = optionText(opts.ember_path)
			const wire = (ember && isEmberWirePath(ember) ? ember : '') || extractEmberPath(pathRaw) || ember
			let changed = false
			if (opts.usePathVar === undefined) {
				opts.usePathVar = false
				changed = true
			}
			if (opts.pathVar === undefined) {
				opts.pathVar = pathRaw
				changed = true
			}
			if (wire && opts.path !== wire && !opts.usePathVar) {
				opts.path = wire
				changed = true
			}
			if (action.actionId === 'set_value') {
				const defaults: Record<string, string | boolean> = {
					variable: false,
					useVar: false,
					relative: false,
					toggle: false,
					asEnum: false,
					enumValue: '',
					parseEscapeChars: true,
					factor: '1',
					valueVar: optionText(opts.value, '0'),
					range_min: '',
					range_max: '',
				}
				for (const [k, v] of Object.entries(defaults)) {
					if (opts[k] === undefined) {
						opts[k] = v
						changed = true
					}
				}
			} else if (opts.variable === undefined) {
				opts.variable = true
				changed = true
			}
			if (changed) result.updatedActions.push(action)
		}
	}

	for (const feedback of props.feedbacks) {
		const opts = feedback.options as Record<string, unknown>
		const pathRaw = optionText(opts.path)
		const ember = optionText(opts.ember_path)
		const wire = (ember && isEmberWirePath(ember) ? ember : '') || extractEmberPath(pathRaw) || ember
		let changed = false
		if (opts.usePathVar === undefined) {
			opts.usePathVar = false
			changed = true
		}
		if (opts.pathVar === undefined) {
			opts.pathVar = pathRaw
			changed = true
		}
		if (wire && opts.path !== wire && !opts.usePathVar) {
			opts.path = wire
			changed = true
		}
		if (feedback.feedbackId === 'parameter_value_display' && opts.asEnum === undefined) {
			opts.asEnum = false
			changed = true
		}
		if (feedback.feedbackId === 'parameter_value' && opts.parseEscapeChars === undefined) {
			opts.parseEscapeChars = true
			changed = true
		}
		if (changed) result.updatedFeedbacks.push(feedback)
	}

	return result
}

/** Persist wire paths from existing actions/feedbacks so reload can re-subscribe. */
const upgradeHarvestWantedPaths: UpgradeScript = (
	_context: CompanionUpgradeContext<ModuleConfig>,
	props: UpgradeProps,
): UpgradeResult => {
	const result = emptyUpgradeResult()
	if (!props.config) return result

	const cfg = { ...props.config }
	const harvested = new Set<string>(parseMonitorPathList(cfg.persistedWantedPaths).filter((p) => isEmberWirePath(p)))
	const harvestOpts = (opts: Record<string, unknown>): void => {
		for (const raw of [optionText(opts.ember_path), optionText(opts.path), optionText(opts.pathVar)]) {
			const wire = (isEmberWirePath(raw) ? raw : '') || extractEmberPath(raw)
			if (wire && isEmberWirePath(wire)) harvested.add(wire)
		}
	}
	for (const action of props.actions) harvestOpts(action.options)
	for (const feedback of props.feedbacks) harvestOpts(feedback.options)

	const harvestedJoined = [...harvested].sort().join('\n')
	let changed = false
	if (cfg.persistedWantedPaths === undefined) {
		cfg.persistedWantedPaths = harvestedJoined
		changed = true
	} else if (harvestedJoined && harvestedJoined !== cfg.persistedWantedPaths) {
		cfg.persistedWantedPaths = harvestedJoined
		changed = true
	}
	if (changed) result.updatedConfig = cfg
	return result
}

/** Stable Browse field id `nav` + wire path as registered path choice id. */
const upgradeStableBrowseNav: UpgradeScript = (
	_context: CompanionUpgradeContext<ModuleConfig>,
	props: UpgradeProps,
): UpgradeResult => {
	const result = emptyUpgradeResult()

	const migrate = (opts: Record<string, unknown>): boolean => {
		let changed = false
		if (opts.nav === undefined || opts.nav === null || opts.nav === '') {
			let fromLegacy: unknown
			for (const [k, v] of Object.entries(opts)) {
				if (k.startsWith('nav_') && v !== undefined && v !== null && optionText(v) !== '') {
					fromLegacy = v
				}
			}
			opts.nav = fromLegacy ?? '__pick__'
			changed = true
		}
		for (const k of Object.keys(opts)) {
			if (k.startsWith('nav_')) {
				delete opts[k]
				changed = true
			}
		}
		const pathRaw = optionText(opts.path)
		const ember = optionText(opts.ember_path)
		const wire = (ember && isEmberWirePath(ember) ? ember : '') || extractEmberPath(pathRaw) || ember
		if (wire && isEmberWirePath(wire) && opts.path !== wire && !opts.usePathVar) {
			opts.path = wire
			opts.ember_path = wire
			changed = true
		}
		return changed
	}

	for (const action of props.actions) {
		if (migrate(action.options)) result.updatedActions.push(action)
	}
	for (const feedback of props.feedbacks) {
		if (migrate(feedback.options)) result.updatedFeedbacks.push(feedback)
	}
	return result
}

/** Increment / Decrement → Set parameter value + Relative (Ember+ style). */
const upgradeIncDecToRelative: UpgradeScript = (
	_context: CompanionUpgradeContext<ModuleConfig>,
	props: UpgradeProps,
): UpgradeResult => {
	const result = emptyUpgradeResult()

	for (const action of props.actions) {
		if (action.actionId !== 'increment' && action.actionId !== 'decrement') continue
		const opts = action.options as Record<string, unknown>
		const stepRaw = Number(opts.step ?? 1)
		const step = Number.isFinite(stepRaw) && stepRaw !== 0 ? Math.abs(stepRaw) : 1
		const delta = action.actionId === 'decrement' ? -step : step
		const pathRaw = optionText(opts.path)
		const ember = optionText(opts.ember_path)
		const wire = (ember && isEmberWirePath(ember) ? ember : '') || extractEmberPath(pathRaw) || ember

		action.actionId = 'set_value'
		Object.assign(opts, {
			path: wire || pathRaw,
			pathVar: optionText(opts.pathVar ?? pathRaw),
			usePathVar: Boolean(opts.usePathVar),
			ember_path: wire || ember,
			relative: true,
			toggle: false,
			asEnum: false,
			enumValue: '',
			useVar: false,
			value: String(delta),
			valueVar: String(delta),
			value_type: 'auto',
			factor: optionText(opts.factor, '1'),
			parseEscapeChars: true,
			variable: opts.variable !== false,
			range_min: optionText(opts.range_min),
			range_max: optionText(opts.range_max),
		})
		delete opts.step
		result.updatedActions.push(action)
	}

	return result
}

/** Parameter value equals → Parameter Equals String (duplicate removed). */
const upgradeParameterValueEquals: UpgradeScript = (
	_context: CompanionUpgradeContext<ModuleConfig>,
	props: UpgradeProps,
): UpgradeResult => {
	const result = emptyUpgradeResult()

	for (const feedback of props.feedbacks) {
		if (feedback.feedbackId !== 'parameter_value') continue
		feedback.feedbackId = 'parameter_equals_string'
		const opts = feedback.options as Record<string, unknown>
		if (opts.parseEscapeChars === undefined) opts.parseEscapeChars = true
		result.updatedFeedbacks.push(feedback)
	}

	return result
}

/** Invalid Browse `nav` (empty, NBSP, leftover labels) → idle `__pick__`. */
const upgradeIdleJunkBrowseNav: UpgradeScript = (
	_context: CompanionUpgradeContext<ModuleConfig>,
	props: UpgradeProps,
): UpgradeResult => {
	const result = emptyUpgradeResult()

	const migrateNav = (opts: Record<string, unknown>): boolean => {
		const next = storedBrowseNavOrIdle(opts.nav)
		if (opts.nav === next) return false
		opts.nav = next
		return true
	}

	for (const action of props.actions) {
		if (migrateNav(action.options)) result.updatedActions.push(action)
	}
	for (const feedback of props.feedbacks) {
		if (migrateNav(feedback.options)) result.updatedFeedbacks.push(feedback)
	}

	return result
}

export const UpgradeScripts: UpgradeScript[] = [
	upgradeConfigAndPathFields,
	upgradeHarvestWantedPaths,
	upgradeStableBrowseNav,
	upgradeIncDecToRelative,
	upgradeParameterValueEquals,
	upgradeIdleJunkBrowseNav,
]
