const { createClient } = require('@supabase/supabase-js');
const config = require('../config/env');

let supabase = null;
let disponibleFlagCache = { checkedAt: 0, value: false };

function getSupabase() {
  if (!supabase) {
    supabase = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false }
    });
  }
  return supabase;
}

async function checkUsesDisponibleCliente(client) {
  const now = Date.now();
  if (now - disponibleFlagCache.checkedAt < 60000) {
    return disponibleFlagCache.value;
  }
  try {
    const { data, error } = await client
      .from('productos')
      .select('codigo')
      .eq('disponible_cliente', true)
      .or('aprobado_admin.is.false,aprobado_admin.is.null')
      .limit(1);
    const active = !error && Array.isArray(data) && data.length > 0;
    disponibleFlagCache = { checkedAt: now, value: active };
    return active;
  } catch (e) {
    return disponibleFlagCache.value;
  }
}

function applyAvailabilityFilter(queryBuilder, useDisponible) {
  let q = queryBuilder.gt('precio', 0);
  if (useDisponible) {
    q = q.or(
      'and(aprobado_admin.is.true,disponible_cliente.is.true),' +
      'and(estado.eq.1,disponible_cliente.is.true,or(abierto_venta.is.null,abierto_venta.neq.N))'
    );
  } else {
    q = q.or(
      'and(aprobado_admin.is.true,disponible_cliente.is.true),' +
      'and(estado.eq.1,or(abierto_venta.is.null,abierto_venta.neq.N))'
    );
  }
  return q;
}

