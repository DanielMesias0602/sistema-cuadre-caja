import { query } from './base.repository.js';

const buildOperationFilters = (filters, startIndex = 1) => {
  const conditions = [];
  const params = [];
  let index = startIndex;

  if (filters.fecha_desde) {
    conditions.push(`o.fecha >= $${index++}`);
    params.push(filters.fecha_desde);
  }

  if (filters.fecha_hasta) {
    conditions.push(`o.fecha <= $${index++}`);
    params.push(filters.fecha_hasta);
  }

  if (filters.turno) {
    conditions.push(`cc.turno = $${index++}`);
    params.push(filters.turno);
  }

  if (filters.estado) {
    conditions.push(`o.estado = $${index++}`);
    params.push(filters.estado);
  }

  if (filters.id_medio_pago) {
    conditions.push(`EXISTS (
      SELECT 1
      FROM pago pf
      WHERE pf.id_operacion = o.id_operacion
        AND pf.id_medio_pago = $${index++}
    )`);
    params.push(filters.id_medio_pago);
  }

  if (filters.comprobante) {
    conditions.push(`(
      c.serie ILIKE $${index}
      OR c.numero ILIKE $${index}
      OR CONCAT(c.serie, '-', c.numero) ILIKE $${index}
    )`);
    params.push(`%${filters.comprobante}%`);
    index++;
  }

  if (filters.search) {
    conditions.push(`(
      c.tipo_comprobante ILIKE $${index}
      OR c.serie ILIKE $${index}
      OR c.numero ILIKE $${index}
      OR CONCAT(c.serie, '-', c.numero) ILIKE $${index}
      OR CONCAT(u.nombres, ' ', u.apellidos) ILIKE $${index}
    )`);
    params.push(`%${filters.search}%`);
    index++;
  }

  return {
    sql: conditions.length ? `WHERE ${conditions.join('\nAND ')}` : '',
    params
  };
};

const buildDateFilters = (filters, alias, startIndex = 1) => {
  const conditions = [];
  const params = [];
  let index = startIndex;

  if (filters.fecha_desde) {
    conditions.push(`${alias}.fecha >= $${index++}`);
    params.push(filters.fecha_desde);
  }

  if (filters.fecha_hasta) {
    conditions.push(`${alias}.fecha <= $${index++}`);
    params.push(filters.fecha_hasta);
  }

  return {
    sql: conditions.length ? `WHERE ${conditions.join('\nAND ')}` : '',
    params
  };
};

export const findOperacionesReport = async (filters = {}, { paginate = true } = {}) => {
  const filter = buildOperationFilters(filters);
  const page = Number.isSafeInteger(Number(filters.page)) && Number(filters.page) > 0
    ? Number(filters.page)
    : 1;
  const requestedLimit = Number.isSafeInteger(Number(filters.limit)) && Number(filters.limit) > 0
    ? Number(filters.limit)
    : 10;
  const limit = Math.min(requestedLimit, 100);
  const offset = (page - 1) * limit;
  const paginationSql = paginate && filters.all !== true
    ? `LIMIT $${filter.params.length + 1} OFFSET $${filter.params.length + 2}`
    : '';
  const queryParams = paginationSql
    ? [...filter.params, limit, offset]
    : filter.params;

  const result = await query(
    `SELECT
       COUNT(*) OVER() AS total_count,
       o.id_operacion,
       o.fecha::text AS fecha,
       o.id_cierre,
       cc.turno,
       o.id_usuario,
       CONCAT(u.nombres, ' ', u.apellidos) AS usuario,
       c.id_comprobante,
       c.tipo_comprobante,
       c.serie,
       c.numero,
       c.fecha::text AS fecha_comprobante,
       c.monto AS monto_comprobante,
       c.cliente,
       c.vendedor,
       c.hora::text AS hora,
       c.moneda,
       c.igv,
       c.op_gravada,
       c.items,
       o.monto AS monto_operacion,
       o.estado AS estado_operacion,
       COALESCE(
         jsonb_agg(
           DISTINCT jsonb_build_object(
             'id_pago', p.id_pago,
             'id_medio_pago', mp.id_medio_pago,
             'medio_pago', CASE
               WHEN mp.es_efectivo IS TRUE OR LOWER(TRIM(mp.nombre)) = 'efectivo'
                 THEN mp.nombre
               WHEN p.observacion ILIKE '%[VALE]%'
                 OR LOWER(TRIM(mp.nombre)) = 'vale' THEN 'Vale'
               ELSE mp.nombre
             END,
             'es_efectivo', CASE
               WHEN mp.es_efectivo IS TRUE OR LOWER(TRIM(mp.nombre)) = 'efectivo' THEN TRUE
               WHEN LOWER(TRIM(mp.nombre)) IN ('vale', 'deposito', 'depósito') THEN FALSE
               ELSE mp.es_efectivo
             END,
             'monto', p.monto,
             'estado', p.estado,
             'referencia_bancaria', p.referencia_bancaria,
             'observacion', p.observacion
           )
         ) FILTER (WHERE p.id_pago IS NOT NULL),
         '[]'::jsonb
       ) AS pagos,
       COUNT(DISTINCT e.id_evidencia)::INTEGER AS total_evidencias,
       COUNT(DISTINCT vp.id_verificacion)::INTEGER AS total_verificaciones,
       CASE WHEN a.id_anulacion IS NULL THEN FALSE ELSE TRUE END AS anulada,
       (SELECT COUNT(*) FROM nota_credito nc2 WHERE nc2.id_comprobante_original = o.id_comprobante)::INTEGER AS total_notas_credito,
       (SELECT COALESCE(SUM(nc2.monto), 0) FROM nota_credito nc2 WHERE nc2.id_comprobante_original = o.id_comprobante) AS total_notas_credito_monto,
       -- NUEVO: operación requiere verificación si tiene pago no efectivo sin evidencia EMPRESA
       CASE
         WHEN EXISTS (
           SELECT 1 FROM pago p2
           INNER JOIN medio_pago mp2 ON mp2.id_medio_pago = p2.id_medio_pago
           WHERE p2.id_operacion = o.id_operacion
             AND (
               mp2.es_efectivo = FALSE
               OR LOWER(TRIM(mp2.nombre)) IN ('vale', 'deposito', 'depósito')
             )
             AND COALESCE(p2.estado, '') NOT IN ('ANULADO', 'ANULADA')
         )
         AND NOT EXISTS (
           SELECT 1 FROM evidencia e2
           WHERE e2.id_operacion = o.id_operacion
             AND e2.tipo_evidencia = 'EMPRESA'
         )
         THEN TRUE
         ELSE FALSE
       END AS requiere_verificacion
     FROM operacion o
     INNER JOIN comprobante c
       ON c.id_comprobante = o.id_comprobante
     INNER JOIN usuario u
       ON u.id_usuario = o.id_usuario
     LEFT JOIN cierre_caja cc
       ON cc.id_cierre = o.id_cierre
     LEFT JOIN pago p
       ON p.id_operacion = o.id_operacion
     LEFT JOIN medio_pago mp
       ON mp.id_medio_pago = p.id_medio_pago
     LEFT JOIN evidencia e
       ON e.id_operacion = o.id_operacion
     LEFT JOIN verificacion_pago vp
       ON vp.id_pago = p.id_pago
     LEFT JOIN anulacion a
       ON a.id_comprobante = o.id_comprobante
     ${filter.sql}
     GROUP BY
       o.id_operacion,
       o.fecha,
       o.id_cierre,
       cc.turno,
       o.id_usuario,
       u.nombres,
       u.apellidos,
       c.id_comprobante,
       c.tipo_comprobante,
       c.serie,
       c.numero,
       c.fecha,
       c.monto,
       c.cliente,
       c.vendedor,
       c.hora,
       c.moneda,
       c.igv,
       c.op_gravada,
       c.items,
       o.monto,
       o.estado,
       a.id_anulacion
     ORDER BY o.fecha DESC, o.id_operacion DESC
     ${paginationSql}`,
    queryParams
  );

  return result.rows;
};

