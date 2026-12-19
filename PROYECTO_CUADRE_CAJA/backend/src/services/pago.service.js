import {
  createPago,
  findPagoById,
  findPagosByOperacion,
  updatePago
} from '../repositories/pago.repository.js';

import {
  findOperacionById
} from '../repositories/operacion.repository.js';

import {
  findMedioPagoById
} from '../repositories/medioPago.repository.js';

import {
  withTransaction
} from '../repositories/base.repository.js';
import { emitirEvento } from './socket.service.js';
import { construirObservacionesVale } from '../utils/vale.js';

export const registerPago = async (data) => {
  const {
    id_operacion,
    id_medio_pago,
    monto,
    monto_efectivo,
    monto_virtual,
    id_medio_virtual,
    referencia_bancaria = null,
    observacion = null
  } = data;

  if (!id_operacion || !id_medio_pago || monto === undefined) {
    const error = new Error(
      'id_operacion, id_medio_pago y monto son obligatorios'
    );
    error.statusCode = 400;
    throw error;
  }

  if (Number(monto) <= 0) {
    const error = new Error(
      'El monto del pago debe ser mayor que cero'
    );
    error.statusCode = 400;
    throw error;
  }

  const pago = await withTransaction(async (client) => {
    const fechaOperacionResult = await client.query(
      `SELECT fecha
       FROM operacion
       WHERE id_operacion = $1`,
      [id_operacion]
    );

    if (fechaOperacionResult.rows.length === 0) {
      const error = new Error('La operación no existe');
      error.statusCode = 404;
      throw error;
    }

    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('caja-turno:' || $1::date::text, 0))`,
      [fechaOperacionResult.rows[0].fecha]
    );

    /*
     * Consultamos el medio de pago para determinar el estado inicial.
     * Lógica de Caja Real: El efectivo se auto-verifica (validación física en Cierre de Caja).
     * Los pagos virtuales quedan pendientes para verificar en Evidencias.
     */
    const medioPagoResult = await client.query(
      `SELECT
         id_medio_pago,
         nombre,
         CASE
         WHEN LOWER(TRIM(nombre)) IN ('vale', 'deposito', 'depósito') THEN FALSE
         ELSE es_efectivo
       END AS es_efectivo
       FROM medio_pago
       WHERE id_medio_pago = $1 AND estado = TRUE`,
      [id_medio_pago]
    );

    if (medioPagoResult.rows.length === 0) {
      const error = new Error(
        'El medio de pago no existe'
      );
      error.statusCode = 404;
      throw error;
    }

    const medioPago = medioPagoResult.rows[0];
    const esVale = String(medioPago.nombre || '').trim().toLowerCase() === 'vale';
    const esEfectivo = medioPago.es_efectivo;
    const montoEfectivo = Number(monto_efectivo);
    const montoVirtual = Number(monto_virtual);
    const montoTotal = esVale ? montoEfectivo + montoVirtual : Number(monto);
    if (
      !Number.isFinite(montoTotal) ||
      montoTotal <= 0 ||
      (esVale && (
        !Number.isFinite(montoEfectivo) ||
        !Number.isFinite(montoVirtual) ||
        montoEfectivo <= 0 ||
        montoVirtual <= 0 ||
        Math.round(montoTotal * 100) !== Math.round(Number(monto) * 100)
      ))
    ) {
      const error = new Error(esVale
        ? 'El Vale requiere montos efectivo y virtual mayores que cero y un total válido'
        : 'El monto del pago debe ser mayor que cero');
      error.statusCode = 400;
      throw error;
    }

    const estadoInicial = esEfectivo ? 'VERIFICADO' : 'REGISTRADO';

    console.log(`[registerPago] id_medio_pago: ${id_medio_pago}, esEfectivo: ${esEfectivo}, estadoInicial: ${estadoInicial}`);

    /*
     * Bloqueamos la operación durante toda la transacción.
     * Esto evita que dos pagos concurrentes puedan superar
     * el monto de la operación.
     */
    const operacionResult = await client.query(
      `SELECT
         id_operacion,
         monto,
         estado
       FROM operacion
       WHERE id_operacion = $1
       FOR UPDATE`,
      [id_operacion]
    );

    if (operacionResult.rows.length === 0) {
      const error = new Error(
        'La operación no existe'
      );
      error.statusCode = 404;
      throw error;
    }

    const operacion = operacionResult.rows[0];

    const cierreResult = await client.query(
      `SELECT cc.estado AS estado_cierre
       FROM operacion o
       LEFT JOIN cierre_caja cc ON cc.id_cierre = o.id_cierre
       WHERE o.id_operacion = $1`,
      [id_operacion]
    );
    const cierre = cierreResult.rows[0];

    if (String(cierre?.estado_cierre || '').toUpperCase() === 'CERRADO') {
      const error = new Error(
        'No se pueden agregar pagos a una operación que pertenece a un cierre ya cerrado. Reabra el turno primero.'
      );
      error.statusCode = 409;
      throw error;
    }

    /*
     * Recuperamos los pagos registrados dentro
     * de la misma transacción.
     */
    const pagosResult = await client.query(
      `SELECT
         monto,
         estado
       FROM pago
       WHERE id_operacion = $1`,
      [id_operacion]
    );

    const totalPagadoCentimos = pagosResult.rows
      .filter((pago) => pago.estado !== 'ANULADO')
      .reduce(
        (total, pago) => total + Math.round(Number(pago.monto) * 100),
        0
      );

    const nuevoTotalCentimos = totalPagadoCentimos + Math.round(montoTotal * 100);
    const montoOperacionCentimos = Math.round(Number(operacion.monto) * 100);

    /*
     * Regla oficial:
     *
     * SUM(PAGO.monto) <= OPERACION.monto
     */
    if (nuevoTotalCentimos > montoOperacionCentimos) {
      const error = new Error(
        'El total de pagos no puede superar el monto total de la operación'
      );
      error.statusCode = 400;
      throw error;
    }

    /*
     * Primero registramos el pago con el estado determinado.
     */
    let pagosRegistrados;
    if (esVale) {
      const mediosValeResult = await client.query(
        `SELECT id_medio_pago, LOWER(TRIM(nombre)) AS nombre_normalizado
         FROM medio_pago
         WHERE estado = TRUE
           AND LOWER(TRIM(nombre)) IN ('efectivo', 'vale')`
      );
      const idMedioEfectivo = mediosValeResult.rows.find(
        (medio) => medio.nombre_normalizado === 'efectivo'
      )?.id_medio_pago;
      const idMedioVale = mediosValeResult.rows.find(
        (medio) => medio.nombre_normalizado === 'vale'
      )?.id_medio_pago;
      if (!idMedioEfectivo || !idMedioVale) {
        const error = new Error('Se requieren medios de pago activos "Efectivo" y "Vale"');
        error.statusCode = 409;
        throw error;
      }

      let idMedioVirtual = idMedioVale;
      if (id_medio_virtual !== undefined && id_medio_virtual !== null) {
        const medioVirtualResult = await client.query(
          `SELECT id_medio_pago, nombre, es_efectivo
           FROM medio_pago
           WHERE id_medio_pago = $1 AND estado = TRUE`,
          [id_medio_virtual]
        );
        const medioVirtual = medioVirtualResult.rows[0];
        if (
          !medioVirtual ||
          medioVirtual.es_efectivo ||
          String(medioVirtual.nombre || '').trim().toLowerCase() === 'vale'
        ) {
          const error = new Error('El medio virtual seleccionado no es válido');
          error.statusCode = 400;
          throw error;
        }
        idMedioVirtual = medioVirtual.id_medio_pago;
      }

      const observacionesVale = construirObservacionesVale(observacion);
      const pagoEfectivo = await createPago({
        id_operacion,
        id_medio_pago: idMedioEfectivo,
        monto: montoEfectivo,
        referencia_bancaria: null,
        observacion: observacionesVale.observacionEfectivo,
        estado: 'VERIFICADO'
      }, client);
      const pagoVale = await createPago({
        id_operacion,
        id_medio_pago: idMedioVirtual,
        monto: montoVirtual,
        referencia_bancaria,
        observacion: observacionesVale.observacionVirtual,
        estado: 'REGISTRADO'
      }, client);
      pagosRegistrados = [pagoEfectivo, pagoVale];
    } else {
      pagosRegistrados = [await createPago(
        {
          id_operacion,
          id_medio_pago,
          monto,
          referencia_bancaria,
          observacion,
          estado: estadoInicial
        },
        client
      )];
    }

    /*
     * Cuando el total pagado alcanza exactamente
     * el monto de la operación, la operación pasa
     * a PAGADA.
     *
     * No cambiamos el estado durante un pago parcial.
     */
    if (nuevoTotalCentimos === montoOperacionCentimos) {
      await client.query(
        `UPDATE operacion
         SET estado = 'PAGADA', fecha_modificacion = CURRENT_TIMESTAMP
         WHERE id_operacion = $1`,
        [id_operacion]
      );
    }

    return pagosRegistrados;
  });

  emitirEvento('pago_actualizado', { id: pago[0].id_pago, ids: pago.map((item) => item.id_pago) });
  return pago.length === 1 ? pago[0] : { pagos: pago, monto: monto };
};

export const modifyPago = async (idPago, data) => {
  const {
    id_medio_pago,
    monto,
    monto_efectivo,
    monto_virtual,
    id_medio_virtual,
    referencia_bancaria,
    observacion,
    estado
  } = data;

  if (referencia_bancaria !== undefined &&
      referencia_bancaria != null &&
      String(referencia_bancaria).trim().length > 100) {
    const error = new Error('La referencia bancaria no puede superar los 100 caracteres');
    error.statusCode = 400;
    throw error;
  }
  if (observacion !== undefined &&
      observacion != null &&
      String(observacion).trim().length > 500) {
    const error = new Error('La observación no puede superar los 500 caracteres');
    error.statusCode = 400;
    throw error;
  }

  const estadosPermitidos = ['REGISTRADO', 'VERIFICADO', 'ANULADO'];
  if (estado !== undefined && !estadosPermitidos.includes(estado)) {
    const error = new Error('Estado de pago no válido');
    error.statusCode = 400;
    throw error;
  }

  if (monto !== undefined) {
    const montoNum = Number(monto);
    if (!Number.isFinite(montoNum) || montoNum <= 0) {
      const error = new Error('El monto del pago debe ser mayor que cero');
      error.statusCode = 400;
      throw error;
    }
  }

  const resultado = await withTransaction(async (client) => {
    const fechaOperacionResult = await client.query(
      `SELECT o.fecha
       FROM pago p
       INNER JOIN operacion o ON o.id_operacion = p.id_operacion
       WHERE p.id_pago = $1`,
      [idPago]
    );

    if (fechaOperacionResult.rows.length === 0) {
      const error = new Error('El pago no existe');
      error.statusCode = 404;
      throw error;
    }

    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('caja-turno:' || $1::date::text, 0))`,
      [fechaOperacionResult.rows[0].fecha]
    );

    // 1. Lock and find the payment
    const pagoResult = await client.query(
      `SELECT id_pago, id_operacion, id_medio_pago, monto, referencia_bancaria, observacion, estado
       FROM pago
       WHERE id_pago = $1
       FOR UPDATE`,
      [idPago]
    );

    if (pagoResult.rows.length === 0) {
      const error = new Error('El pago no existe');
      error.statusCode = 404;
      throw error;
    }

    const pagoActual = pagoResult.rows[0];

    const nuevoIdMedioPago = id_medio_pago !== undefined
      ? Number(id_medio_pago)
      : Number(pagoActual.id_medio_pago);
    const medioPagoResult = await client.query(
      `SELECT id_medio_pago, nombre, CASE
         WHEN LOWER(TRIM(nombre)) IN ('vale', 'deposito', 'depósito') THEN FALSE
         ELSE es_efectivo
       END AS es_efectivo
       FROM medio_pago
       WHERE id_medio_pago = $1 AND estado = TRUE`,
      [nuevoIdMedioPago]
    );
    if (medioPagoResult.rows.length === 0) {
      const error = new Error('El medio de pago no existe o está inactivo');
      error.statusCode = 400;
      throw error;
    }
    const medioPagoSolicitado = medioPagoResult.rows[0];
    const esVale = String(medioPagoSolicitado.nombre || '').trim().toLowerCase() === 'vale';
    let medioPagoFinal = medioPagoSolicitado;
    let nuevoMontoPago = monto !== undefined ? Number(monto) : Number(pagoActual.monto);
    let efectivoVale = null;
    let medioEfectivoVale = null;

    if (esVale) {
      efectivoVale = Number(monto_efectivo);
      const virtualVale = Number(monto_virtual);
      if (
        !Number.isFinite(efectivoVale) ||
        efectivoVale < 0 ||
        !Number.isFinite(virtualVale) ||
        virtualVale <= 0 ||
        !Number.isInteger(Number(id_medio_virtual)) ||
        Number(id_medio_virtual) <= 0
      ) {
        const error = new Error(
          'El Vale requiere montos efectivo y virtual mayores que cero y un medio virtual válido'
        );
        error.statusCode = 400;
        throw error;
      }

      const medioVirtualResult = await client.query(
        `SELECT id_medio_pago, nombre,
           CASE
             WHEN LOWER(TRIM(nombre)) IN ('vale', 'deposito', 'depósito') THEN FALSE
             ELSE es_efectivo
           END AS es_efectivo
         FROM medio_pago
         WHERE id_medio_pago = $1 AND estado = TRUE`,
        [id_medio_virtual]
      );
      medioPagoFinal = medioVirtualResult.rows[0];
      if (
        !medioPagoFinal ||
        medioPagoFinal.es_efectivo ||
        String(medioPagoFinal.nombre || '').trim().toLowerCase() === 'vale'
      ) {
        const error = new Error('El medio virtual seleccionado no es válido');
        error.statusCode = 400;
        throw error;
      }
      nuevoMontoPago = virtualVale;
    }

    const referenciaSolicitada = referencia_bancaria !== undefined
      ? (referencia_bancaria == null ? null : String(referencia_bancaria).trim() || null)
      : pagoActual.referencia_bancaria;
    const nuevaReferencia = medioPagoFinal.es_efectivo
      ? null
      : referenciaSolicitada;
    const referenciaCambio = (pagoActual.referencia_bancaria || null) !== nuevaReferencia;

    // 2. Lock the associated operation
    const operacionResult = await client.query(
      `SELECT id_operacion, monto, estado
       FROM operacion
       WHERE id_operacion = $1
       FOR UPDATE`,
      [pagoActual.id_operacion]
    );

    if (operacionResult.rows.length === 0) {
      const error = new Error('La operación asociada no existe');
      error.statusCode = 404;
      throw error;
    }

    const operacion = operacionResult.rows[0];

    if (operacion.estado === 'ANULADA') {
      const error = new Error('No se pueden modificar pagos de una operación anulada');
      error.statusCode = 409;
      throw error;
    }

    const cierreResult = await client.query(
      `SELECT cc.estado AS estado_cierre
       FROM operacion o
       LEFT JOIN cierre_caja cc ON cc.id_cierre = o.id_cierre
       WHERE o.id_operacion = $1`,
      [operacion.id_operacion]
    );
    const cierre = cierreResult.rows[0];

    if (String(cierre?.estado_cierre || '').toUpperCase() === 'CERRADO') {
      const error = new Error('No se puede editar una operación de un turno ya cerrado');
      error.statusCode = 400;
      throw error;
    }

    // 3. Get all other active payments for this operation
    const otrosPagosResult = await client.query(
      `SELECT id_pago, monto, estado
       FROM pago
       WHERE id_operacion = $1 AND id_pago != $2`,
      [operacion.id_operacion, idPago]
    );

    const totalOtrosPagosCentimos = otrosPagosResult.rows
      .filter((p) => p.estado !== 'ANULADO')
      .reduce((acc, p) => acc + Math.round(Number(p.monto) * 100), 0);

    const nuevoEstadoPago = estado !== undefined
      ? estado
      : referenciaCambio && !medioPagoFinal.es_efectivo
        ? 'REGISTRADO'
        : pagoActual.estado;

    let pagoEfectivoValeExistente = null;
    if (esVale && nuevoEstadoPago !== 'ANULADO') {
      const efectivoExistenteResult = await client.query(
        `SELECT p.id_pago, p.monto, p.estado
         FROM pago p
         INNER JOIN medio_pago mp ON mp.id_medio_pago = p.id_medio_pago
         WHERE p.id_operacion = $1
           AND p.id_pago != $2
           AND (mp.es_efectivo IS TRUE OR LOWER(TRIM(mp.nombre)) = 'efectivo')
           AND COALESCE(p.estado, '') NOT IN ('ANULADO', 'ANULADA')
         ORDER BY p.id_pago
         LIMIT 1`,
        [operacion.id_operacion, idPago]
      );
      pagoEfectivoValeExistente = efectivoExistenteResult.rows[0] || null;

      if (!pagoEfectivoValeExistente) {
        if (efectivoVale <= 0) {
          const error = new Error('El monto en efectivo del Vale debe ser mayor que cero');
          error.statusCode = 400;
          throw error;
        }
        const medioEfectivoResult = await client.query(
          `SELECT id_medio_pago
           FROM medio_pago
           WHERE estado = TRUE AND LOWER(TRIM(nombre)) = 'efectivo'
           LIMIT 1`
        );
        medioEfectivoVale = medioEfectivoResult.rows[0];
        if (!medioEfectivoVale) {
          const error = new Error('Se requiere un medio de pago activo "Efectivo" para el Vale');
          error.statusCode = 409;
          throw error;
        }
      }
    }

    const montoPagoCentimos = nuevoEstadoPago !== 'ANULADO'
      ? Math.round(nuevoMontoPago * 100)
      : 0;
    const montoEfectivoValeCentimos = esVale &&
      nuevoEstadoPago !== 'ANULADO' &&
      !pagoEfectivoValeExistente
      ? Math.round(efectivoVale * 100)
      : 0;
    const nuevoTotalPagadoCentimos = totalOtrosPagosCentimos
      + montoPagoCentimos
      + montoEfectivoValeCentimos;
    const montoOperacionCentimos = Math.round(Number(operacion.monto) * 100);

    if (nuevoTotalPagadoCentimos > montoOperacionCentimos) {
      const error = new Error('El total de pagos recalculado no puede superar el monto de la operación');
      error.statusCode = 400;
      throw error;
    }

    // 4. Update the payment
    const pagoActualizado = await updatePago(
      idPago,
      {
        id_medio_pago: esVale ? medioPagoFinal.id_medio_pago : nuevoIdMedioPago,
        monto: monto !== undefined || esVale ? nuevoMontoPago : undefined,
        referencia_bancaria: nuevaReferencia,
        observacion: esVale
          ? construirObservacionesVale(observacion ?? pagoActual.observacion).observacionVirtual
          : observacion,
        estado: nuevoEstadoPago
      },
      client
    );

    let pagoEfectivoVale = null;
    if (esVale && nuevoEstadoPago !== 'ANULADO' && !pagoEfectivoValeExistente) {
      const observacionVale = construirObservacionesVale(observacion ?? pagoActual.observacion);
      pagoEfectivoVale = await createPago({
        id_operacion: operacion.id_operacion,
        id_medio_pago: medioEfectivoVale.id_medio_pago,
        monto: efectivoVale,
        referencia_bancaria: null,
        observacion: observacionVale.observacionEfectivo,
        estado: 'VERIFICADO'
      }, client);
    }

    if (referenciaCambio && !medioPagoFinal.es_efectivo) {
      await client.query(
        `UPDATE verificacion_pago
         SET estado_verificacion = 'PENDIENTE',
             observacion = 'Referencia bancaria actualizada; requiere nueva conciliación'
         WHERE id_pago = $1`,
        [idPago]
      );
    }

    // 5. Update operation status if needed
    let nuevoEstadoOperacion = operacion.estado;
    if (nuevoTotalPagadoCentimos === montoOperacionCentimos) {
      nuevoEstadoOperacion = 'PAGADA';
    } else {
      nuevoEstadoOperacion = 'PENDIENTE';
    }

    if (nuevoEstadoOperacion !== operacion.estado) {
      await client.query(
        `UPDATE operacion
         SET estado = $1,
             fecha_modificacion = CURRENT_TIMESTAMP
         WHERE id_operacion = $2`,
        [nuevoEstadoOperacion, operacion.id_operacion]
      );
    }

    return { pagoActualizado, pagoEfectivoVale };
  });

  emitirEvento('pago_actualizado', {
    id: resultado.pagoActualizado.id_pago,
    ids: [resultado.pagoActualizado.id_pago, resultado.pagoEfectivoVale?.id_pago].filter(Boolean)
  });
  return resultado.pagoActualizado;
};

export const getPagoById = async (idPago) => {
  return findPagoById(idPago);
};

export const getPagosByOperacion = async (idOperacion) => {
  return findPagosByOperacion(idOperacion);
};