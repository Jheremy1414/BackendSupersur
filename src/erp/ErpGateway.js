const informixClient = require('./InformixClient');
const config = require('../config/env');

class ErpGateway {
  constructor() {
    this.driver = 'none'; // 'informix' | 'none'
    this.initPromise = null;
    this.initialized = false;
  }

  /**
   * Inicializa o reintenta la conexión con IBM Informix.
   * Si ya está en línea, retorna de inmediato salvo que force=true.
   */
  async init(force = false) {
    if (!force && this.isOnline()) {
      return this.driver;
    }

    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const mode = (config.ERP_DRIVER || process.env.ERP_DRIVER || 'informix').toLowerCase().trim();
      console.log('------------------------------------------------------------------');
      console.log(`📡 [ERP Gateway] Iniciando pasarela ERP (Solo IBM Informix | Modo: ${mode.toUpperCase()})...`);

      if (mode === 'none') {
        this.driver = 'none';
        console.log('ℹ️ [ERP Gateway] ERP desactivado por configuración (ERP_DRIVER=none).');
      } else if (mode === 'sqlserver') {
        this.driver = 'none';
        console.error('❌ [ERP Gateway] SQL Server fue deshabilitado para producción. Configura ERP_DRIVER=informix.');
      } else {
        console.log(`   Probando conexión con IBM Informix en: ${informixClient.getSafeJdbcUrl()}`);
        const res = await informixClient.testConnection(4000);
        if (res.success) {
          this.driver = 'informix';
          console.log('🎉 [ERP Gateway] ¡Conexión exitosa a IBM Informix ERP (Empresa)!');
        } else {
          this.driver = 'none';
          console.warn(`❌ [ERP Gateway] Falló la conexión a IBM Informix: ${res.error}`);
        }
      }

      console.log(`🚀 [ERP Gateway] Motor ERP activo: [${(this.driver || 'none').toUpperCase()}]`);
      console.log('------------------------------------------------------------------');
      this.initialized = true;
      return this.driver;
    })();

    try {
      return await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  getActiveDriver() {
    return this.driver;
  }

  isOnline() {
    return this.driver === 'informix';
  }

  /**
   * Obtener lista de proveedores desde IBM Informix
   */
  async getProveedores() {
    await this.init();
    if (!this.isOnline()) {
      throw new Error('IBM Informix no está conectado.');
    }

    try {
      const query = `
        SELECT DISTINCT
          g.gbagecage AS id,
          g.gbagenomb AS nombre
        FROM gbage g
        INNER JOIN copvd p ON g.gbagecage = p.copvdcpvd
        WHERE g.gbagecage IS NOT NULL
        ORDER BY g.gbagenomb ASC
      `;

      const rows = await informixClient.query(query, [], 60000);
      return rows.map(r => ({
        id: (r.id || r.gbagecage || '').toString().trim(),
        nombre: (r.nombre || r.gbagenomb || '').toString().trim()
      }));
    } catch (err) {
      this.driver = 'none';
      console.error('[ERP Gateway] Error obteniendo proveedores de Informix:', err.message);
      throw err;
    }
  }

  /**
   * Extrae únicamente los productos realmente vendibles al cliente (~10k–11k):
   * - inartstat = 1 (activo) e inartmsto = 1 (producto físico con inventario)
   * - incar.incarmven = 'S' (habilitado para venta en caja)
   * - inpva lista general (0,0) en moneda 1 o 2 con precio > 0
   * - presente en inara (uneg=1, calm=1 Sala de Venta)
   * - con stock <> 0 en sala/depósito o con movimiento/precio reciente
   */
  async getSellableProductsForSync(options = {}) {
    await this.init();
    if (!this.isOnline()) {
      throw new Error('IBM Informix no está conectado.');
    }

    const days = Math.max(30, parseInt(options.activityDays || config.SYNC_ACTIVITY_DAYS || 540, 10) || 540);
    const soloDisponibles = options.soloDisponibles !== false;
    const activityClause = soloDisponibles
      ? `
          AND (
                s1.inarastot <> 0
             OR NVL(s2.inarastot, 0) <> 0
             OR a.inartfcre >= TODAY - ${days}
             OR a.inartfuin >= TODAY - ${days}
             OR a.inartfusa >= TODAY - ${days}
             OR p.inpvafulc >= TODAY - ${days}
          )`
      : '';

    try {
      const query = `
        SELECT
          a.inartcart AS codigo,
          a.inartdesc AS descripcion,
          s1.inarastot AS stock_sala,
          NVL(s2.inarastot, 0) AS stock_deposito,
          (s1.inarastot + NVL(s2.inarastot, 0)) AS stock_total,
          a.inartscom AS stock_comprometido,
          c.incarmven AS abierto_venta,
          c.incarmfra AS es_fraccionable,
          a.inartumut AS unidad_medida_cod,
          a.inartstat AS estado,
          cp.cocpvcpvd AS proveedor_id,
          p.inpvapvta AS precio,
          a.inartfuin AS ult_ingreso,
          a.inartfusa AS ult_salida,
          a.inartfcre AS fecha_creacion,
          p.inpvafulc AS ult_cambio_precio
        FROM inart a
        INNER JOIN incar c
          ON c.incarcart = a.inartcart
        INNER JOIN inpva p
          ON p.inpvatent = 0
         AND p.inpvaentg = 0
         AND p.inpvacart = a.inartcart
        INNER JOIN inara s1
          ON s1.inarauneg = 1
         AND s1.inaracalm = 1
         AND s1.inaracart = a.inartcart
        LEFT JOIN inara s2
          ON s2.inarauneg = 1
         AND s2.inaracalm = 2
         AND s2.inaracart = a.inartcart
        LEFT JOIN (
          SELECT cocpvcart, MIN(cocpvcpvd) AS cocpvcpvd
          FROM cocpv
          GROUP BY cocpvcart
        ) cp ON a.inartcart = cp.cocpvcart
        WHERE a.inartcart IS NOT NULL
          AND a.inartstat = 1
          AND a.inartmsto = 1
          AND c.incarmven = 'S'
          AND p.inpvamven IN (1, 2)
          AND p.inpvapvta > 0
          ${activityClause}
        ORDER BY a.inartcart ASC
      `;

      return await informixClient.query(query, [], 300000);
    } catch (err) {
      this.driver = 'none';
      console.error('[ERP Gateway] Error obteniendo productos vendibles de Informix:', err.message);
      throw err;
    }
  }

  /**
   * Extrae códigos de barra vigentes (incba) para productos activos y vendibles.
   * Orden determinístico para evitar falsos cambios entre sincronizaciones.
   */
  async getActiveBarcodesFromIncba() {
    await this.init();
    if (!this.isOnline()) {
      throw new Error('IBM Informix no está conectado.');
    }

    try {
      const query = `
        SELECT
          b.incbacart AS codigo,
          b.incbacbar AS codigo_barras,
          b.incbafreg AS fecha_registro
        FROM incba b
        INNER JOIN inart a ON a.inartcart = b.incbacart
        INNER JOIN incar c ON c.incarcart = a.inartcart
        INNER JOIN inpva p
          ON p.inpvatent = 0
         AND p.inpvaentg = 0
         AND p.inpvacart = a.inartcart
        WHERE a.inartstat = 1
          AND a.inartmsto = 1
          AND c.incarmven = 'S'
          AND p.inpvamven IN (1, 2)
          AND p.inpvapvta > 0
        ORDER BY b.incbacart ASC, b.incbafreg DESC, b.incbacbar ASC
      `;
      return await informixClient.query(query, [], 180000);
    } catch (err) {
      this.driver = 'none';
      console.error('[ERP Gateway] Error obteniendo códigos de barra activos (incba):', err.message);
      throw err;
    }
  }

  /**
   * Extrae códigos de barra históricos (incbe) para productos activos y vendibles.
   * Permite rescatar códigos que quedaron huérfanos en incbe sin estar en incba.
   */
  async getHistoryBarcodesFromIncbe() {
    await this.init();
    if (!this.isOnline()) {
      throw new Error('IBM Informix no está conectado.');
    }

    try {
      const query = `
        SELECT
          e.incbecart AS codigo,
          e.incbecbar AS codigo_barras,
          e.incbefreg AS fecha_registro
        FROM incbe e
        INNER JOIN inart a ON a.inartcart = e.incbecart
        INNER JOIN incar c ON c.incarcart = a.inartcart
        INNER JOIN inpva p
          ON p.inpvatent = 0
         AND p.inpvaentg = 0
         AND p.inpvacart = a.inartcart
        WHERE a.inartstat = 1
          AND a.inartmsto = 1
          AND c.incarmven = 'S'
          AND p.inpvamven IN (1, 2)
          AND p.inpvapvta > 0
        ORDER BY e.incbecart ASC, e.incbefreg DESC, e.incbecbar ASC
      `;
      return await informixClient.query(query, [], 120000);
    } catch (err) {
      this.driver = 'none';
      console.error('[ERP Gateway] Error obteniendo códigos de barra históricos (incbe):', err.message);
      throw err;
    }
  }

  /**
   * Consulta estado actual en Informix para una lista acotada de códigos (p.ej. bajas detectadas).
   */
  async getProductStatesByCodes(codes = []) {
    if (!codes || codes.length === 0) return [];
    await this.init();
    if (!this.isOnline()) {
      throw new Error('IBM Informix no está conectado.');
    }

    const cleanCodes = Array.from(new Set(
      codes.map(c => String(c || '').trim()).filter(c => /^[a-zA-Z0-9 ._\-]+$/.test(c))
    ));
    if (cleanCodes.length === 0) return [];

    const results = [];
    for (let i = 0; i < cleanCodes.length; i += 200) {
      const batch = cleanCodes.slice(i, i + 200);
      const inList = batch.map(c => `'${c.replace(/'/g, "''")}'`).join(',');
      const query = `
        SELECT
          a.inartcart AS codigo,
          a.inartstat AS estado,
          NVL(c.incarmven, 'S') AS abierto_venta,
          NVL(p.inpvapvta, 0) AS precio,
          NVL(s1.inarastot, 0) AS stock_sala,
          NVL(s2.inarastot, 0) AS stock_deposito
        FROM inart a
        LEFT JOIN incar c ON c.incarcart = a.inartcart
        LEFT JOIN inpva p
          ON p.inpvatent = 0
         AND p.inpvaentg = 0
         AND p.inpvacart = a.inartcart
        LEFT JOIN inara s1
          ON s1.inarauneg = 1
         AND s1.inaracalm = 1
         AND s1.inaracart = a.inartcart
        LEFT JOIN inara s2
          ON s2.inarauneg = 1
         AND s2.inaracalm = 2
         AND s2.inaracart = a.inartcart
        WHERE a.inartcart IN (${inList})
      `;
      const rows = await informixClient.query(query, [], 60000);
      results.push(...rows);
    }
    return results;
  }

  /**
   * Obtiene el último correlativo de cambios de precio (vtrmp) y los productos modificados desde un nreg.
   */
  async getMaxVtrmpNreg() {
    await this.init();
    if (!this.isOnline()) return 0;
    const rows = await informixClient.query('SELECT MAX(vtrmpnreg) AS max_nreg FROM vtrmp', [], 15000);
    return Number(rows?.[0]?.max_nreg || 0);
  }

  async getPriceChangesSince(lastNreg) {
    await this.init();
    if (!this.isOnline()) {
      throw new Error('IBM Informix no está conectado.');
    }
    const nreg = Number(lastNreg || 0);
    const query = `
      SELECT
        MAX(v.vtrmpnreg) AS max_nreg,
        a.inartcart AS codigo,
        p.inpvapvta AS precio,
        p.inpvamven AS moneda,
        c.incarmven AS abierto_venta,
        a.inartstat AS estado
      FROM vtrmp v
      INNER JOIN inart a ON a.inartcart = v.vtrmpcart
      INNER JOIN incar c ON c.incarcart = a.inartcart
      INNER JOIN inpva p
        ON p.inpvatent = 0
       AND p.inpvaentg = 0
       AND p.inpvacart = a.inartcart
      WHERE v.vtrmpnreg > ${Math.floor(nreg)}
      GROUP BY a.inartcart, p.inpvapvta, p.inpvamven, c.incarmven, a.inartstat
    `;
    return await informixClient.query(query, [], 30000);
  }

  /**
   * Alias de compatibilidad: delega al nuevo extractor filtrado.
   */
  async getAllProductsForSync(options = {}) {
    return this.getSellableProductsForSync(options);
  }
}

module.exports = new ErpGateway();