export const findPagosPorMedioReport = async (filters) => {
  const filter = buildOperationFilters(filters);
  
  // Agregamos la condición para excluir pagos anulados
  const whereCondition = filter.sql
    ? `${filter.sql} AND COALESCE(p.estado, '') NOT IN ('ANULADO', 'ANULADA') AND o.estado != 'ANULADA'`
    : `WHERE COALESCE(p.estado, '') NOT IN ('ANULADO', 'ANULADA') AND o.estado != 'ANULADA'`;

  const result = await query(
    `SELECT
       CASE
        WHEN mp.es_efectivo IS TRUE OR LOWER(TRIM(mp.nombre)) = 'efectivo' THEN mp.id_medio_pago
        WHEN p.observacion ILIKE '%[VALE]%'
          OR LOWER(TRIM(mp.nombre)) = 'vale' THEN NULL
        ELSE mp.id_medio_pago
       END AS id_medio_pago,
       CASE
        WHEN mp.es_efectivo IS TRUE OR LOWER(TRIM(mp.nombre)) = 'efectivo' THEN mp.nombre
        WHEN p.observacion ILIKE '%[VALE]%'
          OR LOWER(TRIM(mp.nombre)) = 'vale' THEN 'Vale'
        ELSE mp.nombre
       END AS medio_pago,
       CASE
        WHEN mp.es_efectivo IS TRUE OR LOWER(TRIM(mp.nombre)) = 'efectivo' THEN TRUE
        WHEN p.observacion ILIKE '%[VALE]%'
          OR LOWER(TRIM(mp.nombre)) IN ('vale', 'deposito', 'depósito') THEN FALSE
         ELSE mp.es_efectivo
       END AS es_efectivo,
       COUNT(p.id_pago)::INTEGER AS cantidad_pagos,
       COUNT(DISTINCT p.id_operacion)::INTEGER AS cantidad_operaciones,
       COALESCE(SUM(p.monto), 0) AS total_monto
     FROM pago p
     INNER JOIN operacion o
       ON o.id_operacion = p.id_operacion
     INNER JOIN comprobante c
       ON c.id_comprobante = o.id_comprobante
     INNER JOIN usuario u
       ON u.id_usuario = o.id_usuario
     LEFT JOIN cierre_caja cc
       ON cc.id_cierre = o.id_cierre
     INNER JOIN medio_pago mp
       ON mp.id_medio_pago = p.id_medio_pago
     ${whereCondition}
     GROUP BY
       CASE
         WHEN mp.es_efectivo IS TRUE OR LOWER(TRIM(mp.nombre)) = 'efectivo' THEN mp.nombre
         WHEN p.observacion ILIKE '%[VALE]%'
           OR LOWER(TRIM(mp.nombre)) = 'vale' THEN 'Vale'
         ELSE mp.nombre
       END,
       CASE
         WHEN mp.es_efectivo IS TRUE OR LOWER(TRIM(mp.nombre)) = 'efectivo' THEN TRUE
         WHEN p.observacion ILIKE '%[VALE]%'
           OR LOWER(TRIM(mp.nombre)) IN ('vale', 'deposito', 'depósito') THEN FALSE
         ELSE mp.es_efectivo
       END,
       CASE
         WHEN mp.es_efectivo IS TRUE OR LOWER(TRIM(mp.nombre)) = 'efectivo' THEN mp.id_medio_pago
         WHEN p.observacion ILIKE '%[VALE]%'
           OR LOWER(TRIM(mp.nombre)) = 'vale' THEN NULL
         ELSE mp.id_medio_pago
       END
     ORDER BY medio_pago`,
    filter.params
  );

  return result.rows;
};

export const findCierresReport = async (filters) => {
  const filter = buildDateFilters(filters, 'cc');

  const result = await query(
    `SELECT
       cc.id_cierre,
       cc.fecha::text AS fecha,
       cc.turno,
       cc.id_usuario_responsable,
       CONCAT(u.nombres, ' ', u.apellidos) AS responsable,
       cc.total_ingresos,
       cc.total_no_efectivo,
       cc.efectivo_esperado,
       cc.total_salidas,
       cc.efectivo_despues_salidas,
       cc.efectivo_fisico,
       cc.diferencia,
       cc.estado,
       cc.fecha_fin
     FROM cierre_caja cc
     INNER JOIN usuario u
       ON u.id_usuario = cc.id_usuario_responsable
     ${filter.sql}
     ORDER BY cc.fecha DESC, cc.id_cierre DESC`,
    filter.params
  );

  return result.rows;
};

