const net = require('net');
const mongoose = require('mongoose');

function normalizeVal(val) {
  if (val && typeof val.toHexString === 'function') {
    return val.toHexString();
  }
  if (val instanceof Date) {
    return val.getTime();
  }
  return val;
}

function valuesEqual(a, b) {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) {
    return a === b || (a == null && b == null);
  }
  if (
    a &&
    b &&
    typeof a.toHexString === 'function' &&
    typeof b.toHexString === 'function'
  ) {
    return a.toHexString() === b.toHexString();
  }
  if (a && typeof a.toHexString === 'function' && typeof b === 'string') {
    return a.toHexString() === b;
  }
  if (b && typeof b.toHexString === 'function' && typeof a === 'string') {
    return a === b.toHexString();
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return false;
}

function cloneDoc(doc) {
  if (doc === null || doc === undefined) return doc;
  if (doc instanceof Date) return new Date(doc.getTime());
  if (typeof doc.toHexString === 'function') {
    return new mongoose.Types.ObjectId(doc.toHexString());
  }
  if (Array.isArray(doc)) return doc.map(cloneDoc);
  if (typeof doc === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(doc)) {
      out[k] = cloneDoc(v);
    }
    return out;
  }
  return doc;
}

function getByPath(obj, path) {
  const parts = path.split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur == null) return undefined;
    cur = cur[p];
  }
  return cur;
}

function setByPath(obj, path, value) {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (cur[parts[i]] == null || typeof cur[parts[i]] !== 'object') {
      cur[parts[i]] = {};
    }
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = cloneDoc(value);
}

function matchesCondition(docValue, cond) {
  if (cond instanceof RegExp) {
    return typeof docValue === 'string' && cond.test(docValue);
  }
  if (
    cond !== null &&
    typeof cond === 'object' &&
    !(cond instanceof Date) &&
    typeof cond.toHexString !== 'function' &&
    !Array.isArray(cond)
  ) {
    const ops = Object.keys(cond);
    const hasOperator = ops.some((k) => k.startsWith('$'));
    if (hasOperator) {
      const left = normalizeVal(docValue);
      for (const [op, rhsRaw] of Object.entries(cond)) {
        const rhs = normalizeVal(rhsRaw);
        if (op === '$gt' && !(docValue != null && left > rhs)) return false;
        if (op === '$gte' && !(docValue != null && left >= rhs)) return false;
        if (op === '$lt' && !(docValue != null && left < rhs)) return false;
        if (op === '$lte' && !(docValue != null && left <= rhs)) return false;
        if (op === '$ne' && valuesEqual(docValue, rhsRaw)) return false;
        if (op === '$eq' && !valuesEqual(docValue, rhsRaw)) return false;
        if (op === '$in') {
          if (
            !Array.isArray(rhsRaw) ||
            !rhsRaw.some((item) => valuesEqual(docValue, item))
          ) {
            return false;
          }
        }
        if (op === '$nin') {
          if (
            Array.isArray(rhsRaw) &&
            rhsRaw.some((item) => valuesEqual(docValue, item))
          ) {
            return false;
          }
        }
      }
      return true;
    }
  }
  return valuesEqual(docValue, cond);
}

function matchesFilter(doc, filter = {}) {
  if (!filter || Object.keys(filter).length === 0) return true;
  for (const [key, cond] of Object.entries(filter)) {
    if (key === '$or') {
      if (!Array.isArray(cond) || !cond.some((sub) => matchesFilter(doc, sub))) {
        return false;
      }
      continue;
    }
    if (key === '$and') {
      if (
        !Array.isArray(cond) ||
        !cond.every((sub) => matchesFilter(doc, sub))
      ) {
        return false;
      }
      continue;
    }
    const val = getByPath(doc, key);
    if (!matchesCondition(val, cond)) {
      return false;
    }
  }
  return true;
}

function applyProjection(doc, projection) {
  if (!projection || Object.keys(projection).length === 0) {
    return cloneDoc(doc);
  }
  const entries = Object.entries(projection).filter(([k]) => k !== '_id');
  const isInclusion = entries.some(([, v]) => Boolean(v));
  if (!isInclusion) {
    const copy = cloneDoc(doc);
    for (const [k, v] of Object.entries(projection)) {
      if (!v) delete copy[k];
    }
    return copy;
  }
  const out = {};
  if (projection._id !== 0 && projection._id !== false) {
    out._id = cloneDoc(doc._id);
  }
  for (const [k, v] of entries) {
    if (v && doc[k] !== undefined) {
      out[k] = cloneDoc(doc[k]);
    }
  }
  return out;
}

function sortDocs(docs, sortSpec) {
  if (!sortSpec || Object.keys(sortSpec).length === 0) return docs;
  const sortEntries = Object.entries(sortSpec);
  return docs.slice().sort((a, b) => {
    for (const [field, dir] of sortEntries) {
      const av = normalizeVal(getByPath(a, field));
      const bv = normalizeVal(getByPath(b, field));
      if (av === bv) continue;
      if (av == null) return -1 * dir;
      if (bv == null) return 1 * dir;
      return av < bv ? -1 * dir : 1 * dir;
    }
    return 0;
  });
}

