// Destination, columns, and scope come from the trusted Activity policy.
// The Agent supplies record values only. Its input never supplies SQL.
import {isRecord, requireBinding} from './binding.mjs';

function identifier(value) {
  requireBinding(typeof value === 'string' && /^[a-z_][a-z0-9_]{0,62}$/.test(value), 'record_identifier');
  return '"' + value + '"';
}

function valuesFor(record, columns) {
  requireBinding(
    isRecord(record) && Object.keys(record).length === columns.length &&
      columns.every(column => Object.hasOwn(record, column) && record[column] !== undefined),
    'record_fields',
  );
  return columns.map(column => record[column]);
}

function boundValue(field, context) {
  requireBinding(isRecord(field), 'record_fixed_field');
  if (Object.hasOwn(field, 'value')) {
    requireBinding(Object.keys(field).length === 1, 'record_fixed_field');
    return field.value;
  }
  const path = Object.hasOwn(field, 'context') ? [field.context] : field.path;
  requireBinding(Array.isArray(path) && path.length > 0 && path.length <= 12 &&
    Object.keys(field).every(key => key === 'context' || key === 'path' || key === 'prefix') &&
    !(Object.hasOwn(field, 'context') && Object.hasOwn(field, 'path')), 'record_fixed_field');
  const value = path.reduce((object, key) => {
    requireBinding(object != null && Object.hasOwn(object, key), 'record_fixed_field');
    return object[key];
  }, context);
  requireBinding(value != null, 'record_fixed_field');
  if (field.prefix === undefined) return value;
  requireBinding(typeof field.prefix === 'string' && typeof value === 'string', 'record_fixed_field');
  return field.prefix + value;
}

function allowsValues(record, alternatives, admittedFields, context) {
  return Array.isArray(alternatives) && alternatives.length > 0 && alternatives.some(option =>
    isRecord(option) && Object.keys(option).length > 0 && Object.entries(option).every(([column, candidates]) =>
      admittedFields.includes(column) && Array.isArray(candidates) &&
      candidates.some(value => Object.is(record[column], boundValue(value, context))),
    ),
  );
}

function relationName(value) {
  const [schema, table, ...extra] = value.split('.');
  requireBinding(extra.length === 0, 'record_identifier');
  return identifier(schema) + '.' + identifier(table);
}

function relatedWhere(match, context) {
  const fields = Object.entries(match);
  requireBinding(fields.length > 0, 'record_prerequisite_policy');
  const values = [];
  const predicates = fields.map(([field, rule]) => {
    const [column, ...segments] = field.split('.');
    let selector = identifier(column);
    if (segments.length > 0) {
      requireBinding(segments.every(segment => /^[a-z_][a-z0-9_]*$/.test(segment)), 'record_identifier');
      values.push(segments);
      selector = '(' + selector + ' #>> $' + values.length + '::text[])';
    }
    if (Array.isArray(rule.one_of)) {
      requireBinding(rule.one_of.length>0 && rule.one_of.length<=16, 'record_prerequisite_policy');
      values.push(rule.one_of.map(value => boundValue(value, context)));
      return selector + ' = ANY($' + values.length + ')';
    }
    values.push(boundValue(rule, context));
    return selector + ' IS NOT DISTINCT FROM $' + values.length;
  });
  return {where: predicates.join(' AND '), values};
}

async function lockPrerequisite(connection, prerequisite, context) {
  if (prerequisite === undefined) return;
  const {where, values} = relatedWhere(prerequisite.match, context);
  const {rows} = await connection.query(
    'SELECT 1 FROM ' + relationName(prerequisite.relation) + ' WHERE ' + where + ' FOR SHARE',
    values,
  );
  requireBinding(rows.length === 1, 'record_prerequisite_missing');
}

export async function readScopedRelatedRecord(database, policy, context) {
  requireBinding(Array.isArray(policy.fields) && policy.fields.length > 0 && policy.fields.length <= 30,
    'record_related_scope');
  const {where, values} = relatedWhere(policy.match, context);
  const {rows} = await database.query('SELECT ' + policy.fields.map(identifier).join(', ') + ' FROM ' +
    relationName(policy.relation) + ' WHERE ' + where + ' LIMIT 2', values);
  requireBinding(rows.length === 1, 'record_related_scope');
  return rows[0];
}

