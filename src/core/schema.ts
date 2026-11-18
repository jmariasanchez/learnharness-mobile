/**
 * Minimal JSON-Schema subset: enough to describe the LearnHarness tools to
 * the model and to validate/heal their arguments at the call boundary.
 * Dependency-free on purpose (Hermes has no reliable `new Function`, which
 * schema compilers such as TypeBox's rely on).
 */

export type Schema =
	| { type: "string"; description?: string; minLength?: number; enum?: string[] }
	| { type: "boolean"; description?: string }
	| { type: "null"; description?: string }
	| { type: "array"; description?: string; items: Schema; minItems?: number }
	| { type: "object"; description?: string; properties: Record<string, Schema>; required?: string[] }
	| { anyOf: Schema[]; description?: string };

export const str = (description?: string, extra: { minLength?: number } = {}): Schema => ({
	type: "string",
	...(description ? { description } : {}),
	...extra,
});
export const bool = (description?: string): Schema => ({ type: "boolean", ...(description ? { description } : {}) });
export const literalUnion = (values: string[], description?: string): Schema => ({
	type: "string",
	enum: values,
	...(description ? { description } : {}),
});
export const arr = (items: Schema, description?: string, minItems?: number): Schema => ({
	type: "array",
	items,
	...(description ? { description } : {}),
	...(minItems !== undefined ? { minItems } : {}),
});
export const obj = (
	properties: Record<string, Schema>,
	optional: string[] = [],
	description?: string,
): Schema => ({
	type: "object",
	properties,
	required: Object.keys(properties).filter((k) => !optional.includes(k)),
	...(description ? { description } : {}),
});
export const anyOf = (schemas: Schema[], description?: string): Schema => ({
	anyOf: schemas,
	...(description ? { description } : {}),
});

/** Strip the copy-syntax debris models wrap enum values in (`"\"predict\""`, `:value`). */
export function stripModelValueDebris(value: string): string {
	return value.replace(/^[\s:."'`]+/, "").replace(/[\s:."'`]+$/, "");
}

/**
 * Heal common model wobbles BEFORE validation (the upstream heal.ts idea):
 * JSON-encoded arrays/objects sent as strings, quoted enum words, and
 * "null"/"true"/"false" strings where the schema wants the real value.
 */
export function heal(value: unknown, schema: Schema): unknown {
	if ("anyOf" in schema) {
		for (const option of schema.anyOf) if (validate(value, option).length === 0) return value;
		for (const option of schema.anyOf) {
			const healed = heal(value, option);
			if (validate(healed, option).length === 0) return healed;
		}
		return value;
	}
	switch (schema.type) {
		case "object": {
			let v = value;
			if (typeof v === "string") v = tryJson(v) ?? v;
			if (!v || typeof v !== "object" || Array.isArray(v)) return v;
			const out: Record<string, unknown> = { ...(v as Record<string, unknown>) };
			for (const [key, sub] of Object.entries(schema.properties)) {
				if (key in out) out[key] = heal(out[key], sub);
			}
			return out;
		}
		case "array": {
			let v = value;
			if (typeof v === "string") {
				const parsed = tryJson(v);
				if (Array.isArray(parsed)) v = parsed;
			}
			return Array.isArray(v) ? v.map((item) => heal(item, schema.items)) : v;
		}
		case "string":
			if (typeof value === "string" && schema.enum && !schema.enum.includes(value)) {
				const cleaned = stripModelValueDebris(value);
				return schema.enum.includes(cleaned) ? cleaned : value;
			}
			return value;
		case "boolean":
			if (value === "true") return true;
			if (value === "false") return false;
			return value;
		case "null":
			return value === "null" ? null : value;
	}
}

function tryJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** Returns human-readable problems ([] = valid). */
export function validate(value: unknown, schema: Schema, at = "input"): string[] {
	if ("anyOf" in schema) {
		if (schema.anyOf.some((option) => validate(value, option, at).length === 0)) return [];
		return [`${at} does not match any allowed form`];
	}
	switch (schema.type) {
		case "string":
			if (typeof value !== "string") return [`${at} must be a string`];
			if (schema.minLength !== undefined && value.length < schema.minLength) return [`${at} must not be empty`];
			if (schema.enum && !schema.enum.includes(value))
				return [`${at} must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`];
			return [];
		case "boolean":
			return typeof value === "boolean" ? [] : [`${at} must be a boolean`];
		case "null":
			return value === null ? [] : [`${at} must be null`];
		case "array": {
			if (!Array.isArray(value)) return [`${at} must be an array`];
			const problems: string[] = [];
			if (schema.minItems !== undefined && value.length < schema.minItems)
				problems.push(`${at} needs at least ${schema.minItems} item(s)`);
			value.forEach((item, i) => problems.push(...validate(item, schema.items, `${at}[${i}]`)));
			return problems;
		}
		case "object": {
			if (!value || typeof value !== "object" || Array.isArray(value)) return [`${at} must be an object`];
			const record = value as Record<string, unknown>;
			const problems: string[] = [];
			for (const key of schema.required ?? []) {
				if (record[key] === undefined) problems.push(`${at}.${key} is required`);
			}
			for (const [key, sub] of Object.entries(schema.properties)) {
				if (record[key] !== undefined) problems.push(...validate(record[key], sub, `${at}.${key}`));
			}
			return problems;
		}
	}
}

/** JSON Schema for the wire (anyOf with string enums is standard JSON Schema). */
export function toJsonSchema(schema: Schema): Record<string, unknown> {
	if ("anyOf" in schema) {
		return { anyOf: schema.anyOf.map(toJsonSchema), ...(schema.description ? { description: schema.description } : {}) };
	}
	if (schema.type === "object") {
		return {
			type: "object",
			properties: Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, toJsonSchema(v)])),
			required: schema.required ?? [],
			...(schema.description ? { description: schema.description } : {}),
		};
	}
	if (schema.type === "array") {
		return {
			type: "array",
			items: toJsonSchema(schema.items),
			...(schema.minItems !== undefined ? { minItems: schema.minItems } : {}),
			...(schema.description ? { description: schema.description } : {}),
		};
	}
	return { ...schema };
}