export const findDiferenciasReport = async (filters) => {
  const conditions = ['cc.diferencia <> 0'];
  const params = [];
  let index = 1;

  if (filters.fecha_desde) {
    conditions.push(`cc.fecha >= $${index++}`);
    params.push(filters.fecha_desde);
  }

  if (filters.fecha_hasta) {
    conditions.push(`cc.fecha <= $${index++}`);
    params.push(filters.fecha_hasta);
  }

  const whereSql = `WHERE ${conditions.join('\nAND ')}`;

  const result = await query(
    `SELECT
       cc.id_cierre,
       cc.fecha::text AS fecha,
       cc.turno,
       cc.efectivo_esperado,
       cc.total_salidas,
       cc.efectivo_despues_salidas,
       cc.efectivo_fisico,
       cc.diferencia,
       cc.estado,
       CONCAT(u.nombres, ' ', u.apellidos) AS responsable,
       COUNT(DISTINCT o.id_operacion)::INTEGER AS operaciones_del_cierre
     FROM cierre_caja cc
     INNER JOIN usuario u
       ON u.id_usuario = cc.id_usuario_responsable
     LEFT JOIN operacion o
       ON o.id_cierre = cc.id_cierre
     ${whereSql}
     GROUP BY
       cc.id_cierre,
       cc.fecha,
       cc.turno,
       cc.efectivo_esperado,
       cc.total_salidas,
       cc.efectivo_despues_salidas,
       cc.efectivo_fisico,
       cc.diferencia,
       cc.estado,
       u.nombres,
       u.apellidos
     ORDER BY cc.fecha DESC, cc.id_cierre DESC`,
    params
  );

  return result.rows;
};

export const findSalidasReport = async (filters) => {
  const filter = buildDateFilters(filters, 'sc');

  const result = await query(
    `SELECT
       sc.id_salida,
       sc.fecha::text AS fecha,
       sc.id_cierre,
       cc.turno,
       sc.id_tipo_salida,
       ts.nombre AS tipo_salida,
       sc.id_usuario,
       CONCAT(u.nombres, ' ', u.apellidos) AS usuario,
       sc.id_comprobante,
       CASE
         WHEN sc.id_comprobante IS NULL THEN NULL
         ELSE CONCAT(c.tipo_comprobante, ' ', c.serie, '-', c.numero)
       END AS comprobante,
       sc.monto,
       sc.motivo,
       sc.observacion,
       sc.storage_key,
       sc.fecha_registro
     FROM salida_caja sc
     INNER JOIN cierre_caja cc
       ON cc.id_cierre = sc.id_cierre
     INNER JOIN tipo_salida ts
       ON ts.id_tipo_salida = sc.id_tipo_salida
     INNER JOIN usuario u
       ON u.id_usuario = sc.id_usuario
     LEFT JOIN comprobante c
       ON c.id_comprobante = sc.id_comprobante
     ${filter.sql}
     ORDER BY sc.fecha DESC, sc.id_salida DESC`,
    filter.params
  );

  return result.rows;
};

export const findEvidenciasVerificacionesReport = async (filters) => {
  const filter = buildOperationFilters(filters);

  const result = await query(
    `SELECT
       o.id_operacion,
       o.fecha::text AS fecha,
       cc.turno,
       c.tipo_comprobante,
       c.serie,
       c.numero,
       p.id_pago,
       CASE
         WHEN COALESCE(mp.es_efectivo, FALSE)
           OR LOWER(TRIM(mp.nombre)) = 'efectivo' THEN mp.nombre
         WHEN COALESCE(p.observacion, '') ILIKE '%[VALE]%'
           OR LOWER(TRIM(mp.nombre)) = 'vale' THEN 'Vale'
         ELSE mp.nombre
       END AS medio_pago,
       p.monto AS monto_pago,
       p.estado AS estado_pago,
       e.id_evidencia,
       e.tipo_evidencia,
       e.storage_key,
       e.fecha_evidencia::text AS fecha_evidencia,
       e.observacion AS observacion_evidencia,
       vp.id_verificacion,
       vp.estado_verificacion,
       vp.monto_comparado,
       vp.fecha_comparada::text AS fecha_comparada,
       vp.referencia_bancaria_comparada,
       vp.observacion AS observacion_verificacion
     FROM operacion o
     INNER JOIN comprobante c
       ON c.id_comprobante = o.id_comprobante
     LEFT JOIN cierre_caja cc
       ON cc.id_cierre = o.id_cierre
     LEFT JOIN pago p
       ON p.id_operacion = o.id_operacion
     LEFT JOIN medio_pago mp
       ON mp.id_medio_pago = p.id_medio_pago
     LEFT JOIN evidencia e
       ON e.id_operacion = o.id_operacion
     LEFT JOIN verificacion_pago vp
       ON vp.id_pago = p.id_pago
     ${filter.sql}
     ORDER BY o.fecha DESC, o.id_operacion DESC, p.id_pago, e.id_evidencia, vp.id_verificacion`,
    filter.params
  );

  return result.rows;
};

