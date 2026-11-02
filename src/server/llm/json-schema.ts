import { z } from "zod";

// Vertex's `responseSchema` accepts an OpenAPI-3.0 subset, not full JSON Schema.
const ALLOWED = new Set(["type", "format", "description", "nullable", "enum", "items", "properties", "required", "minItems", "maxItems", "minimum", "maximum"]);

type Json = Record<string, unknown>;

function sanitize(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(sanitize);
  if (!node || typeof node !== "object") return node;
  const src = node as Json;

  // z.nullable(x) -> anyOf [x, {type:"null"}]  =>  x + nullable:true
  if (Array.isArray(src.anyOf)) {
    const nonNull = (src.anyOf as Json[]).filter((s) => s.type !== "null");
    if (nonNull.length === 1) {
      const out = sanitize(nonNull[0]) as Json;
      return { ...out, nullable: true };
    }
  }

  const out: Json = {};
  // Zod 4 writes nullable scalars as type: ["number", "null"]; Vertex wants type: "number" + nullable: true.
  if (Array.isArray(src.type)) {
    const types = (src.type as string[]).filter((t) => t !== "null");
    if (types.length === 1) {
      out.type = types[0];
      if (types.length !== src.type.length) out.nullable = true;
    }
  }
  for (const [k, v] of Object.entries(src)) {
    if (!ALLOWED.has(k) || (k === "type" && Array.isArray(v))) continue;
    if (k === "properties" && v && typeof v === "object") {
      out.properties = Object.fromEntries(Object.entries(v as Json).map(([pk, pv]) => [pk, sanitize(pv)]));
    } else {
      out[k] = sanitize(v);
    }
  }
  return out;
}

/** Convert a Zod schema into the schema dialect Vertex accepts for structured output. */
export function toVertexSchema(schema: z.ZodType): Json {
  return sanitize(z.toJSONSchema(schema)) as Json;
}
