'use strict';

const { cell } = require('./recordJson');
const { intern } = require('../utils/stringPool');

const EMPTY_ARRAY = Object.freeze([]);
const KIND_CELL = 0;
const KIND_NUMERIC = 1;
const KIND_ARRAY = 2;

/**
 * Classe corpus monomorphe : champs dérivés de `fields` (ex. BDPM_SCHEMAS).
 * @param {string} className
 * @param {{ fields: string[], numericFields?: string[], arrayFields?: string[], lowCardinalityFields?: string[], omitStoredFields?: string[] | (() => string[]), getters?: Record<string, Function>, enrichToJson?: (inst: object, o: object) => void }} options
 */
function defineCorpusRecord(className, options) {
  const {
    fields,
    numericFields = [],
    arrayFields = [],
    lowCardinalityFields = [],
    omitStoredFields = [],
    getters = {},
    enrichToJson = null
  } = options;

  const fieldCount = fields.length;
  const numericSet = new Set(numericFields);
  const arraySet = new Set(arrayFields);
  const lowCardSet = new Set(lowCardinalityFields);
  const resolvedOmitStoredFields =
    typeof omitStoredFields === 'function' ? omitStoredFields() : omitStoredFields;
  const omitStoredSet = new Set(resolvedOmitStoredFields);

  // Tables compactes précalculées une fois par classe (zéro Set.has par ligne au chargement).
  const fieldKinds = new Uint8Array(fieldCount);
  const lowCardMask = new Uint8Array(fieldCount);
  const omitMask = new Uint8Array(fieldCount);
  for (let i = 0; i < fieldCount; i++) {
    const f = fields[i];
    if (arraySet.has(f)) fieldKinds[i] = KIND_ARRAY;
    else if (numericSet.has(f)) fieldKinds[i] = KIND_NUMERIC;
    if (lowCardSet.has(f)) lowCardMask[i] = 1;
    if (omitStoredSet.has(f)) omitMask[i] = 1;
  }

  function assignFromSource(target, record) {
    for (let i = 0; i < fieldCount; i++) {
      const key = fields[i];
      let v = record ? record[key] : undefined;
      if (omitMask[i]) v = '';
      else if (lowCardMask[i]) v = intern(v);

      const kind = fieldKinds[i];
      if (kind === KIND_ARRAY) {
        target[key] = v == null || (Array.isArray(v) && v.length === 0) ? EMPTY_ARRAY : v;
      } else if (kind === KIND_NUMERIC) {
        target[key] = v == null || v === '' ? 0 : Number(v);
      } else {
        target[key] = cell(v);
      }
    }
    return target;
  }

  class CorpusRecord {
    constructor(...values) {
      for (let i = 0; i < fieldCount; i++) {
        const key = fields[i];
        const v = values[i];
        const kind = fieldKinds[i];
        if (kind === KIND_ARRAY) {
          this[key] = v == null || (Array.isArray(v) && v.length === 0) ? EMPTY_ARRAY : v;
        } else if (kind === KIND_NUMERIC) {
          this[key] = v == null || v === '' ? 0 : Number(v);
        } else {
          this[key] = cell(v);
        }
      }
    }

    static fromCsv(record) {
      return assignFromSource(Object.create(CorpusRecord.prototype), record);
    }

    static fromObject(record) {
      return assignFromSource(Object.create(CorpusRecord.prototype), record);
    }

    toJSON() {
      const o = {};
      for (let i = 0; i < fieldCount; i++) {
        const key = fields[i];
        const value = this[key];
        if (value == null || value === '') continue;
        if (typeof value === 'number') {
          o[key] = value;
          continue;
        }
        if (Array.isArray(value)) {
          if (value.length > 0) o[key] = value;
          continue;
        }
        o[key] = value;
      }
      if (enrichToJson) enrichToJson(this, o);
      return o;
    }
  }

  Object.defineProperty(CorpusRecord, 'name', { value: className });
  CorpusRecord.FIELD_NAMES = fields.slice();

  for (const [name, getterFn] of Object.entries(getters)) {
    Object.defineProperty(CorpusRecord.prototype, name, {
      get: getterFn,
      enumerable: false,
      configurable: true
    });
  }

  return CorpusRecord;
}

module.exports = {
  defineCorpusRecord
};
