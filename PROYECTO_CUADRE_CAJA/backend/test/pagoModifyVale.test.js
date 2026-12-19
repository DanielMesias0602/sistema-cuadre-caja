import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

let targetPayment;
let operation;
let otherPayments;
let existingCashPayment;
let paymentUpdates;
let createdPayments;
let operationUpdates;

mock.module('../src/repositories/pago.repository.js', {
  namedExports: {
    createPago: async (data) => {
      createdPayments.push(data);
      return { id_pago: 22, ...data };
    },
    findPagoById: async () => null,
    findPagosByOperacion: async () => [],
    updatePago: async (id, data) => {
      paymentUpdates.push({ id, data });
      return { id_pago: id, ...data };
    },
  },
});

mock.module('../src/repositories/operacion.repository.js', {
  namedExports: { findOperacionById: async () => null },
});

mock.module('../src/repositories/medioPago.repository.js', {
  namedExports: { findMedioPagoById: async () => null },
});

mock.module('../src/repositories/base.repository.js', {
  namedExports: {
    withTransaction: async (callback) => callback({
      query: async (sql, params) => {
        if (sql.includes('SELECT o.fecha')) return { rows: [{ fecha: '2026-11-25' }] };
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes('SELECT id_pago, id_operacion, id_medio_pago, monto')) {
          return { rows: [targetPayment] };
        }
        if (sql.includes('WHERE id_medio_pago = $1 AND estado = TRUE')) {
          return {
            rows: [Number(params[0]) === 3
              ? { id_medio_pago: 3, nombre: 'Vale', es_efectivo: false }
              : { id_medio_pago: 5, nombre: 'Yape', es_efectivo: false }],
          };
        }
        if (sql.includes('SELECT id_operacion, monto, estado')) {
          return { rows: [operation] };
        }
        if (sql.includes('SELECT cc.estado AS estado_cierre')) {
          return { rows: [{ estado_cierre: 'ABIERTO' }] };
        }
        if (sql.includes('SELECT id_pago, monto, estado')) {
          return { rows: otherPayments };
        }
        if (sql.includes('JOIN medio_pago') && sql.includes('es_efectivo')) {
          return { rows: existingCashPayment ? [existingCashPayment] : [] };
        }
        if (sql.includes('SELECT id_medio_pago') && sql.includes("LOWER(TRIM(nombre)) = 'efectivo'")) {
          return { rows: [{ id_medio_pago: 1 }] };
        }
        if (sql.includes('UPDATE operacion')) {
          operationUpdates.push({ sql, params });
          return { rows: [] };
        }
        return { rows: [] };
      },
    }),
  },
});

mock.module('../src/services/socket.service.js', {
  namedExports: { emitirEvento: () => {} },
});

const { modifyPago } = await import('../src/services/pago.service.js');

test.beforeEach(() => {
  targetPayment = {
    id_pago: 11,
    id_operacion: 7,
    id_medio_pago: 2,
    monto: '130.00',
    referencia_bancaria: null,
    observacion: null,
    estado: 'REGISTRADO',
  };
  operation = { id_operacion: 7, monto: '130.00', estado: 'PENDIENTE' };
  otherPayments = [];
  existingCashPayment = null;
  paymentUpdates = [];
  createdPayments = [];
  operationUpdates = [];
});

test('converts an existing payment into the virtual Vale part and creates the cash part', async () => {
  await modifyPago(11, {
    id_medio_pago: 3,
    monto: 130,
    monto_efectivo: 30,
    monto_virtual: 100,
    id_medio_virtual: 5,
    referencia_bancaria: 'REF-VALE',
  });

  assert.equal(paymentUpdates.length, 1);
  assert.equal(paymentUpdates[0].id, 11);
  assert.equal(paymentUpdates[0].data.id_medio_pago, 5);
  assert.equal(paymentUpdates[0].data.monto, 100);
  assert.equal(createdPayments.length, 1);
  assert.equal(createdPayments[0].monto, 30);
  assert.equal(createdPayments[0].estado, 'VERIFICADO');
  assert.equal(operationUpdates.length, 1);
  assert.match(operationUpdates[0].sql, /SET estado = \$1/);
  assert.deepEqual(operationUpdates[0].params, ['PAGADA', 7]);
});

test('does not create another cash payment when one already exists on the operation', async () => {
  existingCashPayment = { id_pago: 12, monto: '30.00', estado: 'VERIFICADO' };
  otherPayments = [existingCashPayment];

  await modifyPago(11, {
    id_medio_pago: 3,
    monto: 130,
    monto_efectivo: 0,
    monto_virtual: 100,
    id_medio_virtual: 5,
  });

  assert.equal(createdPayments.length, 0);
  assert.equal(paymentUpdates[0].data.monto, 100);
  assert.deepEqual(operationUpdates[0].params, ['PAGADA', 7]);
});

test('rejects Vale edits without both split amounts and a virtual payment method', async () => {
  await assert.rejects(
    modifyPago(11, { id_medio_pago: 3, monto: 130 }),
    { statusCode: 400 },
  );
  assert.equal(paymentUpdates.length, 0);
  assert.equal(createdPayments.length, 0);
});

test('compares Vale split totals in cents without floating point overpayment', async () => {
  operation = { id_operacion: 7, monto: '0.30', estado: 'PENDIENTE' };

  await modifyPago(11, {
    id_medio_pago: 3,
    monto: 0.3,
    monto_efectivo: 0.1,
    monto_virtual: 0.2,
    id_medio_virtual: 5,
  });

  assert.equal(createdPayments.length, 1);
  assert.equal(operationUpdates[0].params[0], 'PAGADA');
});
