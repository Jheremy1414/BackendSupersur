const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const erpGateway = require('../erp/ErpGateway');
const config = require('../config/env');

let supabase = null;

function fetchWithTimeout(url, options = {}) {
  if (options.signal) {
    return fetch(url, options);
  }
  return fetch(url, {
    ...options,
    signal: AbortSignal.timeout(45000)
  });
}

function getSupabaseClient() {
  if (supabase) return supabase;

  if (!config.SUPABASE_URL || config.SUPABASE_URL.includes('TU_PROYECTO')) {
    throw new Error('Debes configurar SUPABASE_URL en el archivo .env');
  }

  if (!config.SUPABASE_SERVICE_ROLE_KEY || config.SUPABASE_SERVICE_ROLE_KEY.includes('PEGA_AQUI')) {
    throw new Error('Debes configurar SUPABASE_SERVICE_ROLE_KEY en el archivo .env');
  }

  supabase = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
    global: { fetch: fetchWithTimeout }
  });

  return supabase;
}

function getIsoLaPaz(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false
  }).formatToParts(date).reduce((a, b) => ({ ...a, [b.type]: b.value }), {});
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}-04:00`;
}

// ------------------------------------------------------------------------------
// MAPEOS Y NORMALIZACIÓN DE DATOS DEL ERP
// ------------------------------------------------------------------------------
const UNIDAD_MEDIDA_MAP = {
  1: 'CAJ',
  2: 'UNI',
  3: 'PZA',
  4: 'KG',
  5: 'GR',
  6: 'LT',
  7: 'MLT',
  8: '@',
  11: 'Q',
  14: 'ML',
  22: 'P2',
  26: 'LB',
  31: 'PAQ',
  32: 'BLS'
};

function mapUnidadMedida(code) {
  if (code === null || code === undefined || code === '') return 'UNI';
  const num = Number(code);
  if (!isNaN(num) && UNIDAD_MEDIDA_MAP[num]) {
    return UNIDAD_MEDIDA_MAP[num];
  }
  return String(code).trim() || 'UNI';
}

function cleanBarcode(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (s.length < 3) return null;
  if (/[\\|º]/.test(s)) return null;
  if (/^([a-zA-Z])\1{2,}$/.test(s)) return null; // ej. 'SSSS'
  return s;
}

function parseErpDateNum(val) {
  if (!val) return 0;
  if (val instanceof Date && !isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return Number(`${y}${m}${d}`);
  }
  const s = String(val).trim().slice(0, 10);
  // YYYY-MM-DD (Informix JDBC / ISO)
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return Number(s.replace(/-/g, ''));
  }
  // DD/MM/YYYY (UNL backup / local)
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) {
    const [d, m, y] = s.split('/');
    return Number(`${y}${m}${d}`);
  }
  return 0;
}

/**
 * Construye el catálogo limpio (~10k productos vendibles) y el mapa determinístico de códigos de barra:
 * 1. incba siempre tiene prioridad sobre incbe.
 * 2. De incbe solo se rescatan códigos que NO existan en incba para otro producto activo,
 *    eligiendo 1 ganador determinístico si hubo múltiples fichas históricas.
 * 3. Excluye duplicados viejos desplazados a incbe (sin código en incba, con stock_sala <= 0
 *    y cuyos códigos históricos ya pertenecen a otro producto activo en incba).
 */
function buildActiveCatalogAndBarcodes({
  productsRaw = [],
  incbaRaw = [],
  incbeRaw = [],
  excludeDisplacedDups = true,
  timestampIso = getIsoLaPaz()
}) {
  const candidateMap = new Map();

  for (const row of productsRaw) {
    const cod = row.codigo !== undefined && row.codigo !== null ? String(row.codigo).trim() : '';
    if (!cod) continue;

    const precio = Number(row.precio || 0);
    if (precio <= 0) continue;

    const stockSala = Number(row.stock_sala || 0);
    const stockDeposito = Number(row.stock_deposito || 0);
    const stockTotal = row.stock_total !== undefined && row.stock_total !== null
      ? Number(row.stock_total)
      : (stockSala + stockDeposito);
    const stockComprometido = Number(row.stock_comprometido || 0);
    const provId = row.proveedor_id ? parseInt(row.proveedor_id, 10) : null;
    const desc = row.descripcion ? String(row.descripcion).trim() : '';
    const abiertoVenta = row.abierto_venta ? String(row.abierto_venta).trim().toUpperCase() : 'S';
    const esFraccionable = String(row.es_fraccionable || '').trim().toUpperCase() === 'S';
    const unidadMedida = row.unidad_medida
      ? String(row.unidad_medida).trim().toUpperCase()
      : mapUnidadMedida(row.unidad_medida_cod);
    const estado = row.estado !== undefined && row.estado !== null ? Number(row.estado) : 1;

    const maxActDate = Math.max(
      parseErpDateNum(row.ult_salida),
      parseErpDateNum(row.ult_ingreso),
      parseErpDateNum(row.fecha_creacion),
      parseErpDateNum(row.ult_cambio_precio)
    );

    if (!candidateMap.has(cod)) {
      candidateMap.set(cod, {
        codigo: cod,
        descripcion: desc,
        precio,
        proveedor_id: !isNaN(provId) && provId > 0 ? provId : null,
        abierto_venta: abiertoVenta,
        es_fraccionable: esFraccionable,
        unidad_medida: unidadMedida,
        stock_sala: stockSala,
        stock_deposito: stockDeposito,
        stock_total: stockTotal,
        stock_comprometido: stockComprometido,
        estado,
        disponible_cliente: true,
        actualizado_en: timestampIso,
        _maxActDate: maxActDate
      });
    }
  }

  // 1. Procesar códigos vigentes (incba) en orden determinístico
  const incbaOwnerByBarcode = new Map(); // barcode -> { codigo, fechaNum }
  const incbaListByCodigo = new Map();   // codigo -> Array<{ codigo_barra, fechaNum }>

  for (const row of incbaRaw) {
    const cod = row.codigo !== undefined && row.codigo !== null ? String(row.codigo).trim() : '';
    const bar = cleanBarcode(row.codigo_barras);
    if (!cod || !bar) continue;

    const fNum = parseErpDateNum(row.fecha_registro);
    const existingOwner = incbaOwnerByBarcode.get(bar);

    if (!existingOwner) {
      incbaOwnerByBarcode.set(bar, { codigo: cod, fechaNum: fNum });
    } else if (existingOwner.codigo !== cod) {
      // Caso raro de espacios iniciales en Informix: priorizar el que está activo en candidateMap o más reciente
      const currActive = candidateMap.has(cod);
      const prevActive = candidateMap.has(existingOwner.codigo);
      if ((currActive && !prevActive) || (currActive === prevActive && fNum > existingOwner.fechaNum)) {
        incbaOwnerByBarcode.set(bar, { codigo: cod, fechaNum: fNum });
      }
    }
  }

  for (const [bar, info] of incbaOwnerByBarcode.entries()) {
    if (!candidateMap.has(info.codigo)) continue;
    if (!incbaListByCodigo.has(info.codigo)) incbaListByCodigo.set(info.codigo, []);
    incbaListByCodigo.get(info.codigo).push({ codigo_barra: bar, fechaNum: info.fechaNum });
  }

  // Ordenar determinísticamente las barras por producto (más reciente primero, luego alfabético)
  for (const list of incbaListByCodigo.values()) {
    list.sort((a, b) => (b.fechaNum - a.fechaNum) || a.codigo_barra.localeCompare(b.codigo_barra));
  }

  // 2. Procesar códigos históricos (incbe): detectar desplazados y rescatar huérfanos válidos
  const incbeAllByCodigo = new Map();      // codigo -> Set<barcode>
  const incbeCandidatesByBar = new Map();  // barcode -> Array<{ codigo, fechaNum }>

  for (const row of incbeRaw) {
    const cod = row.codigo !== undefined && row.codigo !== null ? String(row.codigo).trim() : '';
    const bar = cleanBarcode(row.codigo_barras);
    if (!cod || !bar) continue;
    if (!candidateMap.has(cod)) continue;

    if (!incbeAllByCodigo.has(cod)) incbeAllByCodigo.set(cod, new Set());
    incbeAllByCodigo.get(cod).add(bar);

    // Si incba ya tiene dueño activo para este código de barra, incbe NO compite
    if (incbaOwnerByBarcode.has(bar)) continue;

    if (!incbeCandidatesByBar.has(bar)) incbeCandidatesByBar.set(bar, []);
    incbeCandidatesByBar.get(bar).push({ codigo: cod, fechaNum: parseErpDateNum(row.fecha_registro) });
  }

  // Elegir 1 ganador determinístico por cada código huérfano en incbe
  const incbeRescuedByCodigo = new Map(); // codigo -> Array<{ codigo_barra, fechaNum }>
  let incbeRescuedCount = 0;

  for (const [bar, cands] of incbeCandidatesByBar.entries()) {
    // Deduplicar mismo código conservando la fecha más reciente
    const bestPerCod = new Map();
    for (const c of cands) {
      const prev = bestPerCod.get(c.codigo);
      if (!prev || c.fechaNum > prev.fechaNum) {
        bestPerCod.set(c.codigo, c);
      }
    }
    const uniqueCands = Array.from(bestPerCod.values());
    uniqueCands.sort((a, b) => {
      const pa = candidateMap.get(a.codigo);
      const pb = candidateMap.get(b.codigo);
      const stockScoreA = (pa?.stock_sala || 0) > 0 ? 1 : 0;
      const stockScoreB = (pb?.stock_sala || 0) > 0 ? 1 : 0;
      if (stockScoreB !== stockScoreA) return stockScoreB - stockScoreA;
      const actDiff = (pb?._maxActDate || 0) - (pa?._maxActDate || 0);
      if (actDiff !== 0) return actDiff;
      if (b.fechaNum !== a.fechaNum) return b.fechaNum - a.fechaNum;
      const numA = /^\d+$/.test(a.codigo) ? Number(a.codigo) : 0;
      const numB = /^\d+$/.test(b.codigo) ? Number(b.codigo) : 0;
      if (numB !== numA) return numB - numA;
      return b.codigo.localeCompare(a.codigo);
    });

    const winner = uniqueCands[0];
    if (winner) {
      if (!incbeRescuedByCodigo.has(winner.codigo)) incbeRescuedByCodigo.set(winner.codigo, []);
      incbeRescuedByCodigo.get(winner.codigo).push({ codigo_barra: bar, fechaNum: winner.fechaNum });
      incbeRescuedCount++;
    }
  }

  for (const list of incbeRescuedByCodigo.values()) {
    list.sort((a, b) => (b.fechaNum - a.fechaNum) || a.codigo_barra.localeCompare(b.codigo_barra));
  }

  // 3. Filtrar duplicados viejos desplazados a incbe (sin stock en sala y cuyo código fue reasignado en incba)
  let displacedDupsExcluded = 0;
  const productosPayload = [];
  const barcodesPayload = [];
  const barcodesSigByCodigo = new Map();
  let incbaActiveCount = 0;

  for (const [cod, prod] of candidateMap.entries()) {
    const activeBars = incbaListByCodigo.get(cod) || [];
    const histBarsSet = incbeAllByCodigo.get(cod);

    if (
      excludeDisplacedDups &&
      activeBars.length === 0 &&
      histBarsSet &&
      histBarsSet.size > 0 &&
      prod.stock_sala <= 0
    ) {
      let allReassignedToActive = true;
      for (const hb of histBarsSet) {
        const owner = incbaOwnerByBarcode.get(hb);
        if (!owner || owner.codigo === cod) {
          allReassignedToActive = false;
          break;
        }
      }
      if (allReassignedToActive) {
        displacedDupsExcluded++;
        continue;
      }
    }

    const rescuedBars = incbeRescuedByCodigo.get(cod) || [];
    const combinedBars = [];
    const seenBar = new Set();

    for (const b of activeBars) {
      if (!seenBar.has(b.codigo_barra)) {
        seenBar.add(b.codigo_barra);
        combinedBars.push({ codigo_barra: b.codigo_barra, origen: 'incba' });
      }
    }
    for (const b of rescuedBars) {
      if (!seenBar.has(b.codigo_barra)) {
        seenBar.add(b.codigo_barra);
        combinedBars.push({ codigo_barra: b.codigo_barra, origen: 'incbe' });
      }
    }

    const primaryBarcode = combinedBars.length > 0 ? combinedBars[0].codigo_barra : null;

    combinedBars.forEach((b, idx) => {
      if (b.origen === 'incba') incbaActiveCount++;
      barcodesPayload.push({
        codigo_barra: b.codigo_barra,
        codigo_producto: cod,
        origen: b.origen,
        es_principal: idx === 0,
        actualizado_en: timestampIso
      });
    });

    const barSignature = combinedBars
      .map(b => `${b.codigo_barra}:${b.origen}`)
      .sort()
      .join('|');
    barcodesSigByCodigo.set(cod, barSignature);

    const { _maxActDate, ...cleanProd } = prod;
    cleanProd.codigo_barras = primaryBarcode;
    productosPayload.push(cleanProd);
  }

  return {
    productosPayload,
    barcodesPayload,
    barcodesSigByCodigo,
    stats: {
      totalCandidates: candidateMap.size,
      displacedDupsExcluded,
      totalActiveProducts: productosPayload.length,
      incbaBarcodes: incbaActiveCount,
      incbeRescuedBarcodes: incbeRescuedCount,
      totalBarcodes: barcodesPayload.length
    }
  };
}

// ------------------------------------------------------------------------------
// GESTIÓN DEL SNAPSHOT LOCAL DE ESTADO (DELTA SYNC / DISCREPANCIAS)
// ------------------------------------------------------------------------------
const CACHE_DIR = path.resolve(__dirname, '../../data');
const CACHE_FILE = path.join(CACHE_DIR, 'erp_sync_cache.json');
const STATE_FILE = path.join(CACHE_DIR, 'erp_sync_state.json');
let inMemoryCache = null;
let inMemoryState = null;

function loadCache() {
  if (inMemoryCache) return inMemoryCache;
  try {
    if (fs.existsSync(CACHE_FILE)) {
      const raw = fs.readFileSync(CACHE_FILE, 'utf8');
      inMemoryCache = JSON.parse(raw);
      return inMemoryCache;
    }
  } catch (err) {
    console.warn('⚠️ [Cache] Error cargando caché local:', err.message);
  }
  return null;
}

function saveCache(cacheData) {
  inMemoryCache = cacheData;
  try {
    if (!fs.existsSync(CACHE_DIR)) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
    }
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cacheData));
  } catch (err) {
    console.warn('⚠️ [Cache] Error guardando caché local:', err.message);
  }
}

function loadSyncState() {
  if (inMemoryState) return inMemoryState;
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf8');
      inMemoryState = JSON.parse(raw);
      return inMemoryState;
    }
  } catch (err) {
    console.warn('⚠️ [SyncState] Error cargando estado de sync:', err.message);
  }
  return null;
}

function saveSyncState(stateData) {
  inMemoryState = stateData;
  try {
    if (!fs.existsSync(CACHE_DIR)) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify(stateData));
  } catch (err) {
    console.warn('⚠️ [SyncState] Error guardando estado de sync:', err.message);
  }
}

/**
 * Compara un artículo del ERP con su estado conocido en Supabase/Caché.
 * Detecta discrepancias en precio, stock, barras, flags comerciales o descripción.
 */
function checkDiscrepancy(curr, cached, currBarSig = '') {
  if (!cached) {
    return { changed: true, reason: 'nuevo' };
  }

  if (cached.disponible_cliente !== true) {
    return { changed: true, reason: 'reactivado' };
  }

  const diffPrecio = Math.abs(Number(curr.precio || 0) - Number(cached.precio || 0));
  if (diffPrecio > 0.001) {
    return { changed: true, reason: 'precio', anterior: cached.precio, nuevo: curr.precio };
  }

  const currBar = String(curr.codigo_barras || '').trim();
  const cachedBar = String(cached.codigo_barras || '').trim();
  if (currBar !== cachedBar || String(currBarSig || '') !== String(cached.barcodes_signature || '')) {
    return { changed: true, reason: 'codigo_barras', anterior: cachedBar, nuevo: currBar };
  }

  const currDesc = String(curr.descripcion || '').trim();
  const cachedDesc = String(cached.descripcion || '').trim();
  if (currDesc !== cachedDesc) {
    return { changed: true, reason: 'descripcion', anterior: cachedDesc, nuevo: currDesc };
  }

  const currAbierto = String(curr.abierto_venta || 'S').trim().toUpperCase();
  const cachedAbierto = String(cached.abierto_venta || 'S').trim().toUpperCase();
  if (currAbierto !== cachedAbierto) {
    return { changed: true, reason: 'abierto_venta', anterior: cachedAbierto, nuevo: currAbierto };
  }

  if (Boolean(curr.es_fraccionable) !== Boolean(cached.es_fraccionable)) {
    return { changed: true, reason: 'es_fraccionable' };
  }

  if (String(curr.unidad_medida || 'UNI') !== String(cached.unidad_medida || 'UNI')) {
    return { changed: true, reason: 'unidad_medida' };
  }

  const currEstado = curr.estado !== undefined && curr.estado !== null ? Number(curr.estado) : 1;
  const cachedEstado = cached.estado !== undefined && cached.estado !== null ? Number(cached.estado) : 1;
  if (currEstado !== cachedEstado) {
    return { changed: true, reason: 'estado', anterior: cached.estado, nuevo: curr.estado };
  }

  const currProv = curr.proveedor_id !== undefined && curr.proveedor_id !== null ? Number(curr.proveedor_id) : null;
  const cachedProv = cached.proveedor_id !== undefined && cached.proveedor_id !== null ? Number(cached.proveedor_id) : null;
  if (currProv !== cachedProv) {
    return { changed: true, reason: 'proveedor_id', anterior: cachedProv, nuevo: currProv };
  }

  const diffSala = Math.abs(Number(curr.stock_sala || 0) - Number(cached.stock_sala || 0));
  const diffDep = Math.abs(Number(curr.stock_deposito || 0) - Number(cached.stock_deposito || 0));
  if (diffSala > 0.0005 || diffDep > 0.0005) {
    return { changed: true, reason: 'stock' };
  }

  return { changed: false };
}

async function fetchAllCodesFromSupabase(client, table, selectCols) {
  const rows = [];
  const PAGE = 1000;
  let from = 0;
  while (true) {
    const { data, error } = await client
      .from(table)
      .select(selectCols)
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Error paginando ${table}: ${error.message}`);
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return rows;
}

