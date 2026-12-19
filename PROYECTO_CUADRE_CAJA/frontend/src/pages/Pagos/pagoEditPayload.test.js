import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { construirPayloadEdicionPago } from './pagoEditPayload.js';

describe('construirPayloadEdicionPago', () => {
  it('sends the Vale split amounts and selected virtual medium', () => {
    const payload = construirPayloadEdicionPago({
      id_medio_pago: '3',
      monto: '130',
      monto_efectivo: '30',
      monto_virtual: '100',
      id_medio_virtual: '5',
      referencia_bancaria: 'REF-1',
      observacion: '',
    }, { esEfectivo: false, esVale: true });

    assert.deepEqual(payload, {
      id_medio_pago: 3,
      monto: 130,
      monto_efectivo: 30,
      monto_virtual: 100,
      id_medio_virtual: 5,
      referencia_bancaria: 'REF-1',
      observacion: null,
    });
  });

  it('keeps the existing payload shape for non-Vale edits', () => {
    const payload = construirPayloadEdicionPago({
      id_medio_pago: '2',
      monto: '100',
      referencia_bancaria: '',
      observacion: '',
    }, { esEfectivo: false, esVale: false });

    assert.deepEqual(payload, {
      id_medio_pago: 2,
      monto: 100,
      referencia_bancaria: null,
      observacion: null,
    });
  });
});
