// Pure helpers for GET /export and POST /export/import: the exported record
// shape and the per-record checks an import runs before anything is stored.
// Kept side-effect free so the export → import round trip is unit-testable
// without a database.

import {
  AGENT_NAME_REGEX, MARKUP_SCAN_DEPTH, MAX_CONTENT_LENGTH, MAX_OBSERVED_BY,
  checkDepth, validateMemoryInput, validateNoToolCallControlMarkup, validateStringField,
} from '../middleware/validate.js';
import { isValidIsoTimestamp } from './request-utils.js';

export const VALID_CATEGORIES = ['semantic', 'episodic', 'procedural'];

// Memory ids are always crypto.randomUUID() values.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Import treats '', null and undefined as "not provided" (the route falls back
// to a default for each), so only a provided value is checked.
const isProvided = (value) => value !== undefined && value !== null && value !== '';

/**
 * Shape one stored point the way GET /export returns it (no vector).
 * @param {{id: string, payload?: Record<string, any>}} point
 * @returns {Record<string, any>}
 */
export function toExportRecord(point) {
  const p = point.payload || {};
  return {
    id: point.id,
    content: p.text || p.content || '',
    type: p.type,
    key: p.key || null,
    subject: p.subject || null,
    client_id: p.client_id || null,
    knowledge_category: p.knowledge_category || null,
    category: p.category || null,
    source_agent: p.source_agent || null,
    importance: p.importance || null,
    confidence: p.confidence ?? null,
    access_count: p.access_count || 0,
    active: p.active !== undefined ? p.active : true,
    supersedes: p.supersedes || null,
    superseded_by: p.superseded_by || null,
    superseded_at: p.superseded_at || null,
    deleted_at: p.deleted_at || null,
    deletion_reason: p.deletion_reason || null,
    entities: p.entities || [],
    created_at: p.created_at || null,
    last_accessed_at: p.last_accessed_at || null,
    valid_from: p.valid_from || null,
    valid_to: p.valid_to || null,
    observed_by: p.observed_by || [],
    observation_count: p.observation_count || 0,
    consolidated: p.consolidated || false,
    metadata: p.metadata || null,
    content_hash: p.content_hash || null,
  };
}

// Every field import reads from a record. Each one is checked below; a key
// outside this list is not stored and may only hold a plain value.
const IMPORT_FIELDS = new Set([
  'id', 'content', 'text', 'type', 'key', 'subject', 'status_value', 'client_id',
  'knowledge_category', 'category', 'source_agent', 'importance', 'confidence',
  'access_count', 'active', 'supersedes', 'superseded_by', 'superseded_at',
  'deleted_at', 'deletion_reason', 'entities', 'created_at', 'last_accessed_at',
  'valid_from', 'valid_to', 'metadata', 'observed_by', 'observation_count',
  'consolidated', 'content_hash',
]);

// A valid record nests at most three levels (entities[i].name, or metadata,
// which validateMetadata holds to depth 3). Anything deeper is refused before
// the markup scan, so the scan always reads the whole record.
const MAX_IMPORT_RECORD_DEPTH = Math.min(4, MARKUP_SCAN_DEPTH);
// Bounded by the content length; extraction yields far fewer.
const MAX_IMPORT_ENTITIES = MAX_CONTENT_LENGTH;
const MAX_ENTITY_NAME_LENGTH = 256;
const MAX_ENTITY_TYPE_LENGTH = 64;
const MAX_CONTENT_HASH_LENGTH = 128;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;
const isPlainValue = (value) => value === null || ['string', 'number', 'boolean'].includes(typeof value);
const isNonNegativeInteger = (value) => Number.isSafeInteger(value) && value >= 0;

function checkOptionalUuid(value, name) {
  if (isProvided(value) && (typeof value !== 'string' || !UUID_RE.test(value))) return `${name} must be a UUID`;
  return null;
}

function checkOptionalTimestamp(value, name) {
  if (isProvided(value) && !isValidIsoTimestamp(value)) return `${name} must be an ISO 8601 timestamp`;
  return null;
}

function checkOptionalBoolean(value, name) {
  if (value !== undefined && typeof value !== 'boolean') return `${name} must be a boolean`;
  return null;
}

function checkOptionalCount(value, name) {
  if (value !== undefined && !isNonNegativeInteger(value)) return `${name} must be a non-negative integer`;
  return null;
}

