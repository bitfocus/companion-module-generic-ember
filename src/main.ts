import { InstanceBase, InstanceStatus, type SomeCompanionConfigField } from '@companion-module/base'
import { GetConfigFields, parseTcpPort, type ModuleConfig } from './config.js'
import { normalizeTargetHost } from './host.js'
import { UpdateVariableDefinitions, emberPathToVariableId, type VariablesSchema } from './variables.js'
import { UpgradeScripts } from './upgrades.js'
import { UpdateActions, type ActionsSchema } from './actions.js'
import { UpdateFeedbacks, type FeedbacksSchema } from './feedbacks.js'
import { UpdatePresets } from './presets.js'
import { EmberClient } from './ember/client.js'
import {
	collectParameterNodes,
	collectValuedNodes,
	decodeEmberFrameTree,
	flattenTree,
	formatNodeLine,
	parsePathString,
	pathToString,
	summarizeTree,
	type EmberPathSegment,
} from './ember/directory.js'
import { EmberTreeState } from './ember/tree.js'
import { BerClass } from './ember/constants.js'
import {
	emberValueEqualsDisplay,
	formatEmberDisplay,
	formatEmberLearnValue,
	formatEmberValue,
	glowFactor,
	inferEmberValueType,
	lookupEnumerationLabelForExport,
	parseUserValueForSet,
	resolveParameterPath,
	toDisplayNumber,
	toWireNumber,
	type EmberValueType,
} from './ember/values.js'
import {
	BROWSE_EMPTY_ID,
	BROWSE_PARENT_ID,
	BROWSE_QUICK_PARENT_ID,
	BROWSE_QUICK_ROOT_ID,
	BROWSE_ROOT_ID,
	BROWSE_SEP_UP_ID,
	browseIdleChoiceId,
	browseNavFieldId,
	formatBrowsePath,
	formatPathSaved,
	friendlyPath,
	isEmberWirePath,
	parentBrowsePath,
	resolveEventPath,
} from './path-choices.js'
import { NumberComparitor, WriteQueue, compareNumber, optionText, parseMonitorPathList } from './util.js'

export type ModuleSchema = {
	config: ModuleConfig
	secrets: undefined
	actions: ActionsSchema
	feedbacks: FeedbacksSchema
	variables: VariablesSchema
}

export { UpgradeScripts }

