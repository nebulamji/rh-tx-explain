// A D1 binding over node:sqlite for tests: prepare/bind/run/first/all with D1's result shapes.
export function d1(db) {
  return {prepare(sql) {
    const run = args => { const r = db.prepare(sql).run(...args); return {meta: {changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid)}}; };
    return {bind: (...args) => ({first: async () => db.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: db.prepare(sql).all(...args)})}),
      run: async () => { db.exec(sql); return {meta: {changes: 0}}; }, first: async () => db.prepare(sql).get() ?? null, all: async () => ({results: db.prepare(sql).all()})};
  }};
}