class InMemoryCollection {
  constructor(name) {
    this.collectionName = name;
    this.docs = [];
    this.indexes = [{ key: { _id: 1 }, unique: true, name: '_id_' }];
  }

  _checkUniqueIndexes(candidateDoc, ignoreId = null) {
    for (const idx of this.indexes) {
      if (!idx.unique) continue;
      if (
        idx.partialFilterExpression &&
        !matchesFilter(candidateDoc, idx.partialFilterExpression)
      ) {
        continue;
      }
      const keyFields = Object.keys(idx.key);
      for (const existing of this.docs) {
        if (ignoreId && valuesEqual(existing._id, ignoreId)) continue;
        if (
          idx.partialFilterExpression &&
          !matchesFilter(existing, idx.partialFilterExpression)
        ) {
          continue;
        }
        const allMatch = keyFields.every((f) =>
          valuesEqual(getByPath(existing, f), getByPath(candidateDoc, f))
        );
        if (allMatch) {
          const dupErr = new Error(
            `E11000 duplicate key error collection: attendance.${this.collectionName} index: ${idx.name}`
          );
          dupErr.code = 11000;
          throw dupErr;
        }
      }
    }
  }

  async createIndex(key, options = {}) {
    const name =
      options.name ||
      Object.entries(key)
        .map(([k, v]) => `${k}_${v}`)
        .join('_');
    const existingIdx = this.indexes.findIndex((i) => i.name === name);
    const spec = {
      key,
      name,
      unique: Boolean(options.unique),
      partialFilterExpression: options.partialFilterExpression || null,
    };
    if (existingIdx >= 0) {
      this.indexes[existingIdx] = spec;
    } else {
      this.indexes.push(spec);
    }
    return name;
  }

  async insertOne(doc) {
    const copy = cloneDoc(doc);
    if (!copy._id) copy._id = new mongoose.Types.ObjectId();
    this._checkUniqueIndexes(copy);
    this.docs.push(copy);
    return { acknowledged: true, insertedId: copy._id };
  }

  async insertMany(docs) {
    const insertedIds = {};
    docs.forEach((d, idx) => {
      const copy = cloneDoc(d);
      if (!copy._id) copy._id = new mongoose.Types.ObjectId();
      this._checkUniqueIndexes(copy);
      this.docs.push(copy);
      insertedIds[idx] = copy._id;
    });
    return { acknowledged: true, insertedCount: docs.length, insertedIds };
  }

  async findOne(filter = {}, options = {}) {
    let candidates = this.docs.filter((d) => matchesFilter(d, filter));
    if (options.sort) {
      candidates = sortDocs(candidates, options.sort);
    }
    if (candidates.length === 0) return null;
    return applyProjection(candidates[0], options.projection);
  }

  find(filter = {}, options = {}) {
    let sortSpec = options.sort || null;
    let limitCount = options.limit || null;
    let skipCount = options.skip || 0;
    const projection = options.projection || null;

    const cursor = {
      sort(s) {
        sortSpec = s;
        return cursor;
      },
      limit(n) {
        limitCount = n;
        return cursor;
      },
      skip(n) {
        skipCount = n;
        return cursor;
      },
      async toArray() {
        let matched = cursor._sourceDocs();
        if (sortSpec) matched = sortDocs(matched, sortSpec);
        if (skipCount) matched = matched.slice(skipCount);
        if (limitCount != null) matched = matched.slice(0, limitCount);
        return matched.map((d) => applyProjection(d, projection));
      },
      _sourceDocs: () => this.docs.filter((d) => matchesFilter(d, filter)),
    };
    return cursor;
  }