/**
 * Sincronización Inteligente ERP -> Supabase (Solo ~10k–11k vendibles + multi-barra incba/incbe).
 */
async function runSync(options = {}) {
  const isOptionsFn = typeof options === 'function';
  const onProgress = isOptionsFn ? options : options.onProgress;
  const force = !isOptionsFn && Boolean(options.force);
  const activityDays = !isOptionsFn && options.activityDays ? Number(options.activityDays) : undefined;
  const soloDisponibles = !isOptionsFn && options.soloDisponibles !== undefined ? Boolean(options.soloDisponibles) : true;

  const log = (msg, percent = null) => {
    console.log(msg);
    if (onProgress) onProgress({ percent, message: msg });
  };

  const client = getSupabaseClient();
  const startTime = Date.now();
  const timestampIso = getIsoLaPaz();

  log('==================================================================');
  log(`⚡ [ERP SYNC OPTIMIZADO] SINCRONIZACIÓN VENDIBLES (Modo: ${force ? 'COMPLETO FORZADO' : 'DIFERENCIAL'})`);
  log('==================================================================');

  await erpGateway.init();
  if (!erpGateway.isOnline()) {
    throw new Error('No se pudo conectar al motor ERP IBM Informix.');
  }

  const driver = erpGateway.getActiveDriver().toUpperCase();
  log(`📡 Motor ERP activo: [${driver}]`, 8);

  // 1. Verificar Proveedores
  log('📦 [1/4] Verificando Proveedores desde Informix...', 15);
  const proveedoresRaw = await erpGateway.getProveedores();
  const proveedoresMap = new Map();

  for (const p of proveedoresRaw) {
    const id = parseInt(p.id, 10);
    if (isNaN(id) || id <= 0) continue;
    if (!proveedoresMap.has(id)) {
      proveedoresMap.set(id, {
        id,
        nombre: p.nombre ? String(p.nombre).trim() : 'PROVEEDOR DESCONOCIDO'
      });
    }
  }

  const proveedoresPayload = Array.from(proveedoresMap.values());
  if (proveedoresPayload.length > 0) {
    for (let i = 0; i < proveedoresPayload.length; i += 500) {
      const batchProv = proveedoresPayload.slice(i, i + 500);
      const { error: errProv } = await client
        .from('proveedores')
        .upsert(batchProv, { onConflict: 'id' });
      if (errProv) throw new Error(`Error en proveedores: ${errProv.message}`);
    }
    log(`   ✅ ${proveedoresPayload.length} proveedores verificados en Supabase.`, 22);
  }

  // 2. Extraer solo productos vendibles + incba + incbe desde Informix
  log('🛒 [2/4] Extrayendo productos vendibles y códigos de barra (incba + incbe)...', 30);
  const [productsRaw, incbaRaw, incbeRaw, maxVtrmpNreg] = await Promise.all([
    erpGateway.getSellableProductsForSync({ activityDays, soloDisponibles }),
    erpGateway.getActiveBarcodesFromIncba(),
    erpGateway.getHistoryBarcodesFromIncbe(),
    erpGateway.getMaxVtrmpNreg().catch(() => 0)
  ]);

  if (productsRaw.length === 0) {
    throw new Error('El ERP Informix devolvió 0 artículos vendibles. Se cancela la sincronización para proteger el catálogo.');
  }

  const {
    productosPayload,
    barcodesPayload,
    barcodesSigByCodigo,
    stats: buildStats
  } = buildActiveCatalogAndBarcodes({
    productsRaw,
    incbaRaw,
    incbeRaw,
    excludeDisplacedDups: true,
    timestampIso
  });

  log(
    `   ✅ Vendibles activos: ${buildStats.totalActiveProducts.toLocaleString()} ` +
    `(duplicados desplazados omitidos: ${buildStats.displacedDupsExcluded}) | ` +
    `Barras: ${buildStats.incbaBarcodes.toLocaleString()} incba + ${buildStats.incbeRescuedBarcodes.toLocaleString()} rescatadas incbe`,
    48
  );

  // 3. Comparación Diferencial de Productos
  const cache = loadCache() || {};
  const syncState = loadSyncState();
  const isFirstV2 = !syncState || (syncState.schemaVersion || 1) < 2;

  const activeSet = new Set(productosPayload.map(p => p.codigo));
  const discrepanciasSinReNorm = [];
  const discrepanciasDescCambiada = [];
  const statsDiscrepancias = {
    nuevos: 0,
    reactivados: 0,
    precio: 0,
    stock: 0,
    proveedor: 0,
    barras: 0,
    descripcion: 0,
    otros: 0,
    desactivados: 0
  };

  if (force || isFirstV2) {
    log(
      force
        ? '🔄 [Modo Forzado] Subiendo el 100% del catálogo vendible...'
        : '🆕 [Migración v2] Actualizando catálogo vendible y flags en Supabase...',
      55
    );
    discrepanciasSinReNorm.push(...productosPayload);
    statsDiscrepancias.nuevos = productosPayload.length;
  } else {
    log('🔍 [3/4] Comparando artículo por artículo contra caché local...', 55);

    let hasEstadoColumn = null;
    const checkEstado = async () => {
      if (hasEstadoColumn !== null) return hasEstadoColumn;
      try {
        const { error } = await client.from('productos').select('estado_normalizacion').limit(1);
        hasEstadoColumn = !error;
      } catch (e) {
        hasEstadoColumn = false;
      }
      return hasEstadoColumn;
    };
    const usesEstado = await checkEstado();

    for (const item of productosPayload) {
      const cached = cache[item.codigo];
      const barSig = barcodesSigByCodigo.get(item.codigo) || '';
      const check = checkDiscrepancy(item, cached, barSig);

      if (check.changed) {
        const descChanged = Boolean(cached) && String(item.descripcion || '').trim() !== String(cached.descripcion || '').trim();
        if (descChanged) {
          item.nombre_normalizado = null;
          item.marca = null;
          item.presentacion_cantidad = null;
          item.presentacion_unidad = null;
          item.tipo_empaque = null;
          item.variedad_detalle = null;
          item.es_confuso = 0;
          item.normalizado_en = null;
          if (usesEstado) item.estado_normalizacion = 'PENDIENTE';
          discrepanciasDescCambiada.push(item);
        } else {
          discrepanciasSinReNorm.push(item);
        }

        if (check.reason === 'nuevo') statsDiscrepancias.nuevos++;
        else if (check.reason === 'reactivado') statsDiscrepancias.reactivados++;
        else if (check.reason === 'precio') statsDiscrepancias.precio++;
        else if (check.reason === 'stock') statsDiscrepancias.stock++;
        else if (check.reason === 'proveedor_id') statsDiscrepancias.proveedor++;
        else if (check.reason === 'codigo_barras') statsDiscrepancias.barras++;
        else if (check.reason === 'descripcion') statsDiscrepancias.descripcion++;
        else statsDiscrepancias.otros++;
      }
    }
  }

  const totalDiscrepancias = discrepanciasSinReNorm.length + discrepanciasDescCambiada.length;
  const identicosCount = productosPayload.length - totalDiscrepancias;
  log(`📊 Activos sin cambios: ${identicosCount.toLocaleString()} | A actualizar: ${totalDiscrepancias.toLocaleString()}`, 62);

  // Asegurar proveedores referenciados
  if (totalDiscrepancias > 0) {
    const faltantesProvIds = new Set();
    for (const item of [...discrepanciasSinReNorm, ...discrepanciasDescCambiada]) {
      if (item.proveedor_id && !proveedoresMap.has(item.proveedor_id)) {
        faltantesProvIds.add(item.proveedor_id);
      }
    }
    if (faltantesProvIds.size > 0) {
      const provList = Array.from(faltantesProvIds);
      const existingSet = new Set();
      for (let i = 0; i < provList.length; i += 500) {
        const { data: existingProvs } = await client
          .from('proveedores')
          .select('id')
          .in('id', provList.slice(i, i + 500));
        (existingProvs || []).forEach(p => existingSet.add(p.id));
      }
      const placeholderProvs = provList
        .filter(id => !existingSet.has(id))
        .map(id => ({ id, nombre: `PROVEEDOR ERP #${id}` }));
      if (placeholderProvs.length > 0) {
        for (let i = 0; i < placeholderProvs.length; i += 500) {
          const { error: errMissingProv } = await client
            .from('proveedores')
            .upsert(placeholderProvs.slice(i, i + 500), { onConflict: 'id' });
          if (errMissingProv) throw new Error(`Error asegurando proveedores faltantes: ${errMissingProv.message}`);
        }
      }
    }

    const CHUNK_SIZE = Math.max(100, Math.min(500, Number(config.BATCH_SIZE) || 500));
    const CONCURRENCY = 3;
    let totalSubidos = 0;

    const uploadGroup = async (items, groupLabel) => {
      if (items.length === 0) return;
      const chunks = [];
      for (let i = 0; i < items.length; i += CHUNK_SIZE) {
        chunks.push(items.slice(i, i + CHUNK_SIZE));
      }
      for (let i = 0; i < chunks.length; i += CONCURRENCY) {
        const batch = chunks.slice(i, i + CONCURRENCY);
        await Promise.all(batch.map(async (chunk) => {
          const { error: errProd } = await client
            .from('productos')
            .upsert(chunk, { onConflict: 'codigo' });
          if (errProd) {
            throw new Error(`Error en subida de productos (${groupLabel}): ${errProd.message}`);
          }
          totalSubidos += chunk.length;
        }));
        const progress = 62 + Math.floor((totalSubidos / totalDiscrepancias) * 18);
        log(`   -> ${totalSubidos} / ${totalDiscrepancias} productos actualizados (${groupLabel})...`, progress);
      }
    };

    await uploadGroup(discrepanciasSinReNorm, 'activos');
    await uploadGroup(discrepanciasDescCambiada, 'descripciones modificadas');
  }

  // 3.5 Marcar disponible_cliente = false en productos que salieron del catálogo vendible
  //     (protegiendo los productos aprobados manualmente por el Administrador: aprobado_admin = true)
  log('🧹 Verificando productos dados de baja o sin disponibilidad...', 82);

  const approvedAdminMap = new Map();
  try {
    const { data: approvedRows, error: errApp } = await client
      .from('productos')
      .select('codigo, codigo_barras, precio')
      .eq('aprobado_admin', true);
    if (!errApp && Array.isArray(approvedRows)) {
      for (const ar of approvedRows) {
        if (ar?.codigo) approvedAdminMap.set(String(ar.codigo).trim(), ar);
      }
    }
  } catch (e) {
    console.warn('⚠️ [Sync] No se pudo consultar aprobado_admin:', e.message);
  }

  // Mantener vivos precios/stock de productos aprobados por Admin que están fuera del corte 18 meses
  const approvedOutsideActive = Array.from(approvedAdminMap.keys()).filter(cod => !activeSet.has(cod));
  if (approvedOutsideActive.length > 0) {
    try {
      const appStates = await erpGateway.getProductStatesByCodes(approvedOutsideActive);
      const appStateMap = new Map(appStates.map(s => [String(s.codigo).trim(), s]));
      const appUpdates = [];
      for (const cod of approvedOutsideActive) {
        const st = appStateMap.get(cod);
        if (!st) continue;
        const sala = Number(st.stock_sala || 0);
        const dep = Number(st.stock_deposito || 0);
        const precio = Number(st.precio || 0);
        appUpdates.push({
          codigo: cod,
          precio,
          estado: Number(st.estado || 1),
          abierto_venta: st.abierto_venta ? String(st.abierto_venta).trim().toUpperCase() : 'S',
          stock_sala: sala,
          stock_deposito: dep,
          stock_total: sala + dep,
          disponible_cliente: precio > 0,
          actualizado_en: timestampIso
        });
      }
      for (let i = 0; i < appUpdates.length; i += 500) {
        const { error: errAppUp } = await client
          .from('productos')
          .upsert(appUpdates.slice(i, i + 500), { onConflict: 'codigo' });
        if (errAppUp) console.warn('⚠️ [Sync] Error refrescando aprobado_admin:', errAppUp.message);
      }
    } catch (e) {
      console.warn('⚠️ [Sync] Error refrescando precios de aprobado_admin:', e.message);
    }
  }

  if (isFirstV2 || force) {
    const supaRows = await fetchAllCodesFromSupabase(client, 'productos', 'codigo, disponible_cliente, aprobado_admin');
    const toDisable = supaRows
      .filter(r => !activeSet.has(String(r.codigo)) && !approvedAdminMap.has(String(r.codigo)) && r.aprobado_admin !== true && r.disponible_cliente !== false)
      .map(r => String(r.codigo));

    if (toDisable.length > 0) {
      for (let i = 0; i < toDisable.length; i += 500) {
        const batch = toDisable.slice(i, i + 500);
        const { error: errDis } = await client
          .from('productos')
          .update({ disponible_cliente: false, actualizado_en: timestampIso })
          .in('codigo', batch)
          .or('aprobado_admin.is.false,aprobado_admin.is.null');
        if (errDis) throw new Error(`Error desactivando productos no disponibles: ${errDis.message}`);
      }
      statsDiscrepancias.desactivados = toDisable.length;
      log(`   ✅ ${toDisable.length.toLocaleString()} productos históricos marcados con disponible_cliente = false.`, 86);
    }
  } else {
    const droppedCodes = Object.keys(cache).filter(
      cod => cache[cod]?.disponible_cliente === true && !activeSet.has(cod) && !approvedAdminMap.has(cod)
    );
    if (droppedCodes.length > 0) {
      const states = await erpGateway.getProductStatesByCodes(droppedCodes);
      const stateMap = new Map(states.map(s => [String(s.codigo).trim(), s]));
      const updates = droppedCodes.map(cod => {
        const st = stateMap.get(cod);
        const sala = Number(st?.stock_sala || 0);
        const dep = Number(st?.stock_deposito || 0);
        return {
          codigo: cod,
          disponible_cliente: false,
          estado: st ? Number(st.estado || 2) : 2,
          abierto_venta: st?.abierto_venta ? String(st.abierto_venta).trim().toUpperCase() : 'N',
          precio: st ? Number(st.precio || 0) : Number(cache[cod]?.precio || 0),
          stock_sala: sala,
          stock_deposito: dep,
          stock_total: sala + dep,
          actualizado_en: timestampIso
        };
      });
      for (let i = 0; i < updates.length; i += 500) {
        const { error: errDrop } = await client
          .from('productos')
          .upsert(updates.slice(i, i + 500), { onConflict: 'codigo' });
        if (errDrop) throw new Error(`Error actualizando bajas incrementales: ${errDrop.message}`);
      }
      statsDiscrepancias.desactivados = updates.length;
      log(`   ✅ ${updates.length} productos dados de baja marcados como no disponibles.`, 86);
    }
  }

  // 4. Sincronizar tabla producto_codigos_barra (vigentes incba + rescatados incbe)
  log('🏷️ [4/4] Sincronizando tabla multi-código (producto_codigos_barra)...', 88);
  const prevBarcodeMap = (syncState && syncState.activeBarcodes) ? syncState.activeBarcodes : null;
  const desiredBarcodeSigMap = {};
  for (const b of barcodesPayload) {
    desiredBarcodeSigMap[b.codigo_barra] = `${b.codigo_producto}|${b.origen}|${b.es_principal ? 1 : 0}`;
  }

  // Proteger códigos de barra pertenecientes a productos aprobados manualmente por Admin
  const protectedAdminBarcodes = new Set();
  if (approvedAdminMap.size > 0) {
    for (const [cod, info] of approvedAdminMap.entries()) {
      if (info?.codigo_barras) protectedAdminBarcodes.add(String(info.codigo_barras).trim());
    }
    try {
      const appCodes = Array.from(approvedAdminMap.keys());
      for (let i = 0; i < appCodes.length; i += 500) {
        const { data: appPcb } = await client
          .from('producto_codigos_barra')
          .select('codigo_barra')
          .in('codigo_producto', appCodes.slice(i, i + 500));
        (appPcb || []).forEach(r => {
          if (r?.codigo_barra) protectedAdminBarcodes.add(String(r.codigo_barra).trim());
        });
      }
    } catch (e) {
      console.warn('⚠️ [Sync] Error consultando barras de aprobado_admin:', e.message);
    }
  }

  let barcodesToUpsert = [];
  let barcodesToDelete = [];

  if (!prevBarcodeMap || isFirstV2 || force) {
    const existingRows = await fetchAllCodesFromSupabase(client, 'producto_codigos_barra', 'codigo_barra, codigo_producto, origen, es_principal');
    const existingSig = new Map();
    for (const r of existingRows) {
      existingSig.set(r.codigo_barra, `${r.codigo_producto}|${r.origen}|${r.es_principal ? 1 : 0}`);
      if (!desiredBarcodeSigMap[r.codigo_barra] && !protectedAdminBarcodes.has(r.codigo_barra) && !approvedAdminMap.has(String(r.codigo_producto || '').trim())) {
        barcodesToDelete.push(r.codigo_barra);
      }
    }
    for (const b of barcodesPayload) {
      if (existingSig.get(b.codigo_barra) !== desiredBarcodeSigMap[b.codigo_barra]) {
        barcodesToUpsert.push(b);
      }
    }
  } else {
    for (const b of barcodesPayload) {
      if (prevBarcodeMap[b.codigo_barra] !== desiredBarcodeSigMap[b.codigo_barra]) {
        barcodesToUpsert.push(b);
      }
    }
    for (const oldBar of Object.keys(prevBarcodeMap)) {
      if (!desiredBarcodeSigMap[oldBar] && !protectedAdminBarcodes.has(oldBar)) {
        barcodesToDelete.push(oldBar);
      }
    }
  }

  if (barcodesToDelete.length > 0) {
    for (let i = 0; i < barcodesToDelete.length; i += 500) {
      const { error: errDel } = await client
        .from('producto_codigos_barra')
        .delete()
        .in('codigo_barra', barcodesToDelete.slice(i, i + 500));
      if (errDel) throw new Error(`Error limpiando códigos de barra retirados: ${errDel.message}`);
    }
  }

  if (barcodesToUpsert.length > 0) {
    for (let i = 0; i < barcodesToUpsert.length; i += 500) {
      const { error: errBar } = await client
        .from('producto_codigos_barra')
        .upsert(barcodesToUpsert.slice(i, i + 500), { onConflict: 'codigo_barra' });
      if (errBar) throw new Error(`Error subiendo producto_codigos_barra: ${errBar.message}`);
    }
  }

  log(
    `   ✅ Barras sincronizadas: ${barcodesPayload.length.toLocaleString()} totales ` +
    `(+${barcodesToUpsert.length} actualizadas, -${barcodesToDelete.length} retiradas).`,
    96
  );

  // 5. Actualizar caché local y estado de sync v2
  const nuevoCache = {};
  for (const p of productosPayload) {
    nuevoCache[p.codigo] = {
      precio: p.precio,
      proveedor_id: p.proveedor_id,
      codigo_barras: p.codigo_barras,
      barcodes_signature: barcodesSigByCodigo.get(p.codigo) || '',
      descripcion: p.descripcion,
      abierto_venta: p.abierto_venta,
      es_fraccionable: p.es_fraccionable,
      unidad_medida: p.unidad_medida,
      stock_sala: p.stock_sala,
      stock_deposito: p.stock_deposito,
      estado: p.estado,
      disponible_cliente: true
    };
  }
  saveCache(nuevoCache);
  saveSyncState({
    schemaVersion: 2,
    lastVtrmpNreg: maxVtrmpNreg || (syncState?.lastVtrmpNreg || 0),
    activeBarcodes: desiredBarcodeSigMap,
    lastFullSyncAt: timestampIso
  });

  const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);
  log('==================================================================');
  log(`🎉 [SINCRONIZACIÓN EXITOSA EN ${durationSec}s]`, 100);
  log(`   Productos vendibles activos  : ${productosPayload.length.toLocaleString()}`);
  log(`   Actualizados por discrepancia: ${totalDiscrepancias.toLocaleString()}`);
  log(`   Bajas marcadas               : ${statsDiscrepancias.desactivados.toLocaleString()}`);
  log(`   Omitidos por ser idénticos   : ${identicosCount.toLocaleString()}`);
  log(`   Códigos de barra activos     : ${barcodesPayload.length.toLocaleString()}`);
  log('==================================================================');

  return {
    success: true,
    totalCatalogo: productosPayload.length,
    discrepanciasActualizadas: totalDiscrepancias,
    desactivados: statsDiscrepancias.desactivados,
    identicosOmitidos: identicosCount,
    totalBarras: barcodesPayload.length,
    barrasActualizadas: barcodesToUpsert.length,
    barrasRetiradas: barcodesToDelete.length,
    barrasRescatadasIncbe: buildStats.incbeRescuedBarcodes,
    duplicadosDesplazadosOmitidos: buildStats.displacedDupsExcluded,
    stats: statsDiscrepancias,
    durationSeconds: durationSec
  };
}

