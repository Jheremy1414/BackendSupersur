const { createClient } = require('@supabase/supabase-js');
const config = require('../config/env');
const { callGeminiBatch, getActiveApiKey, markCurrentKeyExhausted, LIMITS } = require('./nightlyGeminiBatch');

let supabase = null;
function getSupabase() {
  if (!supabase) {
    supabase = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false }
    });
  }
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

/**
 * Normalización de Alta Prioridad con Gemini Flash Lite:
 * 1. Prioridad 1: Artículos presentes en la sala/góndolas (ubicaciones_producto), los más vendidos (ventas),
 *    o consultados por clientes, que aún no tengan marca ni nombre normalizado.
 * 2. Prioridad 2: Artículos generales que la heurística no pudo resolver (Genérico / No detectada).
 */
async function runPriorityNormalization({ maxTotal = 350, onProgress = null } = {}) {
  const client = getSupabase();
  const apiKey = getActiveApiKey();

  if (!apiKey) {
    throw new Error('No hay ninguna GEMINI_API_KEY activa con cuota disponible.');
  }

  const startTime = Date.now();
  console.log('==================================================================');
  console.log('🎯 [NORMALIZACIÓN PRIORITARIA CON GEMINI]');
  console.log(`   Tope solicitado: ${maxTotal} productos`);
  console.log(`   Hora La Paz: ${new Date().toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}`);
  console.log('==================================================================');

  // Paso 1: Recolectar códigos de alta prioridad (sala de ventas / góndolas)
  console.log('🔍 Identificando productos de alta prioridad (Góndolas de Sala)...');
  const codigosPrioritariosSet = new Set();

  try {
    const ubicacionesRes = await client.from('ubicaciones_producto').select('codigo_barras').limit(1000);

    (ubicacionesRes.data || []).forEach(r => {
      if (r.codigo_barras) codigosPrioritariosSet.add(String(r.codigo_barras).trim());
    });

    console.log(`   📍 Códigos en sala encontrados: ${codigosPrioritariosSet.size}`);
  } catch (errPrio) {
    console.warn('⚠️ No se pudieron consultar ubicaciones de sala:', errPrio.message);
  }

  // Paso 2: Extraer candidatos de la base de datos
  const candidatosPrioritarios = [];
  const candidatosSecundarios = [];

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

  let prioQuery = client
    .from('productos')
    .select('codigo, codigo_barras, descripcion, marca, nombre_normalizado, disponible_cliente')
    .order('disponible_cliente', { ascending: false, nullsFirst: false })
    .limit(maxTotal * 2);

  if (usesEstado) {
    prioQuery = prioQuery.or('estado_normalizacion.is.null,estado_normalizacion.eq.PENDIENTE,estado_normalizacion.eq.HEURISTICA');
  } else {
    prioQuery = prioQuery.is('normalizado_en', null);
  }

  const { data: sinNormalizar, error } = await prioQuery;

  if (error) {
    throw new Error(`Error consultando productos pendientes: ${error.message}`);
  }

  if (!sinNormalizar || sinNormalizar.length === 0) {
    console.log('✨ [Priority Normalizer] No hay productos pendientes de normalizar.');
    return { success: true, procesados: 0, mensaje: 'Catálogo al 100%' };
  }

  for (const p of sinNormalizar) {
    const esPrioritario = (p.codigo && codigosPrioritariosSet.has(String(p.codigo))) ||
                          (p.codigo_barras && codigosPrioritariosSet.has(String(p.codigo_barras)));
    if (esPrioritario) {
      candidatosPrioritarios.push(p);
    } else {
      candidatosSecundarios.push(p);
    }
  }

  // Combinamos asegurando prioridad 1 primero, y luego completando con prioridad 2
  const colaFinal = [...candidatosPrioritarios, ...candidatosSecundarios].slice(0, maxTotal);

  console.log(`📋 Cola ordenada para Gemini: ${colaFinal.length} productos (${candidatosPrioritarios.length} de alta prioridad en sala/ventas).`);

  // Paso 3: Procesar en bloques optimizados con Gemini Flash Lite
  const CHUNK_SIZE = LIMITS.CHUNK_SIZE || 35;
  let totalActualizados = 0;
  let chunkCount = 0;
  const totalChunks = Math.ceil(colaFinal.length / CHUNK_SIZE);

  for (let i = 0; i < colaFinal.length; i += CHUNK_SIZE) {
    const chunk = colaFinal.slice(i, i + CHUNK_SIZE);
    chunkCount++;
    console.log(`\n🤖 [Gemini Prioritario ${chunkCount}/${totalChunks}] Normalizando ${chunk.length} artículos...`);

    try {
      let normalizados = null;
      let retries = 0;
      while (!normalizados && retries < (LIMITS.MAX_RETRIES_PER_CHUNK || 3)) {
        const activeKey = getActiveApiKey();
        if (!activeKey) {
          throw new Error('Todas las claves de Gemini agotaron su cuota por hoy.');
        }
        try {
          normalizados = await callGeminiBatch(chunk, activeKey);
        } catch (errCall) {
          if (errCall.status === 429) {
            retries++;
            if (errCall.isDaily || retries >= (LIMITS.MAX_RETRIES_PER_CHUNK || 3)) {
              markCurrentKeyExhausted();
            } else {
              await new Promise(r => setTimeout(r, LIMITS.RETRY_ON_429_WAIT_MS || 30000));
            }
          } else if (errCall.status === 503) {
            retries++;
            await new Promise(r => setTimeout(r, 10000));
          } else {
            throw errCall;
          }
        }
      }

      if (Array.isArray(normalizados) && normalizados.length > 0) {
        const originalMap = new Map(chunk.map(p => [String(p.codigo), p.descripcion || '']));

        const updates = normalizados
          .filter(n => n && n.codigo !== undefined && n.codigo !== null && originalMap.has(String(n.codigo)))
          .map(n => {
            const item = {
              codigo: String(n.codigo),
              nombre_normalizado: n.nombre_normalizado || null,
              marca: n.marca || 'Genérico',
              presentacion_cantidad: n.presentacion_cantidad ? Number(n.presentacion_cantidad) : null,
              presentacion_unidad: n.presentacion_unidad ? String(n.presentacion_unidad).toUpperCase() : null,
              tipo_empaque: n.tipo_empaque ? String(n.tipo_empaque).toUpperCase() : null,
              variedad_detalle: n.variedad_detalle || null,
              es_confuso: Number(n.es_confuso || 0),
              normalizado_en: getIsoLaPaz()
            };
            if (usesEstado) {
              item.estado_normalizacion = 'CORROBORADO_GEMINI';
            }
            return item;
          });

        if (updates.length > 0) {
          const { data: confirmed, error: errUpdate } = await client
            .from('productos')
            .upsert(updates, { onConflict: 'codigo' })
            .select('codigo');

          if (errUpdate) {
            console.error(`   ⚠️ Error en Supabase al guardar lote: ${errUpdate.message}`);
          } else {
            const guardados = confirmed ? confirmed.length : updates.length;
            totalActualizados += guardados;

            for (const item of updates) {
              const descOrig = originalMap.get(String(item.codigo)) || '';
              console.log(`   ✓ [${item.codigo}] ${descOrig} ➔ "${item.nombre_normalizado}" (Marca: ${item.marca || 'Genérico'})`);
            }
            console.log(`   💾 Guardado verificado: ${guardados} productos en Supabase.`);
          }
        }
      }

      if (onProgress) {
        onProgress({
          procesados: totalActualizados,
          total: colaFinal.length,
          porcentaje: Math.round((chunkCount / totalChunks) * 100)
        });
      }

      // Pausa respetuosa para evitar 429
      await new Promise(r => setTimeout(r, LIMITS.DELAY_BETWEEN_CALLS_MS || 4000));
    } catch (eChunk) {
      console.warn(`   ⚠️ Error en chunk ${chunkCount}: ${eChunk.message}`);
    }
  }

  const dur = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log('==================================================================');
  console.log(`🎉 [NORMALIZACIÓN PRIORITARIA COMPLETADA EN ${dur}s]`);
  console.log(`   Total normalizados y guardados: ${totalActualizados} / ${colaFinal.length}`);
  console.log('==================================================================');

  return {
    success: true,
    totalProcesados: totalActualizados,
    altaPrioridadProcesados: Math.min(totalActualizados, candidatosPrioritarios.length),
    durationSeconds: dur
  };
}

module.exports = { runPriorityNormalization };
