export const construirPayloadEdicionPago = (
  editForm,
  { esEfectivo, esVale }
) => {
  const payload = {
    id_medio_pago: Number(editForm.id_medio_pago),
    monto: Number(editForm.monto),
    referencia_bancaria: esEfectivo
      ? null
      : (editForm.referencia_bancaria || null),
    observacion: editForm.observacion || null,
  };

  if (esVale) {
    payload.monto_efectivo = Number(editForm.monto_efectivo);
    payload.monto_virtual = Number(editForm.monto_virtual);
    payload.id_medio_virtual = Number(editForm.id_medio_virtual);
    payload.monto = payload.monto_efectivo + payload.monto_virtual;
  }

  return payload;
};