/**
 * Sincronización rápida de cambios de precio desde vtrmp (tarda < 1s cuando no hay cambios).
 */
async function runFastPriceSync() {
  const syncState = loadSyncState();
  const cache = loadCache();
  if (!syncState || syncState.schemaVersion < 2 || !cache) {
    return { skipped: true, reason: 'Requiere primera sincronización completa v2' };
  }

  await erpGateway.init();
  if (!erpGateway.isOnline()) {
    throw new Error('IBM Informix no está conectado.');
  }

  let lastNreg = Number(syncState.lastVtrmpNreg || 0);
  if (lastNreg === 0) {
    lastNreg = await erpGateway.getMaxVtrmpNreg();
    saveSyncState({ ...syncState, lastVtrmpNreg: lastNreg });
    return { skipped: false, updated: 0, initializedNreg: lastNreg };
  }

  const changedRows = await erpGateway.getPriceChangesSince(lastNreg);
  if (!changedRows || changedRows.length === 0) {
    return { skipped: false, updated: 0, lastVtrmpNreg: lastNreg };
  }

  const client = getSupabaseClient();
  const timestampIso = getIsoLaPaz();
  let newMaxNreg = lastNreg;
  const updates = [];

  for (const r of changedRows) {
    const nreg = Number(r.max_nreg || 0);
    if (nreg > newMaxNreg) newMaxNreg = nreg;

    const cod = String(r.codigo || '').trim();
    if (!cod || !cache[cod]) continue;

    const newPrice = Number(r.precio || 0);
    const newEstado = Number(r.estado || 1);
    const newAbierto = String(r.abierto_venta || 'S').trim().toUpperCase();
    const newMoneda = Number(r.moneda || 1);
    const stillAvailable = newEstado === 1 && newAbierto === 'S' && (newMoneda === 1 || newMoneda === 2) && newPrice > 0;

    if (
      Math.abs(newPrice - Number(cache[cod].precio || 0)) > 0.001 ||
      newEstado !== Number(cache[cod].estado || 1) ||
      newAbierto !== String(cache[cod].abierto_venta || 'S') ||
      stillAvailable !== Boolean(cache[cod].disponible_cliente)
    ) {
      updates.push({
        codigo: cod,
        precio: newPrice,
        estado: newEstado,
        abierto_venta: newAbierto,
        disponible_cliente: stillAvailable,
        actualizado_en: timestampIso
      });
      cache[cod].precio = newPrice;
      cache[cod].estado = newEstado;
      cache[cod].abierto_venta = newAbierto;
      cache[cod].disponible_cliente = stillAvailable;
    }
  }

  if (updates.length > 0) {
    for (let i = 0; i < updates.length; i += 500) {
      const { error } = await client
        .from('productos')
        .upsert(updates.slice(i, i + 500), { onConflict: 'codigo' });
      if (error) throw new Error(`Error en fast price sync: ${error.message}`);
    }
    saveCache(cache);
  }

  saveSyncState({ ...syncState, lastVtrmpNreg: newMaxNreg });
  return { skipped: false, updated: updates.length, lastVtrmpNreg: newMaxNreg };
}

module.exports = {
  runSync,
  runFastPriceSync,
  getSupabaseClient,
  loadCache,
  saveCache,
  loadSyncState,
  saveSyncState,
  checkDiscrepancy,
  buildActiveCatalogAndBarcodes,
  cleanBarcode,
  mapUnidadMedida,
  parseErpDateNum
};
