/** Legacy Ember (Glow v1) wire constants — not Ember+ */

/** Application tag of the Ember Frame root: 0xFFFFACDC */
export const FRAME_TAG = 0xffffacdc

/**
 * Legacy Ember Frame prefix:
 * Application-0xFFFFACDC (constructed, long tag) + indefinite length,
 * Universal Sequence + indefinite length.
 */
export const FRAME_PREFIX = Buffer.from([0x7f, 0x8f, 0xff, 0xfe, 0xd9, 0x5c, 0x80, 0x30, 0x80])

/** End-of-contents for the Sequence and the outer Frame */
export const FRAME_SUFFIX = Buffer.from([0x00, 0x00, 0x00, 0x00])

/** Empty Ember Frame used as keepalive (de-facto Ember alive) */
export const ALIVE_FRAME = Buffer.concat([FRAME_PREFIX, FRAME_SUFFIX])

export enum BerClass {
	Universal = 0,
	Application = 1,
	Context = 2,
	Private = 3,
}

export enum UniversalType {
	Boolean = 1,
	Integer = 2,
	BitString = 3,
	OctetString = 4,
	Null = 5,
	ObjectIdentifier = 6,
	ObjectDescriptor = 7,
	External = 8,
	Real = 9,
	Enumerated = 10,
	UTF8String = 12,
	RelativeOid = 13,
	Sequence = 16,
	Set = 17,
	NumericString = 18,
	PrintableString = 19,
	TeletexString = 20,
	IA5String = 22,
	UTCTime = 23,
	GeneralizedTime = 24,
	VisibleString = 26,
	GeneralString = 27,
	UniversalString = 28,
	CharacterString = 29,
	BMPString = 30,
}

/** Glow v1 Application property / command tags */
export const Glow = {
	Identifier: 1,
	Description: 2,
	Value: 3,
	Minimum: 4,
	Maximum: 5,
	Writeable: 6,
	Format: 7,
	Enumeration: 8,
	Factor: 9,
	Directory: 32,
	Unsubscribe: 33,
} as const
