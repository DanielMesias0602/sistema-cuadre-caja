import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

let queryCall;

mock.module('../src/repositories/base.repository.js', {
  namedExports: {
    query: async (sql, params) => {
      queryCall = { sql, params };
      return { rows: [] };
    },
  },
});

const { findOperacionesReport } = await import('../src/repositories/reporte.repository.js');

test('paginates operations by default and includes the total row count', async () => {
  await findOperacionesReport({});

  assert.match(queryCall.sql, /COUNT\(\*\) OVER\(\) AS total_count/);
  assert.match(queryCall.sql, /LIMIT \$1 OFFSET \$2/);
  assert.deepEqual(queryCall.params, [10, 0]);
});

test('uses the requested page and limit after existing filters', async () => {
  await findOperacionesReport({
    fecha_desde: '2026-11-01',
    page: 3,
    limit: 25,
  });

  assert.match(queryCall.sql, /o\.fecha >= \$1/);
  assert.match(queryCall.sql, /LIMIT \$2 OFFSET \$3/);
  assert.deepEqual(queryCall.params, ['2026-11-01', 25, 50]);
});