export const findConciliacionReport = async (filters) => {
  const dateFilter = buildDateFilters(filters, 'co');

  const conciliaciones = await query(
    `SELECT
       co.id_conciliacion,
       co.fecha::text AS fecha,
       co.id_usuario,
       CONCAT(u.nombres, ' ', u.apellidos) AS usuario,
       co.diferencia_detectada,
       co.resultado,
       co.observacion,
       co.fecha_registro
     FROM conciliacion co
     INNER JOIN usuario u
       ON u.id_usuario = co.id_usuario
     ${dateFilter.sql}
     ORDER BY co.fecha DESC, co.id_conciliacion DESC`,
    dateFilter.params
  );

  const detalles = await query(
    `SELECT
       dc.id_detalle,
       dc.id_conciliacion,
       dc.id_operacion,
       o.fecha::text AS fecha_operacion,
       c.tipo_comprobante,
       c.serie,
       c.numero,
       o.monto,
       o.estado AS estado_operacion,
       cc.id_cierre,
       cc.turno,
       dc.resultado,
       dc.observacion
     FROM detalle_conciliacion dc
     INNER JOIN conciliacion co
       ON co.id_conciliacion = dc.id_conciliacion
     INNER JOIN operacion o
       ON o.id_operacion = dc.id_operacion
     INNER JOIN comprobante c
       ON c.id_comprobante = o.id_comprobante
     LEFT JOIN cierre_caja cc
       ON cc.id_cierre = o.id_cierre
     ${dateFilter.sql}
     ORDER BY dc.id_conciliacion DESC, dc.id_detalle`,
    dateFilter.params
  );

  const cierres = await query(
    `SELECT DISTINCT
       cc.id_cierre,
       cc.fecha::text AS fecha,
       cc.turno,
       cc.id_usuario_responsable,
       CONCAT(u.nombres, ' ', u.apellidos) AS responsable,
       cc.total_ingresos,
       cc.total_no_efectivo,
       cc.efectivo_esperado,
       cc.total_salidas,
       cc.efectivo_despues_salidas,
       cc.efectivo_fisico,
       cc.diferencia,
       cc.estado,
       cc.fecha_fin
     FROM detalle_conciliacion dc
     INNER JOIN operacion o
       ON o.id_operacion = dc.id_operacion
     INNER JOIN cierre_caja cc
       ON cc.id_cierre = o.id_cierre
     INNER JOIN usuario u
       ON u.id_usuario = cc.id_usuario_responsable
     WHERE dc.id_conciliacion IN (
       SELECT co2.id_conciliacion
       FROM conciliacion co2
       ${dateFilter.sql.replaceAll('co.', 'co2.')}
     )
     ORDER BY fecha DESC, id_cierre DESC`,
    dateFilter.params
  );

  const operaciones = await findOperacionesReport(filters, { paginate: false });
  const salidas = await findSalidasReport(filters);

  return {
    conciliaciones: conciliaciones.rows,
    detalles: detalles.rows,
    cierres: cierres.rows,
    operaciones,
    salidas
  };
};

