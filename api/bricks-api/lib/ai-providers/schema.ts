/**
 * JSON Schema helpers for providers with structured output enforcement.
 */

import { AiProviderError } from './types';

const MAX_GEMINI_SCHEMA_NODES = 10_000;
const GEMINI_SCHEMA_TOO_COMPLEX_MESSAGE =
  'response_format schema is too complex for Gemini responseSchema conversion.';

interface CachedGeminiSchema {
  schema: Record<string, unknown>;
  expandedNodes: number;
}

interface GeminiConversionState {
  nodes: number;
  unresolvedRefs: number;
  cache: Map<string, CachedGeminiSchema>;
}

const LITERAL_SCHEMA_KEYWORDS = new Set([
  'const',
  'default',
  'enum',
  'examples',
]);

const SCHEMA_MAP_KEYWORDS = new Set([
  '$defs',
  'definitions',
  'dependentSchemas',
  'patternProperties',
  'properties',
]);

const SCHEMA_ARRAY_KEYWORDS = new Set([
  'allOf',
  'anyOf',
  'oneOf',
  'prefixItems',
]);

const SCHEMA_SINGLE_KEYWORDS = new Set([
  'additionalItems',
  'additionalProperties',
  'contains',
  'contentSchema',
  'else',
  'if',
  'not',
  'propertyNames',
  'then',
  'unevaluatedItems',
  'unevaluatedProperties',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cloneJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneJsonValue);
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      out[key] = cloneJsonValue(child);
    }
    return out;
  }
  return value;
}

/**
 * Returns a deep copy of `schema` with `additionalProperties: false` on every
 * object schema. Anthropic's JSON output schema rejects object schemas that do
 * not set it. Property maps and literal values (`default`, `enum`, `examples`,
 * `const`) are copied without injecting schema keywords into them.
 */
export function withAdditionalPropertiesFalse(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  return addAdditionalPropertiesFalse(schema) as Record<string, unknown>;
}

function addAdditionalPropertiesFalse(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(addAdditionalPropertiesFalse);
  if (!isRecord(value)) return value;

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (LITERAL_SCHEMA_KEYWORDS.has(key)) {
      out[key] = cloneJsonValue(child);
    } else if (SCHEMA_MAP_KEYWORDS.has(key)) {
      if (isRecord(child)) {
        const map: Record<string, unknown> = {};
        for (const [name, subSchema] of Object.entries(child)) {
          map[name] = addAdditionalPropertiesFalse(subSchema);
        }
        out[key] = map;
      } else {
        out[key] = cloneJsonValue(child);
      }
    } else if (key === 'items' || SCHEMA_ARRAY_KEYWORDS.has(key)) {
      out[key] = Array.isArray(child)
        ? child.map(addAdditionalPropertiesFalse)
        : addAdditionalPropertiesFalse(child);
    } else if (SCHEMA_SINGLE_KEYWORDS.has(key)) {
      out[key] =
        typeof child === 'boolean' || child === null || child === undefined
          ? child
          : addAdditionalPropertiesFalse(child);
    } else {
      out[key] = cloneJsonValue(child);
    }
  }
  if (
    value.type === 'object' ||
    isRecord(value.properties) ||
    'additionalProperties' in value
  ) {
    out.additionalProperties = false;
  }
  return out;
}

const GEMINI_SCHEMA_TYPES = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'array',
  'object',
]);

const GEMINI_STRING_FIELDS = [
  'format',
  'description',
  'pattern',
  'title',
] as const;

const GEMINI_NUMBER_FIELDS = ['minimum', 'maximum'] as const;

const GEMINI_INTEGER_FIELDS = [
  'minItems',
  'maxItems',
  'minLength',
  'maxLength',
  'minProperties',
  'maxProperties',
] as const;

