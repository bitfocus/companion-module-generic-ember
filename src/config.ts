import { Regex, type SomeCompanionConfigField } from '@companion-module/base'

/** Default alive write timeout (ToW) in seconds */
export const DEFAULT_ALIVE_SEND_TIMEOUT = 10

/** Default alive read timeout (ToR) in seconds */
export const DEFAULT_ALIVE_RECV_TIMEOUT = 15

export type ModuleConfig = {
	host: string
	port: number | string
	aliveSendTimeout: number
	aliveRecvTimeout: number
	/** Comma/newline-separated Ember wire paths to subscribe on connect. */
	monitoredParametersString: string
	/**
	 * Auto-saved snapshot of live wanted paths (monitor ∪ buttons ∪ feedbacks).
	 * Not shown in the config UI. On module start we seed from monitor only, then rewrite
	 * this after Companion re-subscribes actions/feedbacks — orphans from deleted buttons drop.
	 */
	persistedWantedPaths: string
	/** Apply Glow Factor when publishing integer/real display values. */
	factoriseParameters: boolean
	/** Show non-subscribed sibling value updates at Info (not only Debug). */
	logRelatedValueUpdates: boolean
}

/** Parse the connection TCP port. Empty or out of range is invalid. */
export function parseTcpPort(value: unknown): number | undefined {
	let n: number
	if (typeof value === 'number') {
		n = value
	} else if (typeof value === 'string') {
		n = Number(value.trim())
	} else {
		return undefined
	}
	if (!Number.isInteger(n) || n < 1 || n > 65535) return undefined
	return n
}

export function GetConfigFields(): SomeCompanionConfigField[] {
	return [
		{
			type: 'static-text',
			id: 'info',
			width: 12,
			label: 'Ember connection',
			value: 'This module is an Ember client. Connect to the device Ember TCP server. This is not Ember+.',
		},
		{
			type: 'textinput',
			id: 'host',
			label: 'Target Host',
			tooltip:
				'IPv4 address, IPv6 address, or hostname of the Ember server. IPv6 is untested. Optional brackets around IPv6 (e.g. [::1]) are accepted.',
			width: 8,
			default: '',
			regex: Regex.SOMETHING,
		},
		{
			type: 'textinput',
			id: 'port',
			label: 'Target Port',
			tooltip: 'TCP port the Ember server listens on',
			width: 4,
			default: '',
			regex: Regex.PORT,
		},
		{
			type: 'number',
			id: 'aliveSendTimeout',
			label: 'Alive send timeout (ToW, seconds)',
			tooltip:
				'If no ordinary message was sent within this time, send an empty Ember Frame keepalive. Default 10. Must be less than the peer ToR.',
			width: 6,
			min: 1,
			max: 29,
			default: DEFAULT_ALIVE_SEND_TIMEOUT,
		},
		{
			type: 'number',
			id: 'aliveRecvTimeout',
			label: 'Alive receive timeout (ToR, seconds)',
			tooltip:
				'Close the connection if no valid message was received within this time. Default 15. Must be greater than the peer ToW.',
			width: 6,
			min: 2,
			max: 30,
			default: DEFAULT_ALIVE_RECV_TIMEOUT,
		},
		{
			type: 'textinput',
			id: 'monitoredParametersString',
			label: 'Paths to parameters to monitor',
			tooltip:
				'Comma or newline separated Glow paths (e.g. C1.C1.P1). Subscribed on connect; available as variables and in the registered path list. Bracket labels are not supported here — use wire paths only. Tip: use the setup action “Add path to monitor list” (Browse/Learn, press once) instead of typing by hand.',
			width: 12,
			default: '',
			multiline: true,
		},
		{
			type: 'checkbox',
			id: 'factoriseParameters',
			label: 'Factorise parameter variables?',
			tooltip:
				'When Glow Factor is present, divide wire values for variables/feedbacks/display (and multiply on Set). Matches Ember+ “Factorise Integer Parameter Variables”.',
			width: 12,
			default: true,
		},
		{
			type: 'checkbox',
			id: 'logRelatedValueUpdates',
			label: 'Log related value updates at Info',
			tooltip:
				'When subscribed to one parameter, providers may also send sibling updates. Show those at Info level (labeled Related). If off, they are only attempted at Debug — which some Companion setups never show for modules.',
			width: 12,
			default: true,
		},
	]
}