export const findDashboardReport = async (filters) => {
  const fechaDesde = filters.fecha_desde || null;
  const fechaHasta = filters.fecha_hasta || null;
  const params = [fechaDesde, fechaHasta];

  const resumen = await query(
    `WITH operaciones_filtradas AS (
       SELECT o.id_operacion, o.monto
       FROM operacion o
       WHERE o.estado != 'ANULADA'
         AND ($1::date IS NULL OR o.fecha >= $1::date)
         AND ($2::date IS NULL OR o.fecha <= $2::date)
     ),
     pagos_no_efectivo AS (
       SELECT COALESCE(SUM(p.monto), 0) AS total
       FROM pago p
       INNER JOIN medio_pago mp ON mp.id_medio_pago = p.id_medio_pago
       INNER JOIN operaciones_filtradas of ON of.id_operacion = p.id_operacion
       WHERE (mp.es_efectivo = FALSE
         OR LOWER(TRIM(mp.nombre)) IN ('vale', 'deposito', 'depósito'))
         AND COALESCE(p.estado, '') NOT IN ('ANULADO', 'ANULADA') 
     )

     SELECT
       (SELECT COUNT(*)::INTEGER FROM cierre_caja cc
         WHERE ($1::date IS NULL OR cc.fecha >= $1::date)
           AND ($2::date IS NULL OR cc.fecha <= $2::date)
       ) AS cantidad_cierres,
       (SELECT COALESCE(SUM(monto), 0) FROM operaciones_filtradas) AS total_ingresos,
       (SELECT total FROM pagos_no_efectivo) AS total_no_efectivo,
       (SELECT COALESCE(SUM(monto), 0) FROM operaciones_filtradas)
         - (SELECT total FROM pagos_no_efectivo) AS efectivo_esperado,
       (SELECT COALESCE(SUM(cc.total_salidas), 0) FROM cierre_caja cc
         WHERE ($1::date IS NULL OR cc.fecha >= $1::date)
           AND ($2::date IS NULL OR cc.fecha <= $2::date)
       ) AS total_salidas,
       (SELECT COALESCE(SUM(cc.efectivo_despues_salidas), 0) FROM cierre_caja cc
         WHERE ($1::date IS NULL OR cc.fecha >= $1::date)
           AND ($2::date IS NULL OR cc.fecha <= $2::date)
       ) AS efectivo_despues_salidas,
       (SELECT COALESCE(SUM(cc.efectivo_fisico), 0) FROM cierre_caja cc
         WHERE ($1::date IS NULL OR cc.fecha >= $1::date)
           AND ($2::date IS NULL OR cc.fecha <= $2::date)
       ) AS efectivo_fisico,
       (SELECT COALESCE(SUM(cc.diferencia), 0) FROM cierre_caja cc
         WHERE ($1::date IS NULL OR cc.fecha >= $1::date)
           AND ($2::date IS NULL OR cc.fecha <= $2::date)
       ) AS diferencia_acumulada,
       (SELECT COUNT(*)::INTEGER FROM cierre_caja cc
         WHERE cc.diferencia <> 0
           AND ($1::date IS NULL OR cc.fecha >= $1::date)
           AND ($2::date IS NULL OR cc.fecha <= $2::date)
       ) AS cierres_con_diferencia`,
    params
  );

  const operaciones = await query(
    `SELECT
       COUNT(*)::INTEGER AS total_operaciones,
       COUNT(*) FILTER (WHERE (
         SELECT COUNT(*) FROM pago p WHERE p.id_operacion = o.id_operacion
       ) > 0)::INTEGER AS operaciones_con_pago,
       COUNT(*) FILTER (WHERE (
         SELECT COUNT(*) FROM evidencia e WHERE e.id_operacion = o.id_operacion
       ) > 0)::INTEGER AS operaciones_con_evidencia,
       COUNT(*) FILTER (WHERE (
         SELECT COUNT(*) FROM verificacion_pago vp
         INNER JOIN pago p ON p.id_pago = vp.id_pago
         WHERE p.id_operacion = o.id_operacion
       ) > 0)::INTEGER AS operaciones_con_verificacion,
       COUNT(*) FILTER (WHERE (
         SELECT COALESCE(SUM(p.monto), 0) FROM pago p
         WHERE p.id_operacion = o.id_operacion
       ) = o.monto)::INTEGER AS operaciones_con_pagos_completos,
       COUNT(*) FILTER (WHERE o.fecha_modificacion IS NOT NULL)::INTEGER
         AS operaciones_modificadas
     FROM operacion o
     WHERE o.estado != 'ANULADA'
       AND ($1::date IS NULL OR o.fecha >= $1::date)
       AND ($2::date IS NULL OR o.fecha <= $2::date)`,
    params
  );

  const pagos = await query(
    `SELECT
       COUNT(*)::INTEGER AS total_pagos,
       COUNT(*) FILTER (WHERE p.fecha_modificacion IS NOT NULL)::INTEGER
         AS pagos_modificados,
       (SELECT COUNT(*)::INTEGER FROM verificacion_pago) AS total_verificaciones
     FROM pago p
     INNER JOIN operacion o ON o.id_operacion = p.id_operacion
     WHERE o.estado != 'ANULADA'
       AND ($1::date IS NULL OR o.fecha >= $1::date)
       AND ($2::date IS NULL OR o.fecha <= $2::date)`,
    params
  );

  const summaryFilter = buildOperationFilters(filters);
  const summary = await query(
    `SELECT
       COUNT(DISTINCT o.id_operacion)::INTEGER AS total_ops,
       COUNT(DISTINCT o.id_operacion) FILTER (
         WHERE UPPER(o.estado) IN ('PAGADA', 'VERIFICADA', 'COMPLETADO')
       )::INTEGER AS ops_pagadas,
       COUNT(DISTINCT o.id_operacion) FILTER (
         WHERE UPPER(o.estado) = 'PENDIENTE'
       )::INTEGER AS ops_pendientes,
       COALESCE(SUM(CASE
         WHEN o.estado != 'ANULADA' THEN p.monto
         ELSE 0
       END), 0) AS monto_total,
       COALESCE(SUM(CASE
         WHEN o.estado != 'ANULADA'
           AND (mp.es_efectivo IS TRUE OR LOWER(TRIM(mp.nombre)) = 'efectivo')
           THEN p.monto
         ELSE 0
       END), 0) AS efectivo_esperado,
       COUNT(DISTINCT o.id_operacion) FILTER (
         WHERE EXISTS (
           SELECT 1
           FROM pago p2
           INNER JOIN medio_pago mp2 ON mp2.id_medio_pago = p2.id_medio_pago
           WHERE p2.id_operacion = o.id_operacion
             AND (
               mp2.es_efectivo = FALSE
               OR LOWER(TRIM(mp2.nombre)) IN ('vale', 'deposito', 'depósito')
             )
             AND COALESCE(p2.estado, '') NOT IN ('ANULADO', 'ANULADA')
         )
         AND NOT EXISTS (
           SELECT 1
           FROM evidencia e2
           WHERE e2.id_operacion = o.id_operacion
             AND e2.tipo_evidencia = 'EMPRESA'
         )
       )::INTEGER AS req_verificacion
     FROM operacion o
     INNER JOIN comprobante c ON c.id_comprobante = o.id_comprobante
     INNER JOIN usuario u ON u.id_usuario = o.id_usuario
     LEFT JOIN cierre_caja cc ON cc.id_cierre = o.id_cierre
     LEFT JOIN pago p ON p.id_operacion = o.id_operacion
     LEFT JOIN medio_pago mp ON mp.id_medio_pago = p.id_medio_pago
     ${summaryFilter.sql}`,
    summaryFilter.params
  );

  return {
    resumen: resumen.rows[0],
    operaciones: operaciones.rows[0],
    pagos: pagos.rows[0],
    summary: summary.rows[0],
    indicadores_tiempo_cierre: {
      disponible: false,
      motivo:
        'El modelo físico registra fecha y fecha_fin, pero no una hora de inicio del cierre.'
    }
  };
};