function resolveLocalRef(
  ref: string,
  root: Record<string, unknown>,
): unknown {
  if (!ref.startsWith('#/')) return undefined;
  const path = ref
    .slice(2)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  let current: unknown = root;
  for (const segment of path) {
    if (!isRecord(current)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, segment)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

/**
 * Converts an arbitrary JSON Schema into the OpenAPI-subset Schema that
 * Gemini's `generationConfig.responseSchema` accepts: unsupported keywords are
 * stripped, local `$ref`s are inlined, `const` becomes `enum`, multi-type or
 * nullable types are mapped, and `oneOf`/`allOf` become `anyOf`.
 */
export function toGeminiResponseSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const state: GeminiConversionState = {
    nodes: 0,
    unresolvedRefs: 0,
    cache: new Map(),
  };
  return convertGeminiSchema(schema, schema, new Set<string>(), state);
}

function chargeGeminiNodes(
  state: GeminiConversionState,
  count = 1,
): void {
  state.nodes += count;
  if (state.nodes > MAX_GEMINI_SCHEMA_NODES) {
    throw new AiProviderError(
      GEMINI_SCHEMA_TOO_COMPLEX_MESSAGE,
      400,
      'invalid_request_error',
      'gemini',
    );
  }
}

function convertGeminiSchema(
  value: unknown,
  root: Record<string, unknown>,
  refStack: ReadonlySet<string>,
  state: GeminiConversionState,
): Record<string, unknown> {
  chargeGeminiNodes(state);
  if (!isRecord(value)) return {};
  const out: Record<string, unknown> = {};
  let source: Record<string, unknown> = value;

  if (typeof source.$ref === 'string') {
    const ref = source.$ref;
    if (refStack.has(ref)) {
      state.unresolvedRefs += 1;
    } else {
      const cached = state.cache.get(ref);
      if (cached) {
        chargeGeminiNodes(state, cached.expandedNodes);
        Object.assign(out, cached.schema);
      } else {
        const target = resolveLocalRef(ref, root);
        if (isRecord(target)) {
          const nodesBefore = state.nodes;
          const unresolvedBefore = state.unresolvedRefs;
          const nextStack = new Set(refStack);
          nextStack.add(ref);
          const converted = convertGeminiSchema(target, root, nextStack, state);
          if (state.unresolvedRefs === unresolvedBefore) {
            state.cache.set(ref, {
              schema: converted,
              expandedNodes: state.nodes - nodesBefore,
            });
          }
          Object.assign(out, converted);
        } else {
          state.unresolvedRefs += 1;
        }
      }
    }
    const { $ref: _ref, ...rest } = source;
    source = rest;
  }

  let typeValue = source.type;
  let nullable = source.nullable === true;
  const typeAnyOf: Array<Record<string, unknown>> = [];
  if (Array.isArray(typeValue)) {
    const types = typeValue.filter(
      (entry): entry is string => typeof entry === 'string',
    );
    if (types.includes('null')) nullable = true;
    const nonNull = types.filter((entry) => entry !== 'null');
    if (nonNull.length === 1) {
      typeValue = nonNull[0];
    } else if (nonNull.length > 1) {
      typeValue = undefined;
      for (const type of nonNull) typeAnyOf.push({ type });
    } else {
      typeValue = 'string';
      nullable = true;
    }
  } else if (typeValue === 'null') {
    typeValue = 'string';
    nullable = true;
  }
  if (typeof typeValue === 'string') {
    const normalized = typeValue.trim().toLowerCase();
    if (GEMINI_SCHEMA_TYPES.has(normalized)) out.type = normalized;
  }

  if (nullable) out.nullable = true;

  for (const field of GEMINI_STRING_FIELDS) {
    if (typeof source[field] === 'string') out[field] = source[field];
  }
  for (const field of GEMINI_NUMBER_FIELDS) {
    const number = source[field];
    if (typeof number === 'number' && Number.isFinite(number)) {
      out[field] = number;
    }
  }
  for (const field of GEMINI_INTEGER_FIELDS) {
    const number = source[field];
    if (
      typeof number === 'number' &&
      Number.isFinite(number) &&
      Number.isInteger(number) &&
      number >= 0
    ) {
      out[field] = number;
    }
  }

  if (Array.isArray(source.enum)) {
    const values: Array<string | number | boolean> = [];
    let enumHasNull = false;
    for (const entry of source.enum) {
      if (entry === null) {
        enumHasNull = true;
      } else if (
        typeof entry === 'string' ||
        typeof entry === 'number' ||
        typeof entry === 'boolean'
      ) {
        values.push(entry);
      }
    }
    if (enumHasNull) out.nullable = true;
    if (values.length > 0) out.enum = values;
  } else if (
    typeof source.const === 'string' ||
    typeof source.const === 'number' ||
    typeof source.const === 'boolean'
  ) {
    out.enum = [source.const];
  } else if (source.const === null) {
    out.nullable = true;
  }

  if (isRecord(source.properties)) {
    const properties: Record<string, unknown> = {};
    for (const [name, propertySchema] of Object.entries(source.properties)) {
      properties[name] = convertGeminiSchema(
        propertySchema,
        root,
        refStack,
        state,
      );
    }
    out.properties = properties;
    if (out.type === undefined && typeAnyOf.length === 0) {
      out.type = 'object';
    }
  }

  if (Array.isArray(source.required)) {
    const required = source.required.filter(
      (entry): entry is string => typeof entry === 'string',
    );
    if (required.length > 0) out.required = required;
  }

  if (source.items !== undefined) {
    if (Array.isArray(source.items)) {
      const first = source.items.find((entry) => isRecord(entry));
      if (first !== undefined) {
        out.items = convertGeminiSchema(first, root, refStack, state);
      }
    } else if (isRecord(source.items)) {
      out.items = convertGeminiSchema(source.items, root, refStack, state);
    }
  } else if (Array.isArray(source.prefixItems)) {
    const first = source.prefixItems.find((entry) => isRecord(entry));
    if (first !== undefined) {
      out.items = convertGeminiSchema(first, root, refStack, state);
    }
  }

  if (Array.isArray(source.propertyOrdering)) {
    const ordering = source.propertyOrdering.filter(
      (entry): entry is string => typeof entry === 'string',
    );
    if (ordering.length > 0) out.propertyOrdering = ordering;
  }

  const anyOf: Array<Record<string, unknown>> = [...typeAnyOf];
  const branchesToAnyOf = [
    ...(Array.isArray(source.anyOf) ? source.anyOf : []),
    ...(Array.isArray(source.oneOf) ? source.oneOf : []),
  ];
  const allOfBranches = Array.isArray(source.allOf) ? source.allOf : [];
  const convertedAllOf = allOfBranches.map((branch) =>
    convertGeminiSchema(branch, root, refStack, state),
  );
  const allOfIsObjectMerge =
    convertedAllOf.length > 0 &&
    convertedAllOf.every(
      (branch) => branch.type === 'object' || isRecord(branch.properties),
    );

  if (allOfIsObjectMerge) {
    const mergedProperties: Record<string, unknown> = isRecord(out.properties)
      ? { ...out.properties }
      : {};
    const mergedRequired = new Set<string>(
      Array.isArray(out.required)
        ? out.required.filter((entry): entry is string => typeof entry === 'string')
        : [],
    );
    for (const branch of convertedAllOf) {
      if (isRecord(branch.properties)) {
        Object.assign(mergedProperties, branch.properties);
      }
      if (Array.isArray(branch.required)) {
        for (const entry of branch.required) {
          if (typeof entry === 'string') mergedRequired.add(entry);
        }
      }
    }
    if (Object.keys(mergedProperties).length > 0) {
      out.properties = mergedProperties;
    }
    if (out.type === undefined && typeAnyOf.length === 0) {
      out.type = 'object';
    }
    if (mergedRequired.size > 0) {
      out.required = [...mergedRequired];
    }
  } else {
    for (const branch of convertedAllOf) anyOf.push(branch);
  }

  for (const branch of branchesToAnyOf) {
    anyOf.push(convertGeminiSchema(branch, root, refStack, state));
  }
  if (anyOf.length > 0) out.anyOf = anyOf;

  return out;
}