export function createScopedRecordStore(database, policy, context, {authorizeUpdate, authorizeInsert} = {}) {
  const relation = relationName(policy.relation);
  const {scope, key, fields, read_only_fields: readOnlyFields = [], fixed_fields: fixedFields = {}} = policy;
  const scopeColumns = Object.keys(scope);
  const identityColumns = [...scopeColumns, ...key];
  const writeColumns = [...identityColumns, ...fields, ...Object.keys(fixedFields)];
  const allColumns = [...writeColumns, ...readOnlyFields];
  requireBinding(
    scopeColumns.length > 0 && key.length > 0 && new Set(allColumns).size === allColumns.length,
    'record_scope',
  );
  const scopeValues = scopeColumns.map(column => {
    const field = scope[column];
    requireBinding(Object.hasOwn(context, field) && context[field] != null, 'record_scope');
    return context[field];
  });

  const fixedValues = Object.values(fixedFields).map(field => boundValue(field, context));

  const projected = allColumns.map(identifier).join(', ');
  const identity = identityColumns.map(identifier).join(', ');
  const conditions = identityColumns.map((column, index) => identifier(column) + ' = $' + (index + 1)).join(' AND ');
  const parameters = writeColumns.map((_, index) => '$' + (index + 1)).join(', ');
  const readSql = 'SELECT ' + projected + ' FROM ' + relation + ' WHERE ' + conditions;
  const insertSql = 'INSERT INTO ' + relation + ' (' + writeColumns.map(identifier).join(', ') + ') VALUES (' + parameters + ')' +
    ' ON CONFLICT (' + identity + ') DO NOTHING RETURNING ' + projected;

  async function read(recordKey, connection = database) {
    const {rows} = await connection.query(readSql, [...scopeValues, ...valuesFor(recordKey, key)]);
    requireBinding(rows.length <= 1, 'record_identity');
    return rows[0] ?? null;
  }

  async function insert(record) {
    const recordValues = valuesFor(record, [...key, ...fields]);
    for (const [column, rule] of Object.entries(policy.string_fields ?? {})) {
      const value=record[column];
      requireBinding(typeof value==='string' && value.length>=rule.min && value.length<=rule.max &&
        (rule.pattern===undefined || new RegExp(rule.pattern,'u').test(value)), 'record_value');
    }
    const recordKey = Object.fromEntries(key.map(column => [column, record[column]]));
    async function write(connection) {
      const {rows} = await connection.query(insertSql, [...scopeValues, ...recordValues, ...fixedValues]);
      if (rows.length === 1) return {inserted: true, row: rows[0]};
      requireBinding(rows.length === 0, 'record_identity');
      const row = await read(recordKey, connection);
      requireBinding(row !== null, 'record_readback');
      return {inserted: false, row};
    }
    if (!policy.quota && !policy.prerequisite && !policy.reuse && !authorizeInsert) return write(database);

    const connection = await database.connect();
    try {
      await connection.query('BEGIN');
      const prerequisites = Array.isArray(policy.prerequisite) ? policy.prerequisite : [policy.prerequisite];
      for (const prerequisite of prerequisites) await lockPrerequisite(connection, prerequisite, {...context, proposed:record});
      const existing = policy.reuse ? await reuseRecord(connection, record) : null;
      const prior = existing ?? (policy.quota ? await checkQuota(connection, recordKey) : null);
      await authorizeInsert?.();
      const result = prior === null ? await write(connection) : {inserted: false, row: prior};
      await authorizeInsert?.();
      await connection.query('COMMIT');
      return result;
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  async function reuseRecord(connection, record) {
    const {match}=policy.reuse;
    const keys=Object.keys(match);
    requireBinding(keys.length>0 && keys.every(column=>allColumns.includes(column)) &&
      scopeColumns.every(column=>Object.hasOwn(match,column)), 'record_reuse_policy');
    const {where,values}=relatedWhere(match,{...context,proposed:record});
    const lock=JSON.stringify([policy.relation,keys,values]);
    await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[lock]);
    const {rows}=await connection.query('SELECT '+projected+' FROM '+relation+' WHERE '+where+' LIMIT 2 FOR SHARE',values);
    requireBinding(rows.length<=1,'record_reuse_ambiguous');
    return rows[0]??null;
  }

  async function checkQuota(connection, recordKey) {
    const {field, maximum_context: limitName, ceiling} = policy.quota;
    const limit = context[limitName];
    requireBinding(Object.hasOwn(fixedFields, field) && Object.hasOwn(context, limitName) &&
      Number.isSafeInteger(ceiling) && Number.isSafeInteger(limit) && limit > 0 && limit <= ceiling, 'record_quota');
    const bucket = boundValue(fixedFields[field], context);
    const scope = [...scopeValues, bucket];
    const quotaColumns = [...scopeColumns, field];
    const predicates = quotaColumns.map((column, index) => identifier(column) + ' = $' + (index + 1)).join(' AND ');
    const lock = JSON.stringify([policy.relation, quotaColumns, scope]);
    await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [lock]);
    const prior = await read(recordKey, connection);
    if (prior !== null) return prior;
    const {rows} = await connection.query(
      'SELECT count(*) AS count FROM (SELECT 1 FROM ' + relation + ' WHERE ' + predicates + ' LIMIT ' + limit + ') hits',
      scope,
    );
    const count = Number(rows[0]?.count);
    requireBinding(Number.isSafeInteger(count) && count >= 0 && count < limit, 'record_quota_exhausted');
    return null;
  }

  async function update(input) {
    requireBinding(isRecord(input) && Object.keys(input).length === 3 && isRecord(input.changes), 'record_fields');
    const guard = policy.update;
    const setFields = Object.keys(guard?.set ?? {});
    const touch = guard?.touch ?? [];
    requireBinding(isRecord(guard) && Array.isArray(guard.expected) && guard.expected.length > 0 &&
      new Set(guard.expected).size === guard.expected.length && guard.expected.every(column => allColumns.includes(column)) &&
      Array.isArray(guard.fields) && new Set(guard.fields).size === guard.fields.length &&
      guard.fields.every(column => fields.includes(column)) &&
      setFields.every(column => Object.hasOwn(fixedFields, column) && !guard.fields.includes(column)) &&
      Array.isArray(touch) && new Set(touch).size === touch.length && touch.every(column => readOnlyFields.includes(column)),
      'record_update_policy');
    const keyValues = valuesFor(input.key, key);
    const oldValues = valuesFor(input.expected, guard.expected);
    for (const [column, rule] of Object.entries(guard.expected_context ?? {})) {
      const [name,...fields] = column.split('.');
      const actual = fields.reduce((value, field) =>
        isRecord(value) && Object.hasOwn(value, field) ? value[field] : undefined, input.expected[name]);
      requireBinding(guard.expected.includes(name) && Object.is(actual,boundValue(rule,context)), 'record_transition');
    }
    if (guard.allowed !== undefined) {
      requireBinding(allowsValues(input.expected,guard.allowed,guard.expected,context),'record_transition');
    }
    const agentColumns = guard.fields.filter(column => Object.hasOwn(input.changes, column));
    if (guard.required_fields !== undefined) {
      requireBinding(Array.isArray(guard.required_fields) &&
        guard.required_fields.every(column => agentColumns.includes(column)), 'record_required_changes');
    }
    if (guard.allowed_values !== undefined) {
      requireBinding(isRecord(guard.allowed_values) && Object.entries(guard.allowed_values).every(([column, candidates]) =>
        agentColumns.includes(column) && Array.isArray(candidates) &&
        candidates.some(value => Object.is(input.changes[column], boundValue(value, context))),
      ), 'record_change_value');
    }
    if (guard.allowed_changes !== undefined) {
      requireBinding(allowsValues(input.changes,guard.allowed_changes,agentColumns,context),'record_change_value');
    }
    const changedColumns = [...agentColumns, ...setFields];
    requireBinding(changedColumns.length > 0, 'record_fields');
    const nextValues = [...valuesFor(input.changes, agentColumns),
      ...Object.values(guard.set ?? {}).map(field => boundValue(field, context))];
    const unchanged = guard.expected.map((column, index) =>
      identifier(column) + ' IS NOT DISTINCT FROM $' + (identityColumns.length + index + 1),
    );
    const set = changedColumns.map((column, index) =>
      identifier(column) + ' = $' + (identityColumns.length + guard.expected.length + index + 1),
    );
    const assignments = [...set, ...touch.map(column => identifier(column) + ' = CURRENT_TIMESTAMP')];
    const sql = 'UPDATE ' + relation + ' SET ' + assignments.join(', ') + ' WHERE ' +
      [conditions, ...unchanged].join(' AND ') + ' RETURNING ' + projected;
    async function write(connection) {
      const {rows} = await connection.query(sql, [...scopeValues, ...keyValues, ...oldValues, ...nextValues]);
      if (rows.length === 1) return {updated: true, row: rows[0]};
      requireBinding(rows.length === 0, 'record_identity');
      return {updated: false, row: await read(input.key, connection)};
    }
    if (!guard.prerequisite && !authorizeUpdate) return write(database);
    const connection=await database.connect();
    try {
      await connection.query('BEGIN');
      if (guard.prerequisite) await lockPrerequisite(connection, guard.prerequisite, {...context, selected:input.key});
      await authorizeUpdate?.();
      const result=await write(connection);
      await authorizeUpdate?.();
      await connection.query('COMMIT');
      return result;
    } catch(error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  return {read, insert, update};
}
