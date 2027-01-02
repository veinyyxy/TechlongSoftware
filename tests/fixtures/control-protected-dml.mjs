import { getTableColumns, getTableName } from 'drizzle-orm';
import { appInstances, authInvitations, paymentCheckoutSessions, paymentRecords, subscriptionPurchaseOrders,
  userCredentials, workspaceMembers, workspaceProductEntitlements } from '../../db/postgres-schema.ts';
import { permissionDenied } from './control-web-acl.mjs';

const unmodeled = reason => Object.assign(Error('OFFLINE_PROTECTED_WRITE_UNMODELED'), reason && { reason });
const identifier = String.raw`(?:[a-z_]\w*|"[a-z_]\w*")`;
const qualified = new RegExp(String.raw`^(?:(${identifier})\s*\.\s*)?(${identifier})$`, 'i');
const tableTarget = String.raw`(?:(?:public|"public")\s*\.\s*)?(${identifier})`;
const writeTarget = new RegExp(String.raw`\b(INSERT INTO|UPDATE|DELETE FROM) ${tableTarget}(?=\s|\(|$)`, 'i');
const normalizeIdentifier = name => name.startsWith('"') ? name.slice(1, -1) : name.toLowerCase();
const tables = [paymentRecords, paymentCheckoutSessions, subscriptionPurchaseOrders, userCredentials,
  authInvitations, workspaceMembers, appInstances, workspaceProductEntitlements];
const columnsByTable = new Map(tables.map(table => [
  getTableName(table), new Set(Object.values(getTableColumns(table)).map(column => column.name)),
]));

export const protectedSqlText = sql => sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|\s+/g,
  token => /^\s/.test(token) ? ' ' : token).trim();

export function protectedWriteTarget(sql) {
  const match = writeTarget.exec(sql);
  return match && { operation: match[1].toUpperCase(), table: normalizeIdentifier(match[2]) };
}

function columnReference(sql, table, { allowQualified = false, allowExcluded = false } = {}) {
  const match = qualified.exec(sql);
  if (!match || match[1] && !allowQualified) throw unmodeled();
  const qualifier = match[1] && normalizeIdentifier(match[1]);
  const excluded = qualifier === 'excluded';
  if (qualifier && qualifier !== table && !(excluded && allowExcluded)) throw unmodeled('UNBOUND_QUALIFIER');
  const name = normalizeIdentifier(match[2]);
  if (!columnsByTable.get(table)?.has(name)) {
    throw Object.assign(Error(`column "${name}" does not exist on ${qualifier ?? table}`), { code: '42703', table, column: name });
  }
  return { name, excluded };
}

// These forms model the values, predicates and conflict expression used by the
// protected Web statements. An unsupported form stops before mutating rows.
function split(sql, delimiter = ',') {
  const parts = [];
  let start = 0, depth = 0, quote;
  for (let index = 0; index < sql.length; index++) {
    const char = sql[index];
    if (quote) {
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (depth === 0 && sql.slice(index, index + delimiter.length).toUpperCase() === delimiter) {
      parts.push(sql.slice(start, index).trim());
      start = index + delimiter.length;
      index = start - 1;
    }
    if (depth < 0) throw unmodeled();
  }
  if (quote || depth !== 0) throw unmodeled();
  return [...parts, sql.slice(start).trim()];
}

function expression(sql, context) {
  const { table, args, reads, allowExcluded } = context;
  if (/^\$[1-9]\d*$/.test(sql)) {
    const index = Number(sql.slice(1)) - 1;
    if (index >= args.length) throw unmodeled();
    return () => args[index] ?? null;
  }
  if (/^NULL$/i.test(sql)) return () => null;
  if (/^(TRUE|FALSE)$/i.test(sql)) return () => sql.toUpperCase() === 'TRUE';
  if (/^-?\d+(?:\.\d+)?$/.test(sql)) return () => Number(sql);
  if (/^'(?:[^']|'')*'$/.test(sql)) return () => sql.slice(1, -1).replaceAll("''", "'");
  if (qualified.test(sql)) {
    const { name, excluded } = columnReference(sql, table, { allowQualified: true, allowExcluded });
    reads.add(name);
    return (old, proposed) => (excluded ? proposed : old)?.[name] ?? null;
  }
  const coalesce = /^COALESCE\((.*)\)$/i.exec(sql);
  if (coalesce) {
    const terms = split(coalesce[1]).map(term => expression(term, context));
    return (old, excluded) => {
      for (const term of terms) {
        const value = term(old, excluded);
        if (value != null) return value;
      }
      return null;
    };
  }
  const searchedCase = /^CASE WHEN (.+) END$/i.exec(sql);
  if (searchedCase) {
    const [branches, fallback, extra] = split(searchedCase[1], ' ELSE ');
    if (!fallback || extra !== undefined) throw unmodeled();
    const cases = split(branches, ' WHEN ').map(branch => {
      const [when, then, rest] = split(branch, ' THEN ');
      if (!then || rest !== undefined) throw unmodeled();
      return [predicate(when, context), expression(then, context)];
    });
    const otherwise = expression(fallback, context);
    return (old, excluded) => {
      for (const [when, then] of cases) if (when(old, excluded) === true) return then(old, excluded);
      return otherwise(old, excluded);
    };
  }
  throw unmodeled();
}

