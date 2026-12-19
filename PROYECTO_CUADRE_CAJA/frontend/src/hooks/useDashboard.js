import { useState, useEffect, useCallback } from 'react';
import { dashboardService } from '../services/dashboard.service';
import { useDatosActualizados } from './useSocket';

const OPERACIONES_POR_PAGINA = 10;

export function useDashboard() {
  const [metrics, setMetrics] = useState(null);
  const [pagosPorMedio, setPagosPorMedio] = useState([]);
  const [operacionesRecientes, setOperacionesRecientes] = useState([]);
  const [totalOperaciones, setTotalOperaciones] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const hoy = new Date().toLocaleDateString('en-CA');

  // 🔥 CAMBIO CLAVE: Por defecto, el filtro es "Todos" (fechas vacías)
  let initialFilters = {
    fecha_desde: '',
    fecha_hasta: '',
    turno: '',
    estado: '',
    search: '',
  };

  try {
    const saved = sessionStorage.getItem('dashboardFilters');
    if (saved) {
      const parsed = JSON.parse(saved);
      // Si la fecha guardada es futura (bug UTC antiguo), la limpiamos
      if (parsed.fecha_desde && parsed.fecha_desde > hoy) {
        parsed.fecha_desde = '';
      }
      if (parsed.fecha_hasta && parsed.fecha_hasta > hoy) {
        parsed.fecha_hasta = '';
      }
      initialFilters = { ...initialFilters, ...parsed };
    }
  } catch {
    // Fallback a initialFilters
  }

  const [filters, setFilters] = useState(initialFilters);

  useEffect(() => {
    sessionStorage.setItem('dashboardFilters', JSON.stringify(filters));
  }, [filters]);

  const fetchDashboardData = useCallback(async () => {
    try {
      const activeFilters = {};
      if (filters.fecha_desde) activeFilters.fecha_desde = filters.fecha_desde;
      if (filters.fecha_hasta) activeFilters.fecha_hasta = filters.fecha_hasta;
      const activeOperationFilters = {
        ...activeFilters,
        page,
        limit: OPERACIONES_POR_PAGINA,
      };
      if (filters.search) activeOperationFilters.search = filters.search.trim();
      if (filters.turno) activeOperationFilters.turno = filters.turno;
      if (filters.estado) activeOperationFilters.estado = filters.estado;

      const [dashData, pagosData, opsData] = await Promise.all([
        dashboardService.getDashboardData(activeOperationFilters),
        dashboardService.getPagosPorMedio(activeOperationFilters),
        dashboardService.getOperacionesRecientes(activeOperationFilters),
      ]);

      if (page > 1 && opsData.operaciones.length === 0) {
        setPage(1);
        return;
      }

      setMetrics(dashData);
      setPagosPorMedio(pagosData || []);
      setOperacionesRecientes(opsData.operaciones || []);
      setTotalOperaciones(opsData.totalCount || 0);
      setError(null);
    } catch (err) {
      setError(
        err.response?.data?.message || err.message || 'Error al cargar los datos del Dashboard'
      );
    } finally {
      setLoading(false);
    }
  }, [filters, page]);

  useEffect(() => {
    void Promise.resolve().then(fetchDashboardData);
  }, [fetchDashboardData]);

  useDatosActualizados(fetchDashboardData);

  const updateFilters = (newFilters) => {
    setLoading(true);
    setError(null);
    setPage(1);
    setFilters((prev) => ({ ...prev, ...newFilters }));
  };

  const refetch = useCallback(() => {
    setLoading(true);
    setError(null);
    return fetchDashboardData();
  }, [fetchDashboardData]);

  return {
    metrics,
    pagosPorMedio,
    operacionesRecientes,
    operacionesFiltradas: operacionesRecientes,
    totalOperaciones,
    page,
    setPage,
    pageSize: OPERACIONES_POR_PAGINA,
    loading,
    error,
    filters,
    updateFilters,
    refetch,
    kpis: metrics?.kpis || {
      operaciones_registradas: 0,
      operaciones_con_pago: 0,
      monto_total: 0,
      requieren_verificacion: 0,
    },
  };
}