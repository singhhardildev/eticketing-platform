/** A value that survives JSON.stringify / JSON.parse unchanged. Used for stored payloads and responses. */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject;
/** Optional (undefined) properties are allowed; JSON.stringify drops them. */
export type JsonObject = { [key: string]: JsonValue | undefined };

/** JSON with object keys sorted, so the same data always produces the same bytes (for hashing). */
export function canonicalJson(value: JsonValue): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const parts: string[] = [];
    for (const key of Object.keys(value).sort()) {
      const item = value[key];
      if (item !== undefined) parts.push(`${JSON.stringify(key)}:${canonicalJson(item)}`);
    }
    return `{${parts.join(',')}}`;
  }
  return JSON.stringify(value);
}