function assignments(sql, context) {
  const terms = split(sql).map(term => {
    const match = /^(.+?)\s*=\s*(.+)$/.exec(term);
    if (!match) throw unmodeled();
    return [columnReference(match[1], context.table).name, expression(match[2], context)];
  });
  const result = new Map(terms);
  if (result.size !== terms.length) throw unmodeled();
  return result;
}

const comparisonPattern = new RegExp(String.raw`^(${identifier}(?:\s*\.\s*${identifier})?|\$\d+|-?\d+(?:\.\d+)?|'(?:[^']|'')*')\s*( IS NOT DISTINCT FROM | IS DISTINCT FROM |<>|!=|>=|<=|=|>|<)\s*(.+)$`, 'i');

function predicate(sql, context) {
  if (sql === undefined) return () => true;
  // Split by the lowest precedence operator first, outside quoted literals
  // and parentheses. Parse every branch before evaluating any row.
  for (const [operator, decisive] of [[' OR ', true], [' AND ', false]]) {
    const terms = split(sql, operator);
    if (terms.length === 1) continue;
    const checks = terms.map(term => predicate(term, context));
    return (old, excluded) => {
      const results = checks.map(check => check(old, excluded));
      return results.includes(decisive) ? decisive : results.includes(null) ? null : !decisive;
    };
  }
  if (sql.startsWith('(') && sql.endsWith(')')) return predicate(sql.slice(1, -1).trim(), context);
  if (/^(TRUE|FALSE|NULL)$/i.test(sql)) return expression(sql, context);
  const nullCheck = /^(.+?) IS (NOT )?NULL$/i.exec(sql);
  if (nullCheck) {
    const read = expression(nullCheck[1], context);
    return (old, excluded) => (read(old, excluded) === null) !== Boolean(nullCheck[2]);
  }
  const list = /^(.+?) IN\s*\((.+)\)$/i.exec(sql);
  if (list) {
    const left = expression(list[1], context);
    const items = split(list[2]).map(item => expression(item, context));
    return (old, excluded) => {
      const a = left(old, excluded);
      if (a === null) return null;
      const values = items.map(item => item(old, excluded));
      return values.includes(a) ? true : values.includes(null) ? null : false;
    };
  }
  const comparison = comparisonPattern.exec(sql);
  if (!comparison) throw unmodeled();
  const [, column, operation, value] = comparison;
  const left = expression(column, context);
  const right = expression(value, context);
  const op = operation.trim().toUpperCase();
  return (old, excluded) => {
    const a = left(old, excluded), b = right(old, excluded);
    if (op === 'IS NOT DISTINCT FROM') return a === b;
    if (op === 'IS DISTINCT FROM') return a !== b;
    if (a === null || b === null) return null;
    switch (op) {
      case '=': return a === b;
      case '<>':
      case '!=': return a !== b;
      case '>': return a > b;
      case '>=': return a >= b;
      case '<': return a < b;
      case '<=': return a <= b;
      default: throw unmodeled();
    }
  };
}

