import { encodeRealContents, decodeReal, decodeString, tidyEmberText } from '../dist/ember/ber.js'

const samples = [0, 1, -1, 0.5, 10, 14, 0.1, 40, 20.5, -6.5]
let failed = 0
for (const v of samples) {
	const b = encodeRealContents(v)
	const d = decodeReal(b)
	const ok = Object.is(d, v) || Math.abs(d - v) < 1e-9
	console.log(ok ? 'OK' : 'FAIL', v, '->', b.toString('hex') || '(empty)', '->', d)
	if (!ok) failed++
}

// libember discussion example: 0.15625 — may differ from pure X.690 80 FB 05
const again = encodeRealContents(0.15625)
const againDec = decodeReal(again)
console.log(Math.abs(againDec - 0.15625) < 1e-12 ? 'OK' : 'FAIL', '0.15625 roundtrip', again.toString('hex'), againDec)
if (Math.abs(againDec - 0.15625) >= 1e-12) failed++

// Vista-style format: %.1f + NBSP (0xA0) + newline + dB — must not become U+FFFD
const formatBytes = Buffer.from([0x25, 0x2e, 0x31, 0x66, 0xa0, 0x0a, 0x64, 0x42])
const decoded = decodeString(formatBytes)
const tidied = tidyEmberText(decoded)
const stringOk = !decoded.includes('\ufffd') && tidied === '%.1f dB'
console.log(stringOk ? 'OK' : 'FAIL', 'format tidy', JSON.stringify(decoded), '->', JSON.stringify(tidied))
if (!stringOk) failed++

process.exit(failed ? 1 : 0)