export default class ModuleInstance extends InstanceBase {
	config!: ModuleConfig
	#client: EmberClient | undefined
	#tree = new EmberTreeState()
	#lastDirectoryPath = '(none)'
	#lastValuePath = ''
	#lastValue = ''
	/** Paths currently subscribed on the wire. */
	#subscribed = new Set<string>()
	/** Paths we intend to keep subscribed (survive peer restart / reconnect). */
	#wantedPaths = new Set<string>()
	/** Skip full reconnect when saveConfig only wrote persistedWantedPaths. */
	#suppressConfigApply = false
	#persistWantedTimer: ReturnType<typeof setTimeout> | null = null
	/** Ref-count for action/feedback/monitor registrations. */
	#pathRefs = new Map<string, number>()
	/** Paths that expose connection variables (`val_…`). */
	#variablePaths = new Set<string>()
	/** Paths from config monitor list (always kept). */
	#monitorPaths = new Set<string>()
	/** Feedback id → path for release on unsubscribe. */
	#feedbackPaths = new Map<string, string>()
	#writeQueue = new WriteQueue()
	#knownPathCount = 0
	#browsePath = ''
	#browseGeneration = 0
	#directoryFetched = new Set<string>()
	#browseLoadingFor: string | null = null
	#isRecordingActions = false
	#loggedRecordingAction = false
	/** Avoid setVariableDefinitions spam (remounts / freezes local-variable feedbacks). */
	#lastVarDefKey = ''
	/** Coalesce rapid value updates into one feedback check (AbortSignal-friendly). */
	#feedbackCheckTimer: ReturnType<typeof setTimeout> | null = null
	/** Debounce action/feedback remount after tree names/format arrive. */
	#pathPickerRefreshTimer: ReturnType<typeof setTimeout> | null = null
	#directoryWaiters: Array<{
		/** Path we asked for ('' = root). Waiter resolves only when this path (or a child) appears in a frame. */
		expectPath: string
		sizeBefore: number
		resolve: () => void
		timer: NodeJS.Timeout
	}> = []

	constructor(internal: unknown) {
		super(internal)
	}

	/** Companion Action Recorder start/stop — only then may recordAction be called. */
	handleStartStopRecordActions(isRecording: boolean): void {
		this.#isRecordingActions = isRecording
		this.#loggedRecordingAction = false
		this.log('info', isRecording ? 'Action Recorder: recording started' : 'Action Recorder: recording stopped')
	}

	get tree(): EmberTreeState {
		return this.#tree
	}

	get browsePath(): string {
		return this.#browsePath
	}

	get browsePathLabel(): string {
		return this.#browsePath ? friendlyPath(this.#tree, this.#browsePath) : 'root'
	}

	get browseGeneration(): number {
		return this.#browseGeneration
	}

	get browseFolderStatus(): { loading: boolean; fetched: boolean } {
		return {
			loading: this.#browseLoadingFor === this.#browsePath,
			fetched: this.#directoryFetched.has(this.#browsePath),
		}
	}

	/** Registered / monitored / sticky paths for Ember+-style dropdowns.
	 * Include config sticky+monitor even before live wanted is rebuilt — otherwise an empty
	 * choice list (esp. with allowCustom false) can wipe Learn'd paths off buttons on reload.
	 */
	get registeredPaths(): string[] {
		const set = new Set<string>([
			...this.#wantedPaths,
			...this.#subscribed,
			...this.#monitorPaths,
			...this.#variablePaths,
			...parseMonitorPathList(this.config?.monitoredParametersString ?? ''),
			...parseMonitorPathList(this.config?.persistedWantedPaths ?? ''),
		])
		return [...set].filter((p) => isEmberWirePath(p)).sort()
	}

	async init(config: ModuleConfig): Promise<void> {
		this.config = config
		// Do not setActionDefinitions before applyConfig/seed — empty choices can wipe button paths.
		await this.#applyConfig(config)
		this.updatePresets()
	}

	async destroy(): Promise<void> {
		if (this.#persistWantedTimer) clearTimeout(this.#persistWantedTimer)
		this.#stopClient()
		this.updateStatus(InstanceStatus.Disconnected)
		this.log('debug', 'destroy')
	}

	async configUpdated(config: ModuleConfig): Promise<void> {
		if (this.#suppressConfigApply) {
			this.#suppressConfigApply = false
			const connectionSame =
				config.host === this.config.host &&
				parseTcpPort(config.port) === parseTcpPort(this.config.port) &&
				config.aliveSendTimeout === this.config.aliveSendTimeout &&
				config.aliveRecvTimeout === this.config.aliveRecvTimeout
			const extrasSame =
				config.factoriseParameters === this.config.factoriseParameters &&
				config.logRelatedValueUpdates === this.config.logRelatedValueUpdates
			this.config = config
			// Soft apply: monitor-list / sticky writes without reconnecting.
			// Do NOT re-seed from persistedWantedPaths (orphans); sticky is rewritten from live wanted.
			if (connectionSame && extrasSame) {
				this.#monitorPaths = new Set(
					parseMonitorPathList(config.monitoredParametersString).filter((p) => isEmberWirePath(p)),
				)
				this.#applyMonitorList()
				this.#forceRefreshPathPickers()
				this.updateVariableDefinitions()
				this.#publishVariables()
				return
			}
		}
		await this.#applyConfig(config)
	}

	getConfigFields(): SomeCompanionConfigField[] {
		return GetConfigFields()
	}

	updateActions(): void {
		UpdateActions(this)
	}

	updateFeedbacks(): void {
		UpdateFeedbacks(this)
	}

	updatePresets(): void {
		UpdatePresets(this)
	}

	updateVariableDefinitions(): void {
		const key = [...this.#variablePaths].sort().join('\n')
		if (key === this.#lastVarDefKey) return
		this.#lastVarDefKey = key
		UpdateVariableDefinitions(this, [...this.#variablePaths])
	}

	enqueueWrite(task: () => void): void {
		this.#writeQueue.add(task)
	}

	/**
	 * Append a Glow wire path to config “Paths to parameters to monitor” and subscribe (no reconnect).
	 * Used by the setup action — not a show control.
	 */
	addPathToMonitorList(pathText: string): void {
		const path = pathText.trim()
		if (!isEmberWirePath(path)) {
			this.log('error', `Add to monitor: not a Glow wire path: ${pathText}`)
			return
		}

		const existing = parseMonitorPathList(this.config.monitoredParametersString).filter((p) => isEmberWirePath(p))
		if (existing.includes(path)) {
			this.log('info', `Monitor list already contains ${path}`)
			this.#monitorPaths.add(path)
			this.#applyMonitorList()
			this.#forceRefreshPathPickers()
			this.updateVariableDefinitions()
			this.#publishVariables()
			return
		}

		const nextList = [...existing, path].sort()
		const joined = nextList.join('\n')
		const next: ModuleConfig = { ...this.config, monitoredParametersString: joined }
		this.config = next
		this.#monitorPaths = new Set(nextList)
		this.#applyMonitorList()
		this.#forceRefreshPathPickers()
		this.updateVariableDefinitions()
		this.#publishVariables()
		this.log('info', `Added to Paths to parameters to monitor: ${path}`)

		this.#suppressConfigApply = true
		;(this as unknown as { saveConfig(config: ModuleConfig): void }).saveConfig(next)
	}

	/**
	 * Register interest in a parameter (Ember+ style).
	 * Subscribes on the wire and optionally creates a connection variable.
	 * Idempotent: safe when Companion re-runs action subscribe hooks (e.g. setActionDefinitions).
	 * Does not refresh action/feedback definitions (that caused unsubscribe/subscribe loops).
	 */
	registerParameter(pathText: string, createVariable = false): void {
		const pathStr = this.#normalizeParamPath(pathText)
		if (!pathStr) return

		const isNewWanted = !this.#wantedPaths.has(pathStr)
		this.#wantedPaths.add(pathStr)

		if (!this.#pathRefs.has(pathStr)) {
			this.#pathRefs.set(pathStr, 1)
		}

		let varsChanged = false
		if (createVariable && !this.#variablePaths.has(pathStr)) {
			this.#variablePaths.add(pathStr)
			varsChanged = true
		}

		const wasSubscribed = this.#subscribed.has(pathStr)
		this.#subscribeWire(pathStr)
		// Ember+: connection val_… only when createVariable (Auto Create / Relative / Toggle /
		// asEnum / monitor / boolean feedbacks) — not for every subscribed Set path.
		if (varsChanged) this.updateVariableDefinitions()
		if (!wasSubscribed || varsChanged || isNewWanted) this.#publishVariables()
		// Learn/subscribe adds to registeredPaths after the last Browse remount — without a
		// refresh Companion shows the raw wire id and other buttons miss the new choice.
		if (isNewWanted) this.#schedulePathPickerRefresh()
		this.#schedulePersistWantedPaths()
		// Load Glow format/enumeration if this session never directory-fetched the leaf.
		if (this.#client?.isConnected && !this.#directoryFetched.has(pathStr)) {
			void this.#ensureAncestorsLoaded(pathStr).then(() => {
				this.#publishVariables()
				this.#scheduleFeedbackCheck()
				this.#schedulePathPickerRefresh()
			})
		}
	}

	/**
	 * Drop interest from a feedback path change / removal.
	 * Soft by design (Ember+ style): do **not** A-33 or remove wanted/val_….
	 * Companion remounts and Learn path edits must not kill a subscription still used by
	 * a Set button or another feedback. Orphans are cleared on module reload via sticky rebuild.
	 * Action unsubscribe hooks must also NOT call hard teardown (same remount storms).
	 */
	releaseParameter(pathText: string): void {
		const pathStr = this.#normalizeParamPath(pathText)
		if (!pathStr) return
		if (this.#monitorPaths.has(pathStr)) return
		this.log('debug', `Soft-release ${pathStr} (keeping subscribe / wanted / val_…)`)
	}

	bindFeedbackPath(feedbackId: string, path: string): void {
		const prev = this.#feedbackPaths.get(feedbackId)
		if (prev && prev !== path) this.releaseParameter(prev)
		this.#feedbackPaths.set(feedbackId, path)
	}

	/**
	 * Feedbacks have no Companion subscribe hook in Module API 2.1 — bind from callback
	 * without bumping refs on every checkFeedbacks pass.
	 */
	ensureFeedbackParameter(feedbackId: string, path: string, createVariable: boolean): void {
		const pathStr = this.#normalizeParamPath(path)
		if (!pathStr) return

		const prev = this.#feedbackPaths.get(feedbackId)
		if (prev === pathStr) {
			this.#wantedPaths.add(pathStr)
			if (createVariable && !this.#variablePaths.has(pathStr)) {
				this.#variablePaths.add(pathStr)
				this.updateVariableDefinitions()
				this.#publishVariables()
			}
			// No publishVariables on the hot path — calling setVariableValues inside a
			// feedback callback aborts/re-enters checks and freezes $(local:…) at one value.
			if (!this.#subscribed.has(pathStr)) this.#subscribeWire(pathStr)
			return
		}

		if (prev) this.releaseParameter(prev)
		this.registerParameter(pathStr, createVariable)
		this.#feedbackPaths.set(feedbackId, pathStr)
	}

	/**
	 * Path for a value/boolean feedback when options were wiped after reload.
	 * Prefers the last bound path, then sole wanted path, then last value path.
	 */
	resolveFeedbackPathOrFallback(feedbackId: string, options: Record<string, unknown>): string {
		const fromOpts = resolveEventPath(options)
		if (fromOpts) return fromOpts
		const ember = optionText(options.ember_path).trim()
		if (ember && isEmberWirePath(ember)) return ember
		const bound = this.#feedbackPaths.get(feedbackId)
		if (bound) return bound
		if (this.#wantedPaths.size === 1) return [...this.#wantedPaths][0]
		if (this.#lastValuePath && this.#wantedPaths.has(this.#lastValuePath)) return this.#lastValuePath
		return ''
	}

	unbindFeedbackPath(feedbackId: string): string {
		const path = this.#feedbackPaths.get(feedbackId) ?? ''
		this.#feedbackPaths.delete(feedbackId)
		return path
	}

	/** @deprecated Prefer registerParameter — kept for clarity in logs. */
	subscribeParameter(pathText: string): void {
		this.registerParameter(pathText, true)
	}

	/** Hard drop (rare). Prefer soft releaseParameter for feedback remounts. */
	unsubscribeParameter(pathText: string): void {
		const pathStr = this.#normalizeParamPath(pathText)
		if (!pathStr) return
		if (this.#monitorPaths.has(pathStr)) return

		this.#pathRefs.delete(pathStr)
		this.#variablePaths.delete(pathStr)
		this.#wantedPaths.delete(pathStr)
		this.#unsubscribeWire(pathStr)
		this.updateVariableDefinitions()
		this.#publishVariables()
		this.#schedulePersistWantedPaths()
	}

	async expandPathForLearn(pathText: string): Promise<string> {
		if (!this.#client?.isConnected) {
			this.log('warn', 'Cannot expand path — not connected')
			return this.#browsePath
		}

		const raw = pathText.trim()

		if (raw === BROWSE_ROOT_ID || raw === BROWSE_QUICK_ROOT_ID || raw === '') {
			this.#tree.clear()
			this.#directoryFetched.clear()
			this.#browsePath = ''
			this.log('info', 'Learn: restart at root — clearing tree and loading root')
			await this.#requestDirectoryAndWait('')
			this.#afterBrowseChange()
			this.#publishVariables()
			return this.#browsePath
		}

		if (raw === BROWSE_PARENT_ID || raw === BROWSE_QUICK_PARENT_ID) {
			this.#browsePath = parentBrowsePath(this.#browsePath)
			this.log('info', `Learn: up → ${formatBrowsePath(this.#browsePath)}`)
			await this.#requestDirectoryAndWait(this.#browsePath)
			this.#afterBrowseChange()
			this.#publishVariables()
			return this.#browsePath
		}

		if (raw === BROWSE_EMPTY_ID || raw === BROWSE_SEP_UP_ID) {
			this.log('info', `Learn: refresh folder ${formatBrowsePath(this.#browsePath)}`)
			await this.#requestDirectoryAndWait(this.#browsePath)
			this.#afterBrowseChange()
			this.#publishVariables()
			return this.#browsePath
		}

		let path: EmberPathSegment[]
		try {
			path = parsePathString(raw)
		} catch (err) {
			this.log('error', err instanceof Error ? err.message : String(err))
			return this.#browsePath
		}

		const pathStr = pathToString(path)
		const known = this.#tree.get(pathStr)
		const looksLikeParameter = /(^|\.)P\d+$/i.test(pathStr)

		if (looksLikeParameter) {
			this.log('info', `Learn: refresh parameter ${pathStr}`)
			await this.#ensureAncestorsLoaded(pathStr)
			this.#directoryFetched.delete(pathStr)
			await this.#requestDirectoryAndWait(pathStr)
			// Keep browse on the parent folder so the UI stays navigable.
			this.#browsePath = parentBrowsePath(pathStr)
			this.#afterBrowseChange()
			this.#publishVariables()
			return pathStr
		}

		if (!known || known.berClass === BerClass.Context) {
			this.#browsePath = pathStr
			this.log('info', `Learn: enter ${formatBrowsePath(pathStr)}`)
			await this.#requestDirectoryAndWait(pathStr)
			this.#afterBrowseChange()
			this.#publishVariables()
			return this.#browsePath
		}

		this.log('info', `Learn: refresh parameter ${pathStr}`)
		await this.#ensureAncestorsLoaded(pathStr)
		this.#directoryFetched.delete(pathStr)
		await this.#requestDirectoryAndWait(pathStr)
		this.#afterBrowseChange()
		this.#publishVariables()
		return pathStr
	}

	#afterBrowseChange(): void {
		// Keep registered/monitor paths (and ancestors) so dropdown labels stay friendly.
		this.#tree.pruneToBrowseContext(this.#browsePath, this.registeredPaths)
		this.#browseGeneration++
		this.#forceRefreshPathPickers()
	}

	async #requestDirectoryAndWait(pathStr: string): Promise<void> {
		if (!this.#client?.isConnected) return

		let path: EmberPathSegment[]
		try {
			path = parsePathString(pathStr)
		} catch (err) {
			this.log('error', err instanceof Error ? err.message : String(err))
			return
		}

		const sizeBefore = this.#tree.size
		const label = pathStr || '(root)'
		this.#browseLoadingFor = pathStr
		this.#forceRefreshPathPickers()

		const ok = this.#client.requestDirectory(path)
		if (!ok) {
			this.log('warn', `Failed to expand path ${label}`)
			this.#browseLoadingFor = null
			this.#forceRefreshPathPickers()
			return
		}

		this.#lastDirectoryPath = label
		this.log('info', `Learn/expand: loading children of ${label}`)

		try {
			await new Promise<void>((resolve) => {
				const timer = setTimeout(() => {
					this.#directoryWaiters = this.#directoryWaiters.filter((w) => w.resolve !== resolve)
					resolve()
				}, 1500)
				this.#directoryWaiters.push({ expectPath: pathStr, sizeBefore, resolve, timer })
			})
			// Only mark fetched when we actually saw this path (or children for a folder).
			// Otherwise a racing Value update for another path used to resolve the wait early
			// and we never got initial value / format for this parameter.
			if (this.#directoryResponseTouches(pathStr)) {
				this.#directoryFetched.add(pathStr)
			}
		} finally {
			this.#browseLoadingFor = null
		}

		this.log('info', `Learn/expand done: ${this.#tree.size} known path(s)`)
	}

	/** True if tree has the path, or (for folders) any direct/deep child. */
	#directoryResponseTouches(pathStr: string): boolean {
		if (!pathStr) return this.#tree.size > 0
		if (this.#tree.get(pathStr)) return true
		const prefix = pathStr + '.'
		for (const p of this.registeredPaths) {
			if (p.startsWith(prefix)) return true
		}
		// Scan known tree keys via size/list — use roots walk through listDirectChildren BFS is heavy;
		// flatten via known size: check get on common case already done; for folder children:
		return this.#tree.listDirectChildren(pathStr).length > 0
	}

	#forceRefreshPathPickers(): void {
		this.#knownPathCount = -1
		this.#refreshPathPickersIfNeeded(true)
	}

	/** Remount path dropdowns after directory names arrive (avoid wire-only labels sticking). */
	#schedulePathPickerRefresh(): void {
		if (this.#pathPickerRefreshTimer) return
		this.#pathPickerRefreshTimer = setTimeout(() => {
			this.#pathPickerRefreshTimer = null
			this.#forceRefreshPathPickers()
		}, 150)
	}

	#normalizeParamPath(pathText: string): string {
		const trimmed = pathText.trim()
		if (!trimmed) return ''
		try {
			return pathToString(resolveParameterPath(trimmed, (p) => this.#tree.get(p)))
		} catch (err) {
			this.log('error', err instanceof Error ? err.message : String(err))
			return ''
		}
	}

	#subscribeWire(pathStr: string): void {
		if (!this.#client?.isConnected) return
		if (this.#subscribed.has(pathStr)) return

		let path: EmberPathSegment[]
		try {
			path = resolveParameterPath(pathStr, (p) => this.#tree.get(p))
		} catch (err) {
			this.log('error', err instanceof Error ? err.message : String(err))
			return
		}

		const ok = this.#client.subscribe(path)
		if (ok) {
			this.#subscribed.add(pathStr)
			this.log('info', `Subscribe requested: ${pathStr}`)
		} else {
			this.log('warn', `Failed to subscribe ${pathStr}`)
		}
	}

	/**
	 * Fresh Ember servers often ignore deep parameter subscribe until each
	 * ancestor folder has been directory-queried in this session.
	 * Also directory-fetch the leaf parameter itself — value-only subscribe updates often
	 * omit Glow format / enumeration / factor, which leaves variables as raw 0/1 or "-12.3"
	 * instead of Off/On or "-12.3 dB".
	 */
	async #ensureAncestorsLoaded(pathStr: string): Promise<void> {
		const parts = pathStr.split('.').filter((p) => p.length > 0)
		if (parts.length === 0) return
		for (let i = 1; i <= parts.length; i++) {
			const prefix = parts.slice(0, i).join('.')
			if (this.#directoryFetched.has(prefix)) continue
			const isLeaf = i === parts.length
			this.log('info', isLeaf ? `Discover parameter metadata: ${prefix}` : `Discover ancestor for subscribe: ${prefix}`)
			await this.#requestDirectoryAndWait(prefix)
		}
	}

	#unsubscribeWire(pathStr: string): void {
		if (!this.#client?.isConnected) return
		if (!this.#subscribed.has(pathStr)) return

		let path: EmberPathSegment[]
		try {
			path = resolveParameterPath(pathStr, (p) => this.#tree.get(p))
		} catch (err) {
			this.log('error', err instanceof Error ? err.message : String(err))
			return
		}

		const ok = this.#client.unsubscribe(path)
		if (ok) {
			this.#subscribed.delete(pathStr)
			this.log('info', `Unsubscribe requested: ${pathStr}`)
		} else {
			this.log('warn', `Failed to unsubscribe ${pathStr}`)
		}
	}

	setParameterValue(
		pathText: string,
		valueText: string,
		valueTypeOption: string,
		opts?: {
			relative?: boolean
			clamp?: { min?: number; max?: number }
			factorOverride?: number
			asEnum?: boolean
		},
	): void {
		if (!this.#client?.isConnected) {
			this.log('warn', 'Cannot set value — not connected')
			return
		}

		let path: EmberPathSegment[]
		try {
			path = resolveParameterPath(pathText, (p) => this.#tree.get(p))
		} catch (err) {
			this.log('error', err instanceof Error ? err.message : String(err))
			return
		}

		const pathStr = pathToString(path)
		const node = this.#tree.get(pathStr)
		const valueType = this.#resolveValueType(pathStr, node, valueTypeOption)
		if (!valueType) return

		const hints = this.#displayHints(node, opts?.factorOverride)

		if (opts?.relative && (valueType === 'integer' || valueType === 'real')) {
			this.nudgeParameter(pathStr, Number(valueText), opts.clamp)
			return
		}

		let value: string | number | boolean = valueText
		if (valueType === 'integer' || valueType === 'real' || valueType === 'boolean' || opts?.asEnum) {
			const parsed = parseUserValueForSet(valueText, opts?.asEnum ? 'integer' : valueType, hints)
			if (parsed === undefined) {
				this.log('error', `Invalid ${valueType} value: ${valueText}`)
				return
			}
			value = parsed
			const wireType: EmberValueType = opts?.asEnum ? 'integer' : valueType
			this.#sendSetValue(path, pathStr, value, wireType)
			return
		}

		this.#sendSetValue(path, pathStr, value, valueType)
	}

	toggleParameter(pathText: string): void {
		if (!this.#client?.isConnected) {
			this.log('warn', 'Cannot toggle — not connected')
			return
		}

		let path: EmberPathSegment[]
		try {
			path = resolveParameterPath(pathText, (p) => this.#tree.get(p))
		} catch (err) {
			this.log('error', err instanceof Error ? err.message : String(err))
			return
		}

		const pathStr = pathToString(path)
		const node = this.#tree.get(pathStr)
		const valueType = this.#resolveValueType(pathStr, node, 'auto') ?? 'integer'
		const current = node?.value

		let next: string | number | boolean
		if (valueType === 'boolean' || typeof current === 'boolean') {
			next = !(current === true || current === 1 || current === '1' || String(current).toLowerCase() === 'true')
		} else if (valueType === 'string' || typeof current === 'string') {
			const s = String(current ?? '0')
				.trim()
				.toLowerCase()
			if (s === 'on' || s === 'true' || s === '1') next = 'Off'
			else if (s === 'off' || s === 'false' || s === '0' || s === '') next = 'On'
			else next = 'On'
		} else {
			const n = typeof current === 'number' ? current : Number(current ?? 0)
			next = !Number.isFinite(n) || n === 0 ? 1 : 0
		}

		const wireType: EmberValueType =
			typeof next === 'boolean'
				? 'boolean'
				: typeof next === 'string'
					? 'string'
					: valueType === 'real'
						? 'real'
						: 'integer'

		this.#sendSetValue(path, pathStr, next, wireType)
	}

	nudgeParameter(pathText: string, step: number, clamp?: { min?: number; max?: number }): void {
		if (!this.#client?.isConnected) {
			this.log('warn', 'Cannot nudge — not connected')
			return
		}
		if (!Number.isFinite(step) || step === 0) {
			this.log('error', `Invalid step: ${step}`)
			return
		}

		let path: EmberPathSegment[]
		try {
			path = resolveParameterPath(pathText, (p) => this.#tree.get(p))
		} catch (err) {
			this.log('error', err instanceof Error ? err.message : String(err))
			return
		}

		const pathStr = pathToString(path)
		const node = this.#tree.get(pathStr)
		const valueType = this.#resolveValueType(pathStr, node, 'auto') ?? 'real'
		const factor = this.config.factoriseParameters !== false ? glowFactor(node) : undefined

		const currentRaw = node?.value
		let currentWire =
			typeof currentRaw === 'number'
				? currentRaw
				: typeof currentRaw === 'boolean'
					? currentRaw
						? 1
						: 0
					: Number(currentRaw ?? 0)
		if (!Number.isFinite(currentWire)) currentWire = 0

		const currentDisplay = toDisplayNumber(currentWire, factor)
		let lo = clamp?.min
		let hi = clamp?.max
		const deviceMin = node?.minimum !== undefined ? toDisplayNumber(node.minimum, factor) : undefined
		const deviceMax = node?.maximum !== undefined ? toDisplayNumber(node.maximum, factor) : undefined
		if (deviceMin !== undefined) {
			lo = lo !== undefined && Number.isFinite(lo) ? Math.max(lo, deviceMin) : deviceMin
		}
		if (deviceMax !== undefined) {
			hi = hi !== undefined && Number.isFinite(hi) ? Math.min(hi, deviceMax) : deviceMax
		}

		const nextDisplay = currentDisplay + step
		// Full-step only: refuse a step that would pass Range (do not soft-clamp to the limit).
		// Keeps the value on the Relative lattice (e.g. …, 8.0, 9.5 stay; 9.5+1.5 must not become 10).
		if (lo !== undefined && Number.isFinite(lo) && nextDisplay < lo) {
			this.log('debug', `Relative step skipped — ${currentDisplay} + (${step}) would go below Range min ${lo}`)
			return
		}
		if (hi !== undefined && Number.isFinite(hi) && nextDisplay > hi) {
			this.log('debug', `Relative step skipped — ${currentDisplay} + (${step}) would exceed Range max ${hi}`)
			return
		}

		let nextWire = toWireNumber(nextDisplay, factor)
		if (valueType === 'integer') nextWire = Math.round(nextWire)

		const wireType: EmberValueType = valueType === 'boolean' ? 'integer' : valueType === 'string' ? 'real' : valueType
		this.#sendSetValue(path, pathStr, nextWire, wireType)
	}

	#displayHints(
		node: { format?: string; enumeration?: string; factor?: number } | undefined,
		factorOverride?: number,
	): { format?: string; enumeration?: string; factor?: number } | undefined {
		if (!node && factorOverride === undefined) return undefined
		const factorise = this.config.factoriseParameters !== false
		const factor = factorOverride !== undefined ? factorOverride : factorise ? node?.factor : undefined
		return {
			format: node?.format,
			enumeration: node?.enumeration,
			factor,
		}
	}

	#resolveValueType(
		pathStr: string,
		node: { value?: string | number | boolean; valueType?: EmberValueType; format?: string } | undefined,
		valueTypeOption: string,
	): EmberValueType | undefined {
		if (valueTypeOption === 'auto' || valueTypeOption === '') {
			const inferred = inferEmberValueType(node)
			if (!inferred) {
				this.log(
					'error',
					`Cannot auto-detect value type for ${pathStr} — Learn the parameter first, or pick Integer/Real/Boolean/String`,
				)
				return undefined
			}
			return inferred
		}
		return valueTypeOption as EmberValueType
	}

	#sendSetValue(
		path: EmberPathSegment[],
		pathStr: string,
		value: string | number | boolean,
		valueType: EmberValueType,
	): void {
		try {
			const ok = this.#client?.setValue(path, value, valueType)
			if (ok) {
				this.log('info', `Set value ${pathStr} = ${formatEmberValue(value)} (${valueType})`)
			} else {
				this.log('warn', `Failed to set value for ${pathStr}`)
			}
		} catch (err) {
			this.log('error', err instanceof Error ? err.message : String(err))
		}
	}

	parameterValueEquals(pathText: string, expected: string): boolean {
		let pathStr: string
		try {
			pathStr = pathToString(resolveParameterPath(pathText, (p) => this.#tree.get(p)))
		} catch {
			return false
		}
		const node = this.#tree.get(pathStr)
		if (!node || node.value === undefined) return false
		return emberValueEqualsDisplay(node.value, expected, this.#displayHints(node))
	}

	parameterCompareNumber(pathText: string, comparitor: NumberComparitor, target: number): boolean {
		if (!Number.isFinite(target)) return false
		let pathStr: string
		try {
			pathStr = pathToString(resolveParameterPath(pathText, (p) => this.#tree.get(p)))
		} catch {
			return false
		}
		const node = this.#tree.get(pathStr)
		const raw = node?.value
		const n = typeof raw === 'number' ? raw : Number(raw)
		if (!Number.isFinite(n)) return false
		const display = this.config.factoriseParameters !== false ? toDisplayNumber(n, node?.factor) : n
		return compareNumber(target, comparitor, display)
	}

	parameterIsTruthy(pathText: string): boolean {
		let pathStr: string
		try {
			pathStr = pathToString(resolveParameterPath(pathText, (p) => this.#tree.get(p)))
		} catch {
			return false
		}
		const v = this.#tree.get(pathStr)?.value
		if (v === undefined) return false
		if (typeof v === 'boolean') return v
		if (typeof v === 'number') return v !== 0
		const s = String(v).trim().toLowerCase()
		return s === 'true' || s === 'on' || s === '1'
	}

	parameterEnumEquals(pathText: string, expected: string): boolean {
		const exp = expected.trim()
		if (!exp) return false
		const label = this.getParameterEnumLabel(pathText)
		if (label !== '' && label.localeCompare(exp, undefined, { sensitivity: 'accent' }) === 0) {
			return true
		}
		// Fallback when Glow enumeration is briefly missing on the node (value-only frames).
		return this.parameterValueEquals(pathText, exp)
	}

	getParameterEnumLabel(pathText: string): string {
		let pathStr: string
		try {
			pathStr = pathToString(resolveParameterPath(pathText, (p) => this.#tree.get(p)))
		} catch {
			return ''
		}
		const node = this.#tree.get(pathStr)
		if (!node || node.value === undefined) return ''
		return lookupEnumerationLabelForExport(node.value, node.enumeration) ?? ''
	}

	getParameterValueText(pathText: string): string {
		let pathStr: string
		try {
			pathStr = pathToString(resolveParameterPath(pathText, (p) => this.#tree.get(p)))
		} catch {
			return ''
		}
		const node = this.#tree.get(pathStr)
		return formatEmberDisplay(node?.value, this.#displayHints(node))
	}

	/** Last subscribed parameter display text (for value-feedback fallback). */
	getLastValueText(): string {
		return this.#lastValue
	}

	/** Refresh Browse dropdowns when the tree structure grows — never on value-only frames. */
	#refreshPathPickersIfNeeded(structureChanged: boolean): void {
		if (!structureChanged) return
		const count = this.#tree.size
		if (count === this.#knownPathCount) return
		this.#knownPathCount = count
		this.updateActions()
		this.updateFeedbacks()
	}

	#notifyDirectoryWaiters(touchedPaths: readonly string[] = []): void {
		if (this.#directoryWaiters.length === 0) return
		const remaining: Array<{
			expectPath: string
			sizeBefore: number
			resolve: () => void
			timer: NodeJS.Timeout
		}> = []
		for (const waiter of this.#directoryWaiters) {
			const expect = waiter.expectPath
			const hit =
				expect === '' ? touchedPaths.length > 0 : touchedPaths.some((p) => p === expect || p.startsWith(expect + '.'))
			if (hit) {
				clearTimeout(waiter.timer)
				waiter.resolve()
			} else {
				remaining.push(waiter)
			}
		}
		this.#directoryWaiters = remaining
	}

	#clearDirectoryWaiters(): void {
		for (const waiter of this.#directoryWaiters) {
			clearTimeout(waiter.timer)
			waiter.resolve()
		}
		this.#directoryWaiters = []
	}

	async #applyConfig(config: ModuleConfig): Promise<void> {
		this.config = config
		this.#stopClient()
		this.#tree.clear()
		this.#directoryFetched.clear()
		this.#browseLoadingFor = null
		this.#subscribed.clear()
		this.#wantedPaths.clear()
		this.#pathRefs.clear()
		this.#variablePaths.clear()
		this.#feedbackPaths.clear()
		this.#monitorPaths = new Set(
			parseMonitorPathList(config.monitoredParametersString).filter((p) => isEmberWirePath(p)),
		)
		// Seed only Paths to monitor. Sticky persistedWantedPaths is rebuilt after live
		// action/feedback subscribe on connect (drops orphans from deleted buttons).
		this.#seedWantedFromMonitorOnly()
		this.#knownPathCount = 0
		this.#browsePath = ''
		this.#browseGeneration = 0
		this.#lastDirectoryPath = '(none)'
		this.#lastValuePath = ''
		this.#lastValue = ''
		this.updateVariableDefinitions()
		this.updateActions()
		this.updateFeedbacks()
		this.#publishVariables()

		if (config.aliveSendTimeout >= config.aliveRecvTimeout) {
			this.updateStatus(
				InstanceStatus.BadConfig,
				'Alive send timeout (ToW) must be less than alive receive timeout (ToR)',
			)
			return
		}

		const target = normalizeTargetHost(config.host)
		if ('error' in target) {
			this.updateStatus(InstanceStatus.BadConfig, target.error)
			return
		}

		const port = parseTcpPort(config.port)
		if (port === undefined) {
			this.updateStatus(InstanceStatus.BadConfig, 'Target Port is required')
			return
		}

		this.updateStatus(InstanceStatus.Connecting, `Connecting to ${target.host}:${port}`)
		this.log(
			'info',
			`Connecting to Ember server ${target.host}:${port} (ToW=${config.aliveSendTimeout}s, ToR=${config.aliveRecvTimeout}s)`,
		)

		const client = new EmberClient({
			host: target.host,
			port,
			aliveSendTimeout: config.aliveSendTimeout,
			aliveRecvTimeout: config.aliveRecvTimeout,
		})
		this.#client = client

		client.on('connected', () => {
			this.updateStatus(InstanceStatus.Ok)
			this.log('info', `Connected to ${target.host}:${port}`)
			void (async () => {
				// Remember paths from before disconnect (peer restart clears server-side subs).
				const remembered = [...this.#wantedPaths, ...this.#variablePaths]
				this.log('info', `Reconnect: ${remembered.length} path(s) to restore`)

				// Stale tree/browse cursor → empty Browse in Feedbacks / Local variables.
				this.#resetBrowseAfterReconnect()

				await this.#requestDirectoryAndWait('')
				// Some servers need a beat after listen before directory/subscribe stick.
				await new Promise<void>((r) => setTimeout(r, 750))

				// Wire state is new; force re-send of all GetDirectory subscriptions.
				this.#subscribed.clear()
				this.#pathRefs.clear()
				this.#feedbackPaths.clear()
				for (const p of remembered) this.#wantedPaths.add(p)

				this.#applyMonitorList()
				this.subscribeActions('set_value', 'toggle')
				this.checkAllFeedbacks()
				// Host may deliver action subscribe / feedback checks asynchronously after process start.
				await new Promise<void>((r) => setTimeout(r, 400))
				this.checkAllFeedbacks()
				this.log('info', `Wanted paths after feedback/action restore: ${this.#wantedPaths.size}`)
				this.#rebuildStickyWantedPaths()
				await this.#resubscribeWantedPaths()
				// Refresh editors after subscribe — feedback unsubscribe must not tear down wire (fixed).
				this.#forceRefreshPathPickers()
				this.#publishVariables()

				// Some servers ignore early subscribes right after start — retry a few times.
				for (const waitMs of [1500, 4000, 8000]) {
					await new Promise<void>((r) => setTimeout(r, waitMs))
					if (!this.#client?.isConnected) return
					this.subscribeActions('set_value', 'toggle')
					this.checkAllFeedbacks()
					await this.#resubscribeWantedPaths()
					this.checkFeedbacks(
						'parameter_equals_string',
						'parameter_compare',
						'parameter_true',
						'parameter_enum_equals',
						'parameter_value_display',
					)
					this.#rebuildStickyWantedPaths()
					this.#publishVariables()
				}
			})()
		})

		client.on('disconnected', (reason) => {
			this.updateStatus(InstanceStatus.Connecting, reason ?? 'Disconnected')
			this.log('warn', `Disconnected from ${target.host}:${port}${reason ? ` (${reason})` : ''}`)
		})

		client.on('error', (err) => {
			this.updateStatus(InstanceStatus.ConnectionFailure, err.message)
			this.log('error', `Ember TCP error: ${err.message}`)
		})

		client.on('aliveSent', () => {
			this.log('debug', 'Alive frame sent')
		})

		client.on('frame', (frame) => {
			this.#onEmberFrame(frame)
		})

		client.start()
	}

	/**
	 * Seed wanted paths from Paths to monitor (always get val_…), then hydrate sticky
	 * persistedWantedPaths for wire re-subscribe only — sticky must NOT force connection
	 * variables (Ember+: Auto Create / Relative / Toggle / asEnum / boolean feedbacks do).
	 * Orphans are dropped later in #rebuildStickyWantedPaths once live wanted is non-empty.
	 */
	#seedWantedFromMonitorOnly(): void {
		for (const path of this.#monitorPaths) {
			this.#wantedPaths.add(path)
			if (!this.#pathRefs.has(path)) this.#pathRefs.set(path, 1)
			this.#variablePaths.add(path)
		}
		if (this.#monitorPaths.size > 0) {
			this.log('info', `Seeded ${this.#monitorPaths.size} path(s) from Paths to monitor`)
		}

		const sticky = parseMonitorPathList(this.config.persistedWantedPaths).filter((p) => isEmberWirePath(p))
		let hydrated = 0
		for (const path of sticky) {
			if (this.#wantedPaths.has(path)) continue
			this.#wantedPaths.add(path)
			if (!this.#pathRefs.has(path)) this.#pathRefs.set(path, 1)
			hydrated++
		}
		if (hydrated > 0 || (sticky.length > 0 && this.#monitorPaths.size === 0)) {
			this.log('info', `Hydrated ${sticky.length} sticky path(s) for re-subscribe`)
		}
		this.updateVariableDefinitions()
	}

	/** Write sticky config from current live wanted (monitor ∪ buttons ∪ feedbacks). */
	#rebuildStickyWantedPaths(): void {
		const before = parseMonitorPathList(this.config.persistedWantedPaths).filter((p) => isEmberWirePath(p))
		const after = [...this.#wantedPaths].sort()
		// Never wipe sticky to empty — usually means action/feedback paths were cleared on remount.
		if (after.length === 0 && before.length > 0) {
			this.log(
				'warn',
				`Skipping sticky rebuild — wanted empty but sticky had ${before.length} path(s) (${before.join(', ')})`,
			)
			return
		}
		const beforeSet = new Set(before)
		const dropped = before.filter((p) => !this.#wantedPaths.has(p))
		if (dropped.length > 0) {
			this.log(
				'info',
				`Dropped ${dropped.length} sticky path(s) not on any button/feedback/monitor: ${dropped.join(', ')}`,
			)
		} else if (beforeSet.size !== after.length || after.some((p) => !beforeSet.has(p))) {
			this.log('info', `Rebuilt sticky wanted paths: ${after.length}`)
		}
		this.#persistWantedPathsNow()
	}

	#schedulePersistWantedPaths(): void {
		if (this.#persistWantedTimer) clearTimeout(this.#persistWantedTimer)
		this.#persistWantedTimer = setTimeout(() => {
			this.#persistWantedTimer = null
			this.#persistWantedPathsNow()
		}, 750)
	}

	#persistWantedPathsNow(): void {
		const joined = [...this.#wantedPaths].sort().join('\n')
		if ((this.config.persistedWantedPaths ?? '') === joined) return
		const next: ModuleConfig = { ...this.config, persistedWantedPaths: joined }
		this.config = next
		this.#suppressConfigApply = true
		this.log('debug', `Persisting ${this.#wantedPaths.size} wanted path(s) to config`)
		;(this as unknown as { saveConfig(config: ModuleConfig): void }).saveConfig(next)
	}

	#applyMonitorList(): void {
		for (const path of this.#monitorPaths) {
			this.#wantedPaths.add(path)
			this.#pathRefs.set(path, Math.max(this.#pathRefs.get(path) ?? 0, 1))
			this.#variablePaths.add(path)
			this.#subscribeWire(path)
		}
		this.updateVariableDefinitions()
		this.#forceRefreshPathPickers()
	}

	/** After reconnect: forget cached tree and return Browse to root (shared by all editors). */
	#resetBrowseAfterReconnect(): void {
		this.#tree.clear()
		this.#directoryFetched.clear()
		this.#browseLoadingFor = null
		this.#browsePath = ''
		this.#browseGeneration++
		this.log('info', 'Browse reset to root after reconnect — Learn again to walk the tree')
	}

	/** Re-send subscribe (A-32) for every path we still want after reconnect. */
	async #resubscribeWantedPaths(): Promise<void> {
		const paths = [...this.#wantedPaths]
		if (paths.length === 0) {
			this.log('info', 'Re-subscribe: no wanted paths yet')
			return
		}
		this.log('info', `Re-subscribing ${paths.length} path(s) after connect`)
		for (const path of paths) {
			await this.#ensureAncestorsLoaded(path)
			this.#subscribed.delete(path)
			this.#subscribeWire(path)
		}
		this.#schedulePathPickerRefresh()
	}

	#onEmberFrame(frame: Buffer): void {
		if (frame.length <= 13) {
			this.log('debug', `Received Ember alive/empty frame (${frame.length} bytes)`)
			return
		}

		try {
			const nodes = decodeEmberFrameTree(frame)
			if (nodes.length === 0) {
				this.log('debug', `Received Ember frame (${frame.length} bytes) — no Glow nodes`)
				return
			}

			const sizeBefore = this.#tree.size
			const flat = flattenTree(nodes)
			this.#tree.merge(nodes)
			this.#notifyDirectoryWaiters([...flat.keys()])

			const valued = collectValuedNodes(nodes)
			const params = collectParameterNodes(nodes)
			const structureGrew = this.#tree.size > sizeBefore
			// Remounting action/feedback definitions mid value-stream breaks local-variable buttons.
			if (structureGrew && valued.length === 0) {
				this.#refreshPathPickersIfNeeded(true)
			} else if (structureGrew) {
				this.#knownPathCount = this.#tree.size
				// Names/format often arrive with the first valued frame — refresh dropdowns once, debounced.
				this.#schedulePathPickerRefresh()
			}

			if (valued.length > 0 || params.length > 0) {
				this.#logParameterTraffic(valued, params)
				this.#recordParameterActions(valued)
			} else {
				const summary = summarizeTree(nodes)
				this.log(
					'info',
					`Directory/update: ${nodes.length} top-level node(s), ${this.#tree.size} known total\n${summary}`,
				)
			}

			this.#publishVariables()
			this.#scheduleFeedbackCheck()
		} catch (err) {
			this.log(
				'error',
				`Failed to decode Ember frame (${frame.length} bytes): ${err instanceof Error ? err.message : String(err)}`,
			)
		}
	}

	/** Action Recorder: record Set value for subscribed parameter updates (only while recording). */
	#recordParameterActions(valued: ReturnType<typeof collectValuedNodes>): void {
		if (!this.#isRecordingActions) return
		for (const n of valued) {
			if (!this.#subscribed.has(n.path)) continue
			const node = this.#tree.get(n.path) ?? n
			if (node.value === undefined) continue
			const inferred = inferEmberValueType(node) ?? 'string'
			const learnVal = formatEmberLearnValue(node.value, this.#displayHints(node))
			if (!this.#loggedRecordingAction) {
				this.#loggedRecordingAction = true
				this.log('info', `Action Recorder: Set ${n.path} = ${learnVal}`)
			}
			try {
				this.recordAction(
					{
						actionId: 'set_value',
						options: {
							[browseNavFieldId()]: browseIdleChoiceId(),
							path: n.path,
							pathVar: formatPathSaved(n.path, this.#tree),
							usePathVar: false,
							ember_path: n.path,
							value_type: inferred,
							value: learnVal,
							valueVar: learnVal,
							useVar: false,
							relative: false,
							toggle: false,
							asEnum: false,
							enumValue: '',
							parseEscapeChars: true,
							variable: true,
							factor: node.factor !== undefined ? String(node.factor) : '1',
							range_min: '',
							range_max: '',
						},
					},
					n.path,
				)
			} catch (err) {
				this.log(
					'warn',
					`Action Recorder: recordAction failed for ${n.path}: ${err instanceof Error ? err.message : String(err)}`,
				)
			}
		}
	}

	#logParameterTraffic(
		valued: ReturnType<typeof collectValuedNodes>,
		params: ReturnType<typeof collectParameterNodes>,
	): void {
		const resolve = (n: (typeof valued)[number]) => this.#tree.get(n.path) ?? n

		const valuedPrimary = this.#subscribed.size === 0 ? valued : valued.filter((n) => this.#subscribed.has(n.path))
		const valuedExtra = valued.filter((n) => !valuedPrimary.includes(n))

		if (valuedPrimary.length > 0) {
			const last = valuedPrimary[valuedPrimary.length - 1]
			const stored = resolve(last)
			this.#lastValuePath = stored.path
			this.#lastValue = formatEmberDisplay(stored.value, this.#displayHints(stored))
			const lines = valuedPrimary.map((n) => formatNodeLine(resolve(n)))
			this.log('info', `Value update (${valuedPrimary.length}):\n${lines.join('\n')}`)
		} else if (valued.length === 0 && params.length > 0) {
			const focus = this.#subscribed.size === 0 ? params : params.filter((n) => this.#subscribed.has(n.path))
			const list = focus.length > 0 ? focus : params
			const last = list[list.length - 1]
			const stored = resolve(last)
			this.#lastValuePath = stored.path
			this.#lastValue = formatEmberDisplay(stored.value, this.#displayHints(stored))
			const lines = list.map((n) => formatNodeLine(resolve(n)))
			this.log('info', `Parameter info (${list.length}):\n${lines.join('\n')}`)
		}

		if (valuedExtra.length > 0) {
			const lines = valuedExtra.map((n) => formatNodeLine(resolve(n)))
			const message = `Related value update (not subscribed) (${valuedExtra.length}):\n${lines.join('\n')}`
			if (this.config.logRelatedValueUpdates !== false) {
				this.log('info', message)
			} else {
				this.log('debug', message)
			}
		}
	}

	#publishVariables(): void {
		const root = this.#tree.roots[0]
		const subscribedList = [...this.#subscribed]
		const subscribedValueLines: string[] = []
		const dynamicValues: Record<string, string> = {}

		for (const path of subscribedList) {
			const node = this.#tree.get(path)
			const text = formatEmberDisplay(node?.value, this.#displayHints(node))
			subscribedValueLines.push(`${path}=${text}`)
		}
		// Ember+: val_… only for paths that opted in (Auto Create / Relative / Toggle /
		// asEnum / monitor / boolean feedbacks) — not every wanted/subscribed Set path.
		for (const path of this.#variablePaths) {
			const node = this.#tree.get(path)
			dynamicValues[emberPathToVariableId(path)] = formatEmberDisplay(node?.value, this.#displayHints(node))
		}

		this.setVariableValues({
			root_identifier: root?.identifier ?? '',
			root_description: root?.description ?? '',
			node_count: this.#tree.size,
			last_directory_path: this.#lastDirectoryPath,
			tree_summary: summarizeTree([...this.#tree.roots], 30),
			last_value_path: this.#lastValuePath,
			last_value: this.#lastValue,
			subscribed_count: this.#subscribed.size,
			subscribed_paths: subscribedList.join(', '),
			subscribed_values: subscribedValueLines.join('\n'),
			...dynamicValues,
		})
	}

	/** Coalesce bursty Ember value frames so local-variable feedbacks are not aborted mid-check. */
	#scheduleFeedbackCheck(): void {
		if (this.#feedbackCheckTimer) return
		this.#feedbackCheckTimer = setTimeout(() => {
			this.#feedbackCheckTimer = null
			this.checkFeedbacks(
				'parameter_equals_string',
				'parameter_compare',
				'parameter_true',
				'parameter_enum_equals',
				'parameter_value_display',
			)
		}, 0)
	}

	#stopClient(): void {
		this.#clearDirectoryWaiters()
		if (this.#feedbackCheckTimer) {
			clearTimeout(this.#feedbackCheckTimer)
			this.#feedbackCheckTimer = null
		}
		if (this.#pathPickerRefreshTimer) {
			clearTimeout(this.#pathPickerRefreshTimer)
			this.#pathPickerRefreshTimer = null
		}
		if (!this.#client) return
		this.#client.destroy()
		this.#client = undefined
	}
}