  _applyUpdateOperators(target, update, isInsert = false) {
    const mutated = cloneDoc(target);
    const hasOps = Object.keys(update).some((k) => k.startsWith('$'));
    if (!hasOps) {
      const keepId = mutated._id;
      const replaced = cloneDoc(update);
      replaced._id = keepId;
      return replaced;
    }
    if (update.$set) {
      for (const [k, v] of Object.entries(update.$set)) {
        setByPath(mutated, k, v);
      }
    }
    if (isInsert && update.$setOnInsert) {
      for (const [k, v] of Object.entries(update.$setOnInsert)) {
        if (getByPath(mutated, k) === undefined) {
          setByPath(mutated, k, v);
        }
      }
    }
    if (update.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) {
        const cur = Number(getByPath(mutated, k) || 0);
        setByPath(mutated, k, cur + Number(v));
      }
    }
    if (update.$unset) {
      for (const k of Object.keys(update.$unset)) {
        delete mutated[k];
      }
    }
    return mutated;
  }

  async findOneAndUpdate(filter = {}, update = {}, options = {}) {
    let candidates = this.docs.filter((d) => matchesFilter(d, filter));
    if (options.sort) {
      candidates = sortDocs(candidates, options.sort);
    }

    if (candidates.length === 0) {
      if (!options.upsert) {
        return options.includeResultMetadata ? { value: null, ok: 1 } : null;
      }
      const base = { _id: new mongoose.Types.ObjectId() };
      for (const [k, v] of Object.entries(filter)) {
        if (
          !k.startsWith('$') &&
          (typeof v !== 'object' ||
            v === null ||
            v instanceof Date ||
            typeof v.toHexString === 'function')
        ) {
          setByPath(base, k, v);
        }
      }
      const inserted = this._applyUpdateOperators(base, update, true);
      this._checkUniqueIndexes(inserted);
      this.docs.push(inserted);
      const retDoc =
        options.returnDocument === 'after' || options.new
          ? cloneDoc(inserted)
          : null;
      return options.includeResultMetadata ? { value: retDoc, ok: 1 } : retDoc;
    }

    const original = candidates[0];
    const idx = this.docs.indexOf(original);
    const updated = this._applyUpdateOperators(original, update, false);
    this._checkUniqueIndexes(updated, original._id);
    this.docs[idx] = updated;

    const returnAfter =
      options.returnDocument === 'after' || options.new === true;
    const outDoc = cloneDoc(returnAfter ? updated : original);
    return options.includeResultMetadata ? { value: outDoc, ok: 1 } : outDoc;
  }

  async updateOne(filter = {}, update = {}, options = {}) {
    const match = this.docs.find((d) => matchesFilter(d, filter));
    if (!match) {
      if (options.upsert) {
        await this.findOneAndUpdate(filter, update, {
          ...options,
          returnDocument: 'after',
        });
        return {
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
          upsertedCount: 1,
        };
      }
      return {
        acknowledged: true,
        matchedCount: 0,
        modifiedCount: 0,
        upsertedCount: 0,
      };
    }
    const idx = this.docs.indexOf(match);
    const updated = this._applyUpdateOperators(match, update, false);
    this._checkUniqueIndexes(updated, match._id);
    this.docs[idx] = updated;
    return {
      acknowledged: true,
      matchedCount: 1,
      modifiedCount: 1,
      upsertedCount: 0,
    };
  }

  async updateMany(filter = {}, update = {}) {
    let count = 0;
    for (let i = 0; i < this.docs.length; i += 1) {
      if (matchesFilter(this.docs[i], filter)) {
        const updated = this._applyUpdateOperators(this.docs[i], update, false);
        this._checkUniqueIndexes(updated, this.docs[i]._id);
        this.docs[i] = updated;
        count += 1;
      }
    }
    return { acknowledged: true, matchedCount: count, modifiedCount: count };
  }

  async deleteOne(filter = {}) {
    const idx = this.docs.findIndex((d) => matchesFilter(d, filter));
    if (idx === -1) return { acknowledged: true, deletedCount: 0 };
    this.docs.splice(idx, 1);
    return { acknowledged: true, deletedCount: 1 };
  }

  async deleteMany(filter = {}) {
    const before = this.docs.length;
    this.docs = this.docs.filter((d) => !matchesFilter(d, filter));
    return { acknowledged: true, deletedCount: before - this.docs.length };
  }

  async countDocuments(filter = {}) {
    return this.docs.filter((d) => matchesFilter(d, filter)).length;
  }
}

class InMemoryDb {
  constructor(name = 'attendance_system') {
    this.databaseName = name;
    this.collectionsMap = new Map();
  }

  collection(name) {
    if (!this.collectionsMap.has(name)) {
      this.collectionsMap.set(name, new InMemoryCollection(name));
    }
    return this.collectionsMap.get(name);
  }

  clearAll() {
    for (const col of this.collectionsMap.values()) {
      col.docs = [];
    }
  }
}

function attachInMemoryMongoose(conn, dbName = 'attendance_system') {
  const memDb = new InMemoryDb(dbName);
  conn.db = memDb;
  conn.name = memDb.databaseName;
  conn._readyState = 1;
  conn.readyState = 1;
  conn._hasOpened = true;
  conn.onOpen();
  for (const key of Object.keys(conn.collections)) {
    conn.collections[key].onOpen();
  }
  return memDb;
}

async function detectTcpLoopbackSupport() {
  return new Promise((resolve) => {
    const srv = net.createServer((c) => c.end());
    srv.on('error', () => resolve(false));
    srv.listen(0, '127.0.0.1', () => {
      const client = net.connect(srv.address().port, '127.0.0.1', () => {
        client.destroy();
        srv.close(() => resolve(true));
      });
      client.on('error', () => {
        srv.close(() => resolve(false));
      });
    });
  });
}

module.exports = {
  attachInMemoryMongoose,
  detectTcpLoopbackSupport,
};
