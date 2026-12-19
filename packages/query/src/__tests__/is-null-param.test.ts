/**
 * A null test on a value KNOWN at emit time folds to the dialect's TRUE / FALSE,
 * and a param given no value keeps a slot the dialect can type. Postgres cannot
 * infer a type for a parameter whose one use is `$n IS NULL` ("could not
 * determine data type of parameter $n"), which broke every generated fn with an
 * optional filter (`:p IS NULL OR <test>`) there.
 */
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { fixture } from './_utils';
import { BaseDialect, PostgresDialect, SqliteDialect, SqlServerDialect } from '../sql/index';
import type { Dialect } from '../sql/dialect';
import { tableFns, TableFnSchema, type TableSpec } from '../ddl/index';
import type { ExprDef, JsonValue, QueryDef } from '../schema';

const fx = fixture();
const ref = (field: string): ExprDef => ({ kind: 'field-ref', source: 'user', field });
const param = (name: string): ExprDef => ({ kind: 'param', name });
const isNull = (value: ExprDef, not = false): ExprDef => ({ kind: 'is-null', value, ...(not ? { not: true } : {}) });
/** `:name IS NULL OR user.name = :name` — an optional filter, as a generated fn writes it. */
const optional: ExprDef = { kind: 'logical', op: 'or', operands: [isNull(param('name')), { kind: 'comparison', op: '=', left: ref('name'), right: param('name') }] };
const where = (w: ExprDef): QueryDef => ({ kind: 'select', from: { kind: 'type', type: 'user' }, fields: [{ expr: ref('id'), as: 'id' }], where: [w] });

const dialects: ReadonlyArray<{ dialect: Dialect; t: string; f: string; slot: string }> = [
  { dialect: new BaseDialect(), t: 'TRUE', f: 'FALSE', slot: '? IS NULL' },
  { dialect: new PostgresDialect(), t: 'TRUE', f: 'FALSE', slot: '$1::text IS NULL' },
  { dialect: new SqliteDialect(), t: 'TRUE', f: 'FALSE', slot: '? IS NULL' },
  { dialect: new SqlServerDialect(), t: '(1 = 1)', f: '(1 = 0)', slot: '@p1 IS NULL' },
];

describe('IS [NOT] NULL on a param or literal', () => {
  for (const { dialect, t, f, slot } of dialects) {
    describe(dialect.name, () => {
      it('folds a supplied value: the optional filter keeps only its test', () => {
        const out = fx.engine.toSQL(where(optional), dialect, { params: { name: 'Ann' } });
        expect(out.sql).toContain(`(${f} OR `);
        expect(out.sql).not.toContain('IS NULL');
        expect(out.params).toEqual(['Ann']);
      });

      it('folds a null or undefined value to a vacuous filter', () => {
        for (const value of [null, undefined]) {
          const params: Record<string, JsonValue> = {};
          Object.defineProperty(params, 'name', { value, enumerable: true });
          const out = fx.engine.toSQL(where(optional), dialect, { params });
          expect(out.sql).toContain(`(${t} OR `);
          expect(out.params).toEqual([null]);
        }
      });

      it('folds IS NOT NULL the other way', () => {
        expect(fx.engine.exprToSQL(isNull(param('p'), true), dialect, { params: { p: 3 } }).sql).toBe(t);
        expect(fx.engine.exprToSQL(isNull(param('p'), true), dialect, { params: { p: null } }).sql).toBe(f);
        expect(fx.engine.exprToSQL(isNull(param('p')), dialect, { params: { p: { a: 1 } } }).sql).toBe(f);
      });

      it('folds a literal operand', () => {
        expect(fx.engine.exprToSQL(isNull({ kind: 'literal', value: 'x' }), dialect).sql).toBe(f);
        expect(fx.engine.exprToSQL(isNull({ kind: 'literal', value: null }), dialect).sql).toBe(t);
        expect(fx.engine.exprToSQL(isNull({ kind: 'literal', value: null }, true), dialect).sql).toBe(f);
      });

      it('folds inside CASE WHEN', () => {
        const expr: ExprDef = { kind: 'case', branches: [{ when: isNull(param('p')), then: { kind: 'literal', value: 0 } }], else: param('p') };
        const out = fx.engine.exprToSQL(expr, dialect, { params: { p: 7 } });
        expect(out.sql).toContain(`WHEN ${f} THEN`);
        expect(out.params).toEqual([0, 7]);
      });

      it('keeps a typed slot for a param given no value', () => {
        const out = fx.engine.exprToSQL(isNull(param('p')), dialect);
        expect(out.sql).toBe(slot);
        expect(out.params).toEqual([null]);
        expect(fx.engine.exprToSQL(isNull(param('p'), true), dialect).sql).toBe(slot.replace('IS NULL', 'IS NOT NULL'));
      });

      it('leaves a column operand alone', () => {
        expect(fx.engine.toSQL(where(isNull(ref('age'))), dialect).sql).toMatch(/age["\]] IS NULL/);
      });
    });
  }
});

describe('generated table fns with optional filters', () => {
  const items: TableSpec = {
    name: 'items',
    columns: [
      { name: 'id', type: { kind: 'integer' }, nullable: false, generated: true },
      { name: 'title', type: { kind: 'text' }, nullable: false },
      { name: 'done', type: { kind: 'bool' }, nullable: false },
    ],
    primaryKey: ['id'],
    foreignKeys: [],
    unique: [],
  };
  const schema = new TableFnSchema([items]);
  const selectPage = tableFns('items', [items], { cap: 500 }).fns.find((fn) => fn.name === 'selectPage')!;
  const bind = (args: Record<string, JsonValue>): Record<string, JsonValue> => {
    const params: Record<string, JsonValue> = {};
    for (const p of schema.engine.parameters(selectPage.query)) params[p.name] = args[p.name] ?? null;
    return params;
  };

  it('emits no untyped null test on Postgres, given values or not', () => {
    for (const args of [{}, { done: true }, { title: 'a', done: false }]) {
      const out = schema.engine.toSQL(selectPage.query, 'postgres', { params: bind(args) });
      expect(out.sql).not.toMatch(/\$\d+ IS (NOT )?NULL/);
    }
    expect(schema.engine.toSQL(selectPage.query, 'postgres').sql).toMatch(/\$\d+::text IS NULL/);
  });

  it('runs on SQLite with and without the optional args', () => {
    const sqlite = new SqliteDialect();
    const db = new DatabaseSync(':memory:');
    for (const sql of sqlite.ddl.createTable(items).sql) db.exec(sql);
    db.exec(`INSERT INTO items (title, done) VALUES ('a', 1), ('b', 0), ('c', 1)`);
    const run = (args: Record<string, JsonValue>): unknown[] => {
      const out = schema.engine.toSQL(selectPage.query, 'sqlite', { params: bind(args) });
      return db.prepare(out.sql).all(...out.params).map((row) => row['title']);
    };
    expect(run({})).toEqual(['a', 'b', 'c']);
    expect(run({ done: true })).toEqual(['a', 'c']);
    expect(run({ done: false, title: 'b' })).toEqual(['b']);
  });
});