function normalizeSearchText(str) {
  return String(str || '')
    .replace(/[¥]/g, 'n')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9.\s/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildBarcodeVariations(raw) {
  const clean = String(raw || '').trim().replace(/[\s-]+/g, '');
  if (!clean) return [];
  const set = new Set([clean]);
  if (/^\d+$/.test(clean)) {
    const trimmed = clean.replace(/^0+/, '');
    if (trimmed) set.add(trimmed);
    if (!clean.startsWith('0') && clean.length >= 2) {
      set.add('0' + clean);
    }
  }
  return Array.from(set);
}

// Conjunto exhaustivo de palabras vacías (stopwords) en lenguaje natural para supermercado
const STOPWORDS = new Set([
  'donde', 'dónde', 'esta', 'está', 'estan', 'están', 'tienen', 'tiene',
  'precio', 'precios', 'cuanto', 'cuánto', 'cuesta', 'cuestan', 'costo', 'valor',
  'venden', 'vende', 'hay', 'el', 'la', 'los', 'las', 'lo', 'un', 'una', 'unos', 'unas',
  'de', 'del', 'al', 'a', 'en', 'para', 'por', 'con', 'sin', 'y', 'e', 'o', 'u',
  'que', 'es', 'son', 'favor', 'porfa', 'porfavor', 'hola', 'buenos', 'buenas',
  'dias', 'días', 'tardes', 'noches', 'quisiera', 'busco', 'necesito', 'quiero',
  'me', 'puedes', 'decir', 'ayudar', 'saber', 'algun', 'algún', 'alguno', 'alguna'
]);

const PRODUCT_SELECT_COLS = 'codigo, codigo_barras, descripcion, nombre_normalizado, marca, precio, stock_total, stock_sala, stock_deposito, es_fraccionable, unidad_medida, proveedor_id';

/**
 * Limpia y extrae las palabras clave esenciales de la consulta del cliente.
 */
function cleanSearchQuery(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  return rawText
    .toLowerCase()
    .replace(/[¿?¡!.,:;()\[\]{}"'\\\/_\-#+*]/g, ' ')
    .split(/\s+/)
    .filter(token => token.length > 0 && !STOPWORDS.has(token))
    .join(' ')
    .trim();
}

/**
 * Calcula un puntaje de relevancia ponderado para ordenar los resultados:
 * 1. Código exacto (barras o interno) -> Máxima prioridad
 * 2. Nombre normalizado -> Muy alta prioridad
 * 3. Marca -> Alta prioridad
 * 4. Descripción ERP original -> Prioridad media
 */
function calcularRelevancia(producto, tokens, rawQuery) {
  let score = 0;
  const qNorm = normalizeSearchText(rawQuery);
  const qVars = buildBarcodeVariations(rawQuery).map(v => v.toLowerCase());
  const cod = (producto.codigo || '').trim().toLowerCase();
  const barcode = (producto.codigo_barras || '').trim().toLowerCase();
  const matchedBar = (producto._matched_barcode || '').trim().toLowerCase();
  const nombre = normalizeSearchText(producto.nombre_normalizado || producto.descripcion || '');
  const marca = normalizeSearchText(producto.marca || '');
  const desc = normalizeSearchText(producto.descripcion || '');

  // 1. Coincidencia exacta de Código o Código de Barras (con ceros iniciales y multi-código)
  if (qVars.length > 0 && (qVars.includes(cod) || qVars.includes(barcode) || qVars.includes(matchedBar))) {
    score += 240;
  } else if (qNorm && (cod.startsWith(qNorm) || barcode.startsWith(qNorm) || matchedBar.startsWith(qNorm))) {
    score += 130;
  }

  // 2. Coincidencia de la frase completa (tolerante a tildes/ñ/¥)
  if (qNorm && qNorm.length >= 3) {
    if (nombre.startsWith(qNorm)) score += 120;
    else if (nombre.includes(qNorm)) score += 85;

    if (marca.startsWith(qNorm)) score += 90;
    else if (marca.includes(qNorm)) score += 60;

    if (desc.includes(qNorm)) score += 35;
  }

  // 3. Coincidencia por tokens individuales
  for (const rawTok of tokens) {
    const t = normalizeSearchText(rawTok);
    if (!t || (t.length < 2 && !/^\d+$/.test(t))) continue;
    const tEsc = escapeRegExp(t);

    const isWholeWordNombre = new RegExp(`(^|\\s)${tEsc}(\\s|$)`, 'i').test(nombre);
    const isWholeWordMarca = new RegExp(`(^|\\s)${tEsc}(\\s|$)`, 'i').test(marca);
    const isWholeWordDesc = new RegExp(`(^|\\s)${tEsc}(\\s|$)`, 'i').test(desc);

    if (isWholeWordNombre) score += 90;
    if (isWholeWordMarca) score += 80;
    if (isWholeWordDesc) score += 40;

    if (nombre.startsWith(t)) score += 50;
    else if (nombre.includes(t)) score += 25;

    if (marca.startsWith(t)) score += 45;
    else if (marca.includes(t)) score += 20;

    if (cod === t || barcode === t || matchedBar === t) score += 100;
    else if (cod.includes(t) || barcode.includes(t)) score += 30;

    if (desc.includes(t)) score += 15;
  }

  if (Number(producto.precio || 0) > 0) score += 5;

  return score;
}

/**
 * Servicio Centralizado de Búsqueda de Productos y Ubicaciones en Góndola.
 * Filtra únicamente artículos disponibles para la venta y resuelve códigos multi-barra (incba + incbe).
 */
class SearchService {
  async buscarProductos({ query, limite = 10, desplazamiento = 0, proveedorId = null, soloEnSala = false }) {
    const client = getSupabase();
    const rawTrimmed = (query || '').toString().trim();
    if (!rawTrimmed) {
      return { productos: [], total: 0, queryLimpia: '' };
    }

    const useDisponible = await checkUsesDisponibleCliente(client);
    const cleanedText = cleanSearchQuery(rawTrimmed);
    const searchString = cleanedText.length >= 2 ? cleanedText : rawTrimmed;
    const tokens = searchString.split(/\s+/).filter(t => t.length > 0);

    const candidateMap = new Map();
    const addCandidate = (row, matchedBarcode = null) => {
      if (!row || !row.codigo) return;
      const key = String(row.codigo);
      if (!candidateMap.has(key)) {
        candidateMap.set(key, {
          ...row,
          _matched_barcode: matchedBarcode || row.codigo_barras || null
        });
      }
    };

    // --------------------------------------------------------------------------
    // PASO 1: Búsqueda Directa si es Código (Barras multi-tabla + ceros iniciales o Código Interno)
    // --------------------------------------------------------------------------
    const codeVariations = buildBarcodeVariations(rawTrimmed);
    if (/^[a-zA-Z0-9\-]{1,22}$/.test(rawTrimmed) && codeVariations.length > 0) {
      let pcbQuery = client
        .from('producto_codigos_barra')
        .select(`codigo_barra, origen, productos!inner(${PRODUCT_SELECT_COLS}, estado, abierto_venta, disponible_cliente, aprobado_admin)`)
        .in('codigo_barra', codeVariations)
        .gt('productos.precio', 0)
        .limit(limite);

      if (proveedorId) {
        pcbQuery = pcbQuery.eq('productos.proveedor_id', proveedorId);
      }

      const orDirect = codeVariations.map(v => `codigo_barras.eq.${v},codigo.eq.${v}`).join(',');
      let directProdQuery = applyAvailabilityFilter(
        client
          .from('productos')
          .select(PRODUCT_SELECT_COLS)
          .or(orDirect)
          .limit(limite),
        useDisponible
      );
      if (proveedorId) {
        directProdQuery = directProdQuery.eq('proveedor_id', proveedorId);
      }

      const [pcbRes, directRes] = await Promise.all([pcbQuery, directProdQuery]);

      if (!pcbRes.error && Array.isArray(pcbRes.data)) {
        for (const r of pcbRes.data) {
          const pr = r.productos;
          if (!pr) continue;
          const approvedOk = pr.aprobado_admin === true && pr.disponible_cliente === true;
          const erpOk = pr.estado === 1 && pr.abierto_venta !== 'N' && (!useDisponible || pr.disponible_cliente === true);
          if (approvedOk || erpOk) addCandidate(pr, r.codigo_barra);
        }
      }
      if (!directRes.error && Array.isArray(directRes.data)) {
        for (const r of directRes.data) {
          addCandidate(r);
        }
      }
    }

    // --------------------------------------------------------------------------
    // PASO 2: Búsqueda ERP-paridad por RPC indexado (tildes, ñ/¥, unidades, s/, p/)
    // --------------------------------------------------------------------------
    if (candidateMap.size < limite) {
      const { data: rpcHits, error: rpcErr } = proveedorId
        ? await client.rpc('fn_buscar_productos_paginados', {
            p_busqueda: searchString,
            p_proveedor_id: proveedorId,
            p_limite: Math.max(limite * 2, 20),
            p_desplazamiento: desplazamiento
          })
        : await client.rpc('fn_buscar_productos_avanzado', {
            p_busqueda: searchString,
            p_limite: Math.max(limite * 2, 20),
            p_desplazamiento: desplazamiento,
            p_solo_en_sala: Boolean(soloEnSala)
          });

      if (!rpcErr && Array.isArray(rpcHits) && rpcHits.length > 0) {
        const rpcCodes = rpcHits.map(r => String(r.codigo)).filter(Boolean);
        const { data: fullRows } = await client
          .from('productos')
          .select(PRODUCT_SELECT_COLS)
          .in('codigo', rpcCodes);
        const fullByCod = new Map((fullRows || []).map(f => [String(f.codigo), f]));
        for (const hit of rpcHits) {
          const full = fullByCod.get(String(hit.codigo)) || hit;
          addCandidate(
            {
              ...full,
              codigo_barras: hit.codigo_barras || full.codigo_barras,
              descripcion: full.descripcion || hit.descripcion_original,
              nombre_normalizado: full.nombre_normalizado || hit.nombre
            },
            hit.codigo_barras
          );
        }
      }
    }

    // --------------------------------------------------------------------------
    // PASO 3: Fallback Multi-Palabra directo si fuera necesario (omite dígitos cortos exactos ya evaluados)
    // --------------------------------------------------------------------------
    if (candidateMap.size === 0 && tokens.length > 0 && !/^\d{1,3}$/.test(rawTrimmed)) {
      let queryBuilder = applyAvailabilityFilter(
        client
          .from('productos')
          .select(PRODUCT_SELECT_COLS)
          .limit(50),
        useDisponible
      );

      if (proveedorId) {
        queryBuilder = queryBuilder.eq('proveedor_id', proveedorId);
      }

      for (const token of tokens) {
        const cleanTok = normalizeSearchText(token);
        if (!cleanTok) continue;
        const pattern = `%${cleanTok}%`;
        queryBuilder = queryBuilder.or(
          `codigo.ilike.${pattern},codigo_barras.ilike.${pattern},nombre_normalizado.ilike.${pattern},marca.ilike.${pattern},descripcion.ilike.${pattern}`
        );
      }

      const { data: multiWordData, error: multiErr } = await queryBuilder;
      if (!multiErr && Array.isArray(multiWordData)) {
        for (const p of multiWordData) {
          addCandidate(p);
        }
      }
    }

    if (candidateMap.size === 0) {
      return { productos: [], total: 0, queryLimpia: cleanedText };
    }

    // --------------------------------------------------------------------------
    // PASO 4: Ponderación de Relevancia (Scoring)
    // --------------------------------------------------------------------------
    const scoredProducts = Array.from(candidateMap.values()).map(item => ({
      ...item,
      relevance_score: calcularRelevancia(item, tokens, searchString)
    }));

    scoredProducts.sort((a, b) => b.relevance_score - a.relevance_score);
    const topProducts = scoredProducts.slice(0, limite);

    // --------------------------------------------------------------------------
    // PASO 5: Enriquecer con Góndola Física (en lote, sin N+1)
    // --------------------------------------------------------------------------
    const topCodes = topProducts.map(p => String(p.codigo));
    const { data: pcbList } = await client
      .from('producto_codigos_barra')
      .select('codigo_producto, codigo_barra')
      .in('codigo_producto', topCodes);

    const allLookupKeys = new Set();
    const keysByProduct = new Map();
    for (const p of topProducts) {
      const cod = String(p.codigo);
      const keys = new Set([cod]);
      if (p.codigo_barras) keys.add(String(p.codigo_barras));
      if (p._matched_barcode) keys.add(String(p._matched_barcode));
      keysByProduct.set(cod, keys);
      keys.forEach(k => allLookupKeys.add(k));
    }
    for (const row of pcbList || []) {
      const cod = String(row.codigo_producto);
      if (keysByProduct.has(cod) && row.codigo_barra) {
        keysByProduct.get(cod).add(String(row.codigo_barra));
        allLookupKeys.add(String(row.codigo_barra));
      }
    }

    const ubicacionByKey = new Map();
    if (allLookupKeys.size > 0) {
      const { data: ubicaciones } = await client
        .from('ubicaciones_producto')
        .select(`
          codigo_barras,
          zonas (
            pasillo,
            seccion,
            nivel_anaquel,
            elemento_id,
            elementos_mapa ( etiqueta )
          )
        `)
        .in('codigo_barras', Array.from(allLookupKeys));

      for (const u of ubicaciones || []) {
        if (u.codigo_barras && u.zonas && !ubicacionByKey.has(String(u.codigo_barras))) {
          ubicacionByKey.set(String(u.codigo_barras), u.zonas);
        }
      }
    }

    const enriched = [];
    for (const item of topProducts) {
      const cod = String(item.codigo);
      let matchedZona = null;
      for (const k of keysByProduct.get(cod) || []) {
        if (ubicacionByKey.has(k)) {
          matchedZona = ubicacionByKey.get(k);
          break;
        }
      }

      const locInfo = matchedZona
        ? {
            en_sala: 1,
            pasillo: matchedZona.pasillo || 'S/N',
            seccion: matchedZona.seccion || 'General',
            nivel_anaquel: matchedZona.nivel_anaquel || 1,
            gondola: matchedZona.elementos_mapa?.etiqueta || 'Góndola Asignada'
          }
        : {
            en_sala: 0,
            pasillo: 'S/N',
            seccion: 'General',
            nivel_anaquel: 1,
            gondola: 'Góndola General'
          };

      if (soloEnSala && locInfo.en_sala === 0) {
        continue;
      }

      enriched.push({
        codigo: item.codigo,
        codigo_barras: item._matched_barcode || item.codigo_barras || null,
        nombre: item.nombre_normalizado || item.descripcion,
        descripcion_original: item.descripcion,
        marca: item.marca && item.marca !== 'Genérico / No detectada' ? item.marca : 'Genérico',
        precio: Number(item.precio || 0),
        stock_total: Number(item.stock_total || 0),
        stock_sala: Number(item.stock_sala || 0),
        stock_deposito: Number(item.stock_deposito || 0),
        es_fraccionable: Boolean(item.es_fraccionable),
        unidad_medida: item.unidad_medida || 'UNI',
        relevance_score: item.relevance_score,
        ...locInfo
      });
    }

    return {
      productos: enriched,
      total: enriched.length,
      queryLimpia: cleanedText,
      tokens
    };
  }
}

module.exports = new SearchService();
module.exports.cleanSearchQuery = cleanSearchQuery;
module.exports.calcularRelevancia = calcularRelevancia;