function checkEntities(entities) {
  if (entities === undefined || entities === null) return null;
  if (!Array.isArray(entities)) return 'entities must be an array';
  if (entities.length > MAX_IMPORT_ENTITIES) return `entities exceeds ${MAX_IMPORT_ENTITIES} items`;
  for (const entity of entities) {
    if (!isPlainObject(entity)) return 'entities must hold objects with name and type';
    if (Object.keys(entity).some(k => k !== 'name' && k !== 'type')) return 'entities items may only have name and type';
    if (typeof entity.name !== 'string' || entity.name === '' || entity.name.length > MAX_ENTITY_NAME_LENGTH) {
      return `entities name must be a string of 1 to ${MAX_ENTITY_NAME_LENGTH} characters`;
    }
    if (entity.type !== undefined && entity.type !== null
      && (typeof entity.type !== 'string' || entity.type.length > MAX_ENTITY_TYPE_LENGTH)) {
      return `entities type must be a string of at most ${MAX_ENTITY_TYPE_LENGTH} characters`;
    }
  }
  return null;
}

function checkObservedBy(observedBy) {
  if (observedBy === undefined || observedBy === null) return null;
  if (!Array.isArray(observedBy)) return 'observed_by must be an array';
  if (observedBy.length > MAX_OBSERVED_BY) return `observed_by exceeds ${MAX_OBSERVED_BY} agents`;
  if (!observedBy.every(agent => typeof agent === 'string' && AGENT_NAME_REGEX.test(agent))) {
    return `observed_by entries must match ${AGENT_NAME_REGEX}`;
  }
  return null;
}

/**
 * Check one POST /export/import record. Returns the first problem as a
 * message, or null when the record can be stored.
 *
 * Runs the full POST /memory rule set (control markup included), then checks
 * the shape of every other field import stores: ids are UUIDs, timestamps are
 * ISO 8601, flags are booleans, counts are non-negative integers, entities and
 * observed_by are bounded lists of the shapes the write paths store, and a key
 * import does not read holds only a plain value. A record nested deeper than
 * any valid one is refused, and the whole record is then scanned for control
 * markup.
 * @param {any} record
 * @returns {string|null}
 */
export function validateImportRecord(record) {
  if (!isPlainObject(record)) return 'record must be an object';

  if (!checkDepth(record, MAX_IMPORT_RECORD_DEPTH)) {
    return `record exceeds maximum nesting depth of ${MAX_IMPORT_RECORD_DEPTH - 1}`;
  }

  const rawContent = record.content || record.text || '';
  if (!rawContent) return 'content is required';
  if (isProvided(record.text) && typeof record.text !== 'string') return 'text must be a string';

  const fieldError = validateMemoryInput({
    type: record.type || 'event',
    content: rawContent,
    source_agent: record.source_agent || 'import',
    importance: record.importance,
    client_id: record.client_id,
    knowledge_category: record.knowledge_category,
    metadata: record.metadata,
    key: record.key,
    subject: record.subject,
    status_value: record.status_value,
    valid_from: record.valid_from,
    valid_to: record.valid_to,
  });
  if (fieldError) return fieldError;

  const shapeError = checkOptionalUuid(record.id, 'id')
    || checkOptionalTimestamp(record.created_at, 'created_at')
    || (isProvided(record.category) && !VALID_CATEGORIES.includes(record.category)
      ? `category must be one of: ${VALID_CATEGORIES.join(', ')}` : null)
    || (record.confidence !== undefined && record.confidence !== null
      && (typeof record.confidence !== 'number' || !(record.confidence >= 0 && record.confidence <= 1))
      ? 'confidence must be a number from 0 to 1' : null)
    || checkOptionalCount(record.access_count, 'access_count')
    || checkOptionalCount(record.observation_count, 'observation_count')
    || checkOptionalBoolean(record.active, 'active')
    || checkOptionalBoolean(record.consolidated, 'consolidated')
    || checkOptionalUuid(record.supersedes, 'supersedes')
    || checkOptionalUuid(record.superseded_by, 'superseded_by')
    || checkOptionalTimestamp(record.superseded_at, 'superseded_at')
    || checkOptionalTimestamp(record.deleted_at, 'deleted_at')
    || checkOptionalTimestamp(record.last_accessed_at, 'last_accessed_at')
    || validateStringField(record.deletion_reason, 'deletion_reason', MAX_CONTENT_LENGTH)
    || validateStringField(record.content_hash, 'content_hash', MAX_CONTENT_HASH_LENGTH)
    || checkEntities(record.entities)
    || checkObservedBy(record.observed_by);
  if (shapeError) return shapeError;

  for (const [field, value] of Object.entries(record)) {
    if (!IMPORT_FIELDS.has(field) && !isPlainValue(value)) return `${field} must be a plain value`;
  }

  return validateNoToolCallControlMarkup(record, 'record');
}