export const findIndicadoresCompletos = async (filters) => {
  const fechaDesde = filters.fecha_desde || null;
  const fechaHasta = filters.fecha_hasta || null;
  const params = [fechaDesde, fechaHasta];

  const result = await query(
    `WITH ops AS (
       SELECT o.*, c.cliente, c.vendedor, cc.turno
       FROM operacion o
       JOIN comprobante c ON c.id_comprobante = o.id_comprobante
       LEFT JOIN cierre_caja cc ON cc.id_cierre = o.id_cierre
       WHERE ($1::date IS NULL OR o.fecha >= $1::date)
         AND ($2::date IS NULL OR o.fecha <= $2::date)
     ),
     pagos AS (
       SELECT p.*, mp.nombre AS medio_pago,
              (
                NOT (
                  COALESCE(mp.es_efectivo, FALSE)
                  OR LOWER(TRIM(mp.nombre)) = 'efectivo'
                )
                AND (
                  COALESCE(p.observacion, '') ILIKE '%[VALE]%'
                  OR LOWER(TRIM(mp.nombre)) = 'vale'
                )
              ) AS es_vale,
              CASE
                WHEN mp.es_efectivo IS TRUE OR LOWER(TRIM(mp.nombre)) = 'efectivo' THEN TRUE
                WHEN LOWER(TRIM(mp.nombre)) IN ('vale', 'deposito', 'depósito') THEN FALSE
                ELSE COALESCE(mp.es_efectivo, FALSE)
              END AS es_efectivo,
              o.fecha, o.estado AS estado_op
       FROM pago p
       JOIN medio_pago mp ON mp.id_medio_pago = p.id_medio_pago
       JOIN operacion o ON o.id_operacion = p.id_operacion
       WHERE ($1::date IS NULL OR o.fecha >= $1::date)
         AND ($2::date IS NULL OR o.fecha <= $2::date)
         AND COALESCE(p.estado, '') NOT IN ('ANULADO', 'ANULADA') 
     ),
     cierres AS (
       SELECT * FROM cierre_caja cc
       WHERE ($1::date IS NULL OR cc.fecha >= $1::date)
         AND ($2::date IS NULL OR cc.fecha <= $2::date)
     )
     SELECT
       (SELECT COALESCE(SUM(monto), 0) FROM ops WHERE estado != 'ANULADA') AS ventas_totales,
       (SELECT COUNT(*)::INT FROM ops WHERE estado != 'ANULADA') AS operaciones_registradas,
       (SELECT COUNT(*)::INT FROM ops WHERE estado = 'ANULADA') AS operaciones_anuladas,
       (SELECT COALESCE(AVG(monto), 0) FROM ops WHERE estado != 'ANULADA') AS ticket_promedio,
       (SELECT COALESCE(SUM(monto), 0) FROM pagos WHERE es_efectivo = TRUE AND es_vale = FALSE AND estado_op != 'ANULADA') AS monto_efectivo,
       (SELECT COALESCE(SUM(monto), 0) FROM pagos WHERE es_efectivo = FALSE AND es_vale = FALSE AND estado_op != 'ANULADA') AS monto_virtual,
       (SELECT COALESCE(SUM(monto), 0) FROM pagos WHERE medio_pago ILIKE '%tarjeta%' AND es_vale = FALSE AND estado_op != 'ANULADA') AS monto_tarjeta,
       (SELECT COALESCE(SUM(monto), 0) FROM pagos WHERE (medio_pago ILIKE '%yape%' OR medio_pago ILIKE '%transfer%' OR medio_pago ILIKE '%deposit%' OR medio_pago ILIKE '%depósito%') AND es_vale = FALSE AND estado_op != 'ANULADA') AS monto_yape_transf,
       (SELECT COALESCE(SUM(monto), 0) FROM pagos WHERE es_vale = TRUE AND estado_op != 'ANULADA') AS monto_vale,
       (SELECT COALESCE(SUM(diferencia), 0) FROM cierres) AS diferencia_acumulada,
       (SELECT COUNT(*)::INT FROM cierres WHERE diferencia <> 0) AS cierres_con_diferencia,
       (SELECT COUNT(*)::INT FROM cierres) AS total_cierres,
       (SELECT COALESCE(SUM(total_salidas), 0) FROM cierres) AS total_salidas,
       (SELECT COUNT(DISTINCT o.id_operacion)::INT FROM ops o JOIN evidencia e ON e.id_operacion = o.id_operacion WHERE o.estado != 'ANULADA') AS ops_con_evidencia,
       (SELECT COUNT(DISTINCT o.id_operacion)::INT FROM ops o JOIN pago p ON p.id_operacion = o.id_operacion JOIN verificacion_pago vp ON vp.id_pago = p.id_pago WHERE o.estado != 'ANULADA') AS ops_verificadas,
       (SELECT COUNT(*)::INT FROM pagos WHERE fecha_modificacion IS NOT NULL) AS pagos_corregidos,
       (SELECT COUNT(*)::INT FROM pagos WHERE referencia_bancaria IS NOT NULL AND es_efectivo = FALSE) AS pagos_con_referencia,
       (SELECT COUNT(*)::INT FROM ops WHERE turno = 'Mañana' AND estado != 'ANULADA') AS ops_manana,
       (SELECT COUNT(*)::INT FROM ops WHERE turno = 'Tarde' AND estado != 'ANULADA') AS ops_tarde,
       (SELECT COALESCE(SUM(monto), 0) FROM nota_credito WHERE ($1::date IS NULL OR fecha >= $1::date) AND ($2::date IS NULL OR fecha <= $2::date)) AS total_notas_credito,
       (SELECT cliente FROM ops WHERE estado != 'ANULADA' AND cliente IS NOT NULL GROUP BY cliente ORDER BY SUM(monto) DESC LIMIT 1) AS top_cliente`,
    params
  );

  return result.rows[0] || {};
};