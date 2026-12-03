const { createClient } = require('@supabase/supabase-js');
const config = require('../config/env');
const ProductNormalizer = require('../services/ProductNormalizer');
const { callGeminiBatch } = require('./nightlyGeminiBatch');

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
 * Pipeline Híbrido en Dos Etapas (Heurística ➔ Gemini):
 * 1. Pasa las descripciones por el normalizador heurístico de reglas y marcas bolivianas (0 costo de IA).
 * 2. Si no detecta la marca por heurística, envía el remanente en lotes controlados a Gemini 3.1 Flash Lite.
 */
async function runHybridPipeline({ maxTotal = 500, onProgress = null } = {}) {
  const client = getSupabase();
  const apiKey = config.GEMINI_API_KEY;
  const startTime = Date.now();

  const log = (msg, data = {}) => {
    console.log(msg);
    if (onProgress) onProgress({ message: msg, ...data });
  };

  log('==================================================================');
  log(`🚀 [PIPELINE HÍBRIDO] NORMALIZACIÓN EN 2 FASES (HEURÍSTICA ➔ GEMINI)`);
  log(`   Límite de muestra: ${maxTotal} productos`);
  log(`   Hora: ${new Date().toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}`);
  log('==================================================================');

  // 1. Obtener productos con marca no detectada o genérica
  const { data: productos, error } = await client
    .from('productos')
    .select('codigo, descripcion, proveedor_id, marca, nombre_normalizado')
    .or('marca.is.null,marca.eq.Genérico / No detectada,nombre_normalizado.is.null')
    .limit(maxTotal);

  if (error) {
    throw new Error(`Error consultando productos en Supabase: ${error.message}`);
  }

  if (!productos || productos.length === 0) {
    log('✨ [Pipeline Híbrido] No hay productos pendientes por normalizar.');
    return {
      success: true,
      totalAnalizados: 0,
      resueltosPorHeuristica: 0,
      resueltosPorGemini: 0,
      duracionSegundos: '0.0'
    };
  }

  log(`📋 Productos extraídos para análisis: ${productos.length}`);

  // ----------------------------------------------------------------------
  // FASE 1: FILTRO HEURÍSTICO LOCAL (0 COSTO, ULTRA-RÁPIDO)
  // ----------------------------------------------------------------------
  log('🧹 [Fase 1/2] Aplicando reglas heurísticas y diccionario de marcas bolivianas...');
  const resueltosHeuristica = [];
  const pendientesParaGemini = [];

  for (const p of productos) {
    const norm = ProductNormalizer.normalizar(p.descripcion, p.proveedor_id);

    if (norm.marca && norm.marca !== 'Genérico / No detectada') {
      resueltosHeuristica.push({
        codigo: p.codigo,
        nombre_normalizado: norm.nombre_normalizado,
        marca: norm.marca,
        presentacion_cantidad: norm.presentacion_cantidad,
        presentacion_unidad: norm.presentacion_unidad,
        tipo_empaque: norm.tipo_empaque,
        variedad_detalle: norm.variedad_detalle,
        es_confuso: norm.es_confuso,
        normalizado_en: getIsoLaPaz()
      });
    } else {
      // Pasa a la siguiente fase
      pendientesParaGemini.push(p);
    }
  }

  // Guardar en Supabase los resueltos por heurística
  if (resueltosHeuristica.length > 0) {
    const CHUNK = 500;
    for (let i = 0; i < resueltosHeuristica.length; i += CHUNK) {
      const batch = resueltosHeuristica.slice(i, i + CHUNK);
      const { error: errHeur } = await client
        .from('productos')
        .upsert(batch, { onConflict: 'codigo' });

      if (errHeur) {
        console.warn('⚠️ Error guardando lote heurístico en Supabase:', errHeur.message);
      }
    }
    log(`   ✅ [Fase 1 Completada] ${resueltosHeuristica.length} productos normalizados con Heurística (0 tokens de IA).`);
  } else {
    log('   ℹ️ Ningún producto coincidió con el diccionario heurístico en esta muestra.');
  }

  // ----------------------------------------------------------------------
  // FASE 2: PROCESAMIENTO AVANZADO CON GEMINI (SOLO REMANENTES)
  // ----------------------------------------------------------------------
  let resueltosGeminiCount = 0;

  if (pendientesParaGemini.length > 0) {
    if (!apiKey) {
      log('⚠️ GEMINI_API_KEY no configurada. Se omitió la Fase 2.');
    } else {
      log(`\n🧠 [Fase 2/2] Enviando ${pendientesParaGemini.length} productos sin marca a Gemini 3.1 Flash Lite...`);
      const CHUNK_GEMINI = 20;
      const DELAY_MS = 3000;
      const totalLotes = Math.ceil(pendientesParaGemini.length / CHUNK_GEMINI);

      for (let i = 0; i < pendientesParaGemini.length; i += CHUNK_GEMINI) {
        const chunk = pendientesParaGemini.slice(i, i + CHUNK_GEMINI);
        const numLote = Math.floor(i / CHUNK_GEMINI) + 1;
        log(`   -> [Lote Gemini ${numLote}/${totalLotes}] Procesando ${chunk.length} artículos...`);

        try {
          const resultadoGemini = await callGeminiBatch(chunk, apiKey);

          if (Array.isArray(resultadoGemini) && resultadoGemini.length > 0) {
            const updatesGemini = resultadoGemini.map(item => ({
              codigo: item.codigo,
              nombre_normalizado: item.nombre_normalizado || null,
              marca: item.marca || 'Genérico',
              presentacion_cantidad: item.presentacion_cantidad ? Number(item.presentacion_cantidad) : null,
              presentacion_unidad: item.presentacion_unidad ? String(item.presentacion_unidad).toUpperCase() : null,
              tipo_empaque: item.tipo_empaque ? String(item.tipo_empaque).toUpperCase() : null,
              variedad_detalle: item.variedad_detalle || null,
              es_confuso: Number(item.es_confuso || 0),
              normalizado_en: getIsoLaPaz()
            })).filter(u => Boolean(u.codigo));

            const { error: errUpGem } = await client
              .from('productos')
              .upsert(updatesGemini, { onConflict: 'codigo' });

            if (!errUpGem) {
              resueltosGeminiCount += updatesGemini.length;
              log(`      ✓ ${updatesGemini.length} artículos actualizados en Supabase por Gemini.`);
            } else {
              console.warn(`      ⚠️ Error en Supabase:`, errUpGem.message);
            }
          }
        } catch (errLote) {
          console.error(`      ❌ Error en lote Gemini:`, errLote.message);
        }

        if (i + CHUNK_GEMINI < pendientesParaGemini.length) {
          await new Promise(r => setTimeout(r, DELAY_MS));
        }
      }
    }
  }

  const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);
  log('==================================================================');
  log(`🎉 [PIPELINE HÍBRIDO FINALIZADO EN ${durationSec}s]`);
  log(`   Total analizados           : ${productos.length}`);
  log(`   Resueltos por Heurística   : ${resueltosHeuristica.length} (0 tokens)`);
  log(`   Resueltos por Gemini AI    : ${resueltosGeminiCount}`);
  log(`   Total mejorados            : ${resueltosHeuristica.length + resueltosGeminiCount}`);
  log('==================================================================');

  return {
    success: true,
    totalAnalizados: productos.length,
    resueltosPorHeuristica: resueltosHeuristica.length,
    resueltosPorGemini: resueltosGeminiCount,
    totalMejorados: resueltosHeuristica.length + resueltosGeminiCount,
    duracionSegundos: durationSec
  };
}

module.exports = { runHybridPipeline };