const insertPattern = new RegExp(String.raw`^INSERT INTO ${tableTarget}\s*\(([^)]+)\) VALUES\s*\((.*?)\)(?:\s+ON CONFLICT\s*\(([^)]+)\) DO UPDATE SET (.+))?$`, 'i');
const updatePattern = new RegExp(String.raw`^UPDATE ${tableTarget} SET (.+)$`, 'i');

export function protectedDml({ sql, args = [], table, rows, defaults, allowed, guard, constrain, validateResult }) {
  const reads = new Set();
  const [statement, returning, extra] = split(sql.replace(/;$/, ''), ' RETURNING ');
  if (extra !== undefined) throw unmodeled();
  const projection = returning ? split(returning).flatMap(column => column === '*' ? [...columnsByTable.get(table)] :
    [columnReference(column, table, { allowQualified: true }).name]) : [];
  for (const column of projection) reads.add(column);
  const insert = insertPattern.exec(statement);
  const update = updatePattern.exec(statement);
  if (!insert && !update || normalizeIdentifier((insert ?? update)[1]) !== table) throw unmodeled();
  const values = insert && split(insert[2]).map(column => columnReference(column, table).name);
  const conflict = insert?.[4] && split(insert[4]).map(column => columnReference(column, table).name);
  if (conflict && (table !== 'workspace_product_entitlements' || [...conflict].sort().join(',') !== 'product_id,workspace_id')) throw unmodeled();
  // The columns of an inferred unique index are read by the statement.
  for (const column of conflict ?? []) reads.add(column);
  const [set, condition, surplus] = split(conflict ? insert[5] : update?.[2] ?? '', ' WHERE ');
  if (surplus !== undefined || update && !condition) throw unmodeled();
  const context = { table, args, reads, allowExcluded: Boolean(conflict) };
  const assigned = set ? assignments(set, context) : new Map();
  const matches = predicate(condition, context);
  const literalReads = new Set();
  const inputs = insert && split(insert[3]).map(term => expression(term, { table, args, reads: literalReads }));
  if (insert && (literalReads.size || inputs.length !== values.length || new Set(values).size !== values.length)) throw unmodeled();
  // PostgreSQL checks all privileges before row lookup, even for a no-conflict
  // INSERT or a conflict whose UPDATE WHERE clause is false.
  if ((values ?? []).some(column => !allowed('INSERT', column)) || [...assigned.keys()].some(column => !allowed('UPDATE', column)) ||
      [...reads].some(column => !allowed('SELECT', column))) throw permissionDenied(table);

  const changes = [];
  const applyUpdate = (old, excluded) => {
    const next = { ...old, ...Object.fromEntries([...assigned].map(([column, value]) => [column, value(old, excluded)])) };
    guard('UPDATE', old, next);
    constrain(next, old);
    changes.push({ old, next });
  };
  if (insert) {
    const next = { ...defaults, ...Object.fromEntries(values.map((column, index) =>
      [column, inputs[index]()])) };
    guard('INSERT', null, next);
    const old = conflict && rows.find(row => conflict.every(column => next[column] != null && row[column] === next[column]));
    if (old) {
      if (matches(old, next) === true) applyUpdate(old, next);
    } else {
      constrain(next);
      changes.push({ next });
    }
  } else for (const old of rows.filter(row => matches(row) === true)) applyUpdate(old);

  if (validateResult && changes.length) {
    const updated = new Map(changes.filter(({ old }) => old).map(({ old, next }) => [old, next]));
    validateResult([...rows.map(row => updated.get(row) ?? row), ...changes.filter(({ old }) => !old).map(({ next }) => next)]);
  }

  for (const { old, next } of changes) {
    if (old) Object.assign(old, next);
    else rows.push(next);
  }
  return { command: insert ? 'INSERT' : 'UPDATE', rowCount: changes.length, fields: [],
    rows: projection.length ? changes.map(({ next }) =>
      Object.fromEntries(projection.map(column => [column, next[column] ?? null]))) : [] };
}
