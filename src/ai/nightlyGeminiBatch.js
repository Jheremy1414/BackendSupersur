const { createClient } = require('@supabase/supabase-js');
const config = require('../config/env');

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

// ------------------------------------------------------------------------------
// POOL MULTI-KEY DE GEMINI Y GESTIÓN DE CUOTAS
// ------------------------------------------------------------------------------
const apiKeys = (config.GEMINI_API_KEYS && config.GEMINI_API_KEYS.length > 0)
  ? config.GEMINI_API_KEYS
  : (config.GEMINI_API_KEY ? [config.GEMINI_API_KEY] : []);

let currentKeyIndex = 0;
// Guarda la fecha La Paz (YYYY-MM-DD) en que se agotó cada clave, para rehabilitarla automáticamente al día siguiente.
const exhaustedKeysByDate = new Map();

function getLaPazDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(date);
}

function getActiveApiKey() {
  if (apiKeys.length === 0) return null;
  const today = getLaPazDateKey();
  // Buscar la siguiente clave que no esté marcada como agotada hoy
  for (let i = 0; i < apiKeys.length; i++) {
    const idx = (currentKeyIndex + i) % apiKeys.length;
    const key = apiKeys[idx];
    if (exhaustedKeysByDate.get(key) !== today) {
      currentKeyIndex = idx;
      return key;
    }
  }
  return null; // Todas agotadas por hoy
}

function markCurrentKeyExhausted() {
  const key = apiKeys[currentKeyIndex];
  if (key) {
    exhaustedKeysByDate.set(key, getLaPazDateKey());
    console.warn(`⚠️ [Cuota Diaria Agotada] Clave #${currentKeyIndex + 1} (${key.slice(0, 8)}...${key.slice(-4)}) agotó su cuota por hoy.`);
  }
  // Avanzar a la siguiente
  if (apiKeys.length > 0) {
    currentKeyIndex = (currentKeyIndex + 1) % apiKeys.length;
  }
}

let hasEstadoColumn = null;
async function checkHasEstadoColumn(client) {
  if (hasEstadoColumn !== null) return hasEstadoColumn;
  try {
    const { error } = await client.from('productos').select('estado_normalizacion').limit(1);
    hasEstadoColumn = !error;
  } catch (e) {
    hasEstadoColumn = false;
  }
  return hasEstadoColumn;
}

// ------------------------------------------------------------------------------
// PARÁMETROS DE MÁXIMO RENDIMIENTO (OPTIMIZADO PARA CATÁLOGO MASIVO)
// ------------------------------------------------------------------------------
const LIMITS = {
  CHUNK_SIZE: 35,               // 35 productos por lote: equilibrio perfecto en volumen y límite de salida (8K tokens)
  DELAY_BETWEEN_CALLS_MS: 4000, // 4 segundos de pausa: ~10-12 peticiones/min (muy seguro para el límite de 15 RPM)
  RETRY_ON_429_WAIT_MS: 30000,  // 30 segundos si la API pide pausa por RPM
  MAX_RETRIES_PER_CHUNK: 3,     // Intentos antes de considerar que la clave agotó su cuota del día
  PAGE_FETCH_SIZE: 1000         // Consulta paginada de 1.000 artículos pendientes desde Supabase
};

let resolvedModel = null;

/**
 * Selecciona el modelo más rápido y óptimo (gemini-3.1-flash-lite)
 */
async function getAvailableModel(apiKey) {
  if (resolvedModel) return resolvedModel;

  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`, {
      signal: AbortSignal.timeout(15000)
    });
    if (res.ok) {
      const data = await res.json();
      const models = (data.models || [])
        .filter(m => m.supportedGenerationMethods && m.supportedGenerationMethods.includes('generateContent'))
        .map(m => m.name.replace('models/', ''));

      const selected = models.find(m => m === 'gemini-3.1-flash-lite')
        || models.find(m => m === 'gemini-3.1-flash-lite-preview')
        || models.find(m => m === 'gemini-3.5-flash-lite')
        || models.find(m => m === 'gemini-3.8-flash')
        || models[0];

      if (selected) {
        resolvedModel = selected;
        console.log(`⚡ Modelo Ultra-Rápido activo: [${resolvedModel}]`);
        return resolvedModel;
      }
    }
  } catch (e) {
    console.warn('⚠️ Error detectando modelos:', e.message);
  }

  resolvedModel = 'gemini-3.1-flash-lite';
  return resolvedModel;
}

/**
 * Parser resiliente y transparente con auto-recuperación de arrays
 */
function safeParseJsonArray(rawText) {
  if (!rawText) return [];
  let clean = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();

  // Intento 1: Parseo directo
  try {
    const parsed = JSON.parse(clean);
    return Array.isArray(parsed) ? parsed : [];
  } catch (eDirect) {
    // Intento 2: Auto-reparar si se cortó en el último producto
    try {
      const lastBraceIndex = clean.lastIndexOf('}');
      if (lastBraceIndex !== -1) {
        const cutoffFragment = clean.slice(lastBraceIndex + 1).replace(/\r?\n/g, ' ').trim();
        const repaired = clean.slice(0, lastBraceIndex + 1) + '\n]';
        const parsed = JSON.parse(repaired);
        if (Array.isArray(parsed) && parsed.length > 0) {
          console.warn(`   ⚠️ [Corte detectado] La respuesta se interrumpió en: "${cutoffFragment || 'Fin abrupto'}"`);
          console.log(`   🛠️ [Auto-Recuperación] Estructura JSON reparada: rescatados ${parsed.length} productos íntegros.`);
          return parsed;
        }
      }
    } catch (eRepair) {
      console.error(`   ❌ [Corte Crítico] No se pudo auto-reparar el JSON: "${clean.slice(-80).replace(/\r?\n/g, ' ')}"`);
    }
  }

  return [];
}

/**
 * Llama a Gemini para normalizar un paquete de artículos
 */
async function callGeminiBatch(productsChunk, apiKey) {
  const model = await getAvailableModel(apiKey);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const listaTexto = productsChunk.map(p => {
    const entry = {
      codigo: String(p.codigo),
      descripcion: String(p.descripcion || '')
    };
    if (p.marca && p.marca !== 'Genérico / No detectada') {
      entry.sugerencia_marca = String(p.marca);
    }
    if (p.nombre_normalizado) {
      entry.sugerencia_nombre = String(p.nombre_normalizado);
    }
    return JSON.stringify(entry);
  }).join('\n');

  const systemInstruction = `Eres un catalogador experto de supermercado en Bolivia.
Recibes una lista de artículos (algunos con sugerencias previas del diccionario) y devuelves un array JSON puro corroborando o corrigiendo los datos estandarizados de cada uno:
Si la sugerencia del diccionario es acertada, valídala. Si tiene errores o falta precisión en marca, cantidad o empaque, corrígela.
Formato por item:
{
  "codigo": "Mismo código",
  "nombre_normalizado": "Nombre comercial claro en Title Case sin abreviaturas",
  "marca": "Marca real (ej. Pil, Arcor, Coca-Cola, Ariel, Fino) o Genérico",
  "presentacion_cantidad": número o null,
  "presentacion_unidad": "ML"|"GR"|"KG"|"LT"|"UND"|null,
  "tipo_empaque": "BOTELLA"|"BOLSA"|"LATA"|"CAJA"|"SACHET"|null,
  "variedad_detalle": sabor o variante o null,
  "es_confuso": 0
}
Devuelve ÚNICAMENTE el array JSON puro (sin bloques \`\`\`json).`;

  const payload = {
    contents: [
      {
        role: "user",
        parts: [
          { text: `${systemInstruction}\n\nARTÍCULOS A NORMALIZAR:\n${listaTexto}` }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 8192,
      responseMimeType: "application/json"
    }
  };

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(60000)
  });

  if (response.status === 503) {
    const err = new Error('TEMPORARY_HIGH_DEMAND_503');
    err.status = 503;
    throw err;
  }

  if (response.status === 429) {
    const errBody = await response.text();
    const isDaily = /quota|exhausted|daily|limit exceeded/i.test(errBody);
    const err = new Error(`RESOURCE_EXHAUSTED_429: ${errBody.slice(0, 150)}`);
    err.status = 429;
    err.isDaily = isDaily;
    throw err;
  }

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Gemini API Error (${response.status}): ${errText.slice(0, 200)}`);
  }

  const data = await response.json();
  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
  return safeParseJsonArray(rawText);
}

/**
 * Tarea masiva continua: Procesa hasta agotar la cuota de tokens del día o completar el 100% del catálogo
 */
async function runNightlyGeminiBatch(options = null) {
  const isObj = options && typeof options === 'object';
  const maxProductosCustom = isObj ? options.maxProductos : options;
  const onProgress = isObj ? options.onProgress : null;

  const client = getSupabase();
  const targetTotal = (maxProductosCustom !== null && maxProductosCustom !== undefined && Number(maxProductosCustom) > 0)
    ? Number(maxProductosCustom)
    : (Number(config.GEMINI_BATCH_SIZE) > 0 ? Number(config.GEMINI_BATCH_SIZE) : Infinity);

  if (apiKeys.length === 0) {
    console.warn('[Gemini Batch] ⚠️ Ninguna GEMINI_API_KEY configurada en .env.');
    if (onProgress) onProgress({ percent: 100, message: 'No hay GEMINI_API_KEY configurada en .env' });
    return { success: false, reason: 'no_api_key' };
  }

  const startTime = Date.now();
  console.log('==================================================================');
  console.log('⚡ [GEMINI MULTI-KEY BATCH] NORMALIZACIÓN HASTA AGOTAR CUOTA DIARIA');
  console.log(`   Claves disponibles en Pool : ${apiKeys.length}`);
  console.log(`   Lote por petición          : ${LIMITS.CHUNK_SIZE} artículos`);
  console.log(`   Pausa entre peticiones     : ${LIMITS.DELAY_BETWEEN_CALLS_MS / 1000}s (~12 RPM)`);
  console.log(`   Objetivo de sesión         : ${targetTotal === Infinity ? 'Todo el remanente (hasta agotar cuota día)' : `${targetTotal} productos`}`);
  console.log(`   Hora La Paz                : ${new Date().toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}`);
  console.log('==================================================================');

  // 0. Pre-paso Heurístico Ultra-Rápido (Gratis, local, resuelve miles de productos en segundos)
  const ProductNormalizer = require('../services/ProductNormalizer');
  try {
    console.log('🧹 [Paso Previo] Ejecutando filtro heurístico local (0 costo de IA)...');
    await ProductNormalizer.ejecutarHeuristicaCompleta({ enviarNoDetectadosAGemini: false });
  } catch (errNorm) {
    console.warn('⚠️ [ProductNormalizer Pre-pass] Continuo con Gemini:', errNorm.message);
  }

  let actualizadosTotales = 0;
  let peticionesTotales = 0;
  let finPorCuota = false;

  const usesEstado = await checkHasEstadoColumn(client);
  // Priorizar productos aún sin heurística (PENDIENTE/NULL) antes de corroborar HEURISTICA.
  const stages = usesEstado
    ? [
        { label: 'PENDIENTE', filter: (q) => q.or('estado_normalizacion.is.null,estado_normalizacion.eq.PENDIENTE') },
        { label: 'HEURISTICA', filter: (q) => q.eq('estado_normalizacion', 'HEURISTICA') }
      ]
    : [
        { label: 'SIN_NORMALIZAR', filter: (q) => q.is('normalizado_en', null) }
      ];

  for (const stage of stages) {
    if (actualizadosTotales >= targetTotal || finPorCuota) break;

    let lastCodigo = null;
    while (actualizadosTotales < targetTotal && !finPorCuota) {
      const cupoRestante = targetTotal === Infinity ? LIMITS.PAGE_FETCH_SIZE : Math.min(LIMITS.PAGE_FETCH_SIZE, targetTotal - actualizadosTotales);
      if (cupoRestante <= 0) break;

      let pendQuery = client
        .from('productos')
        .select('codigo, descripcion, marca, nombre_normalizado')
        .order('codigo', { ascending: true })
        .limit(cupoRestante);

      pendQuery = stage.filter(pendQuery);
      if (lastCodigo !== null) {
        pendQuery = pendQuery.gt('codigo', lastCodigo);
      }

      const { data: pendientes, error } = await pendQuery;

      if (error) {
        console.error(`❌ Error consultando Supabase (${stage.label}): ${error.message}`);
        break;
      }

      if (!pendientes || pendientes.length === 0) {
        console.log(`✨ [Gemini Batch] Etapa [${stage.label}] completada.`);
        break;
      }

      lastCodigo = pendientes[pendientes.length - 1].codigo;
      console.log(`\n📦 [Nueva Página - ${stage.label}] ${pendientes.length} artículos extraídos para procesar con IA.`);

      // Dividir la página en chunks de CHUNK_SIZE (35)
      for (let i = 0; i < pendientes.length; i += LIMITS.CHUNK_SIZE) {
        if (actualizadosTotales >= targetTotal) break;

        const chunk = pendientes.slice(i, i + LIMITS.CHUNK_SIZE);
        let normalizados = null;
        let reintentosChunk = 0;

        while (!normalizados && reintentosChunk < LIMITS.MAX_RETRIES_PER_CHUNK) {
          const activeKey = getActiveApiKey();
          if (!activeKey) {
            console.warn('\n🛑 [FIN DE CUOTA] Todas las claves de Gemini en el pool agotaron su cuota del día.');
            finPorCuota = true;
            break;
          }

          try {
            peticionesTotales++;
            normalizados = await callGeminiBatch(chunk, activeKey);
          } catch (errCall) {
            if (errCall.status === 503) {
              reintentosChunk++;
              console.warn(`   ⏳ Gemini en alta demanda temporal (503). Reintentando en 10s (intento ${reintentosChunk}/${LIMITS.MAX_RETRIES_PER_CHUNK})...`);
              await new Promise(r => setTimeout(r, 10000));
            } else if (errCall.status === 429) {
              reintentosChunk++;
              if (errCall.isDaily || reintentosChunk >= LIMITS.MAX_RETRIES_PER_CHUNK) {
                console.warn(`   ⚠️ Cuota diaria alcanzada para clave activa. Rotando a siguiente clave...`);
                markCurrentKeyExhausted();
              } else {
                console.warn(`   ⏳ Rate limit temporal (15 RPM). Pausando ${LIMITS.RETRY_ON_429_WAIT_MS / 1000}s (intento ${reintentosChunk}/${LIMITS.MAX_RETRIES_PER_CHUNK})...`);
                await new Promise(r => setTimeout(r, LIMITS.RETRY_ON_429_WAIT_MS));
              }
            } else {
              console.error(`   ❌ Error en lote Gemini: ${errCall.message}`);
              break; // Error no recuperable en este lote
            }
          }
        }

        if (finPorCuota) break;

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
            const { error: errUpdate } = await client
              .from('productos')
              .upsert(updates, { onConflict: 'codigo' });

            if (errUpdate) {
              console.warn(`   ⚠️ Error guardando en Supabase: ${errUpdate.message}`);
            } else {
              actualizadosTotales += updates.length;
              console.log(`   ✓ Lote guardado: +${updates.length} productos | Acumulado sesión: ${actualizadosTotales} (Petición #${peticionesTotales})`);
              if (onProgress) {
                const pct = targetTotal && targetTotal !== Infinity
                  ? Math.min(99, Math.round((actualizadosTotales / targetTotal) * 100))
                  : Math.min(95, peticionesTotales * 4);
                onProgress({
                  percent: pct,
                  message: `Gemini verificó +${updates.length} productos (${actualizadosTotales} acumulados)...`
                });
              }
            }
          }
        }

        // Pausa obligatoria de 4s para respetar 15 RPM
        await new Promise(r => setTimeout(r, LIMITS.DELAY_BETWEEN_CALLS_MS));
      }

      if (pendientes.length < cupoRestante) {
        break;
      }
    }
  }

  const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log('==================================================================');
  console.log(`🎉 [SESIÓN FINALIZADA EN ${durationSec}s]`);
  console.log(`   Artículos normalizados guardados : ${actualizadosTotales}`);
  console.log(`   Peticiones realizadas            : ${peticionesTotales}`);
  console.log(`   Motivo de finalización           : ${finPorCuota ? 'Cuota diaria de tokens agotada (continuará mañana)' : 'Objetivo completado'}`);
  console.log('==================================================================');

  return {
    success: true,
    totalProcesados: actualizadosTotales,
    peticionesTotales,
    motivo: finPorCuota ? 'cuota_diaria_agotada' : 'completado',
    durationSeconds: durationSec
  };
}

module.exports = {
  runNightlyGeminiBatch,
  callGeminiBatch,
  getActiveApiKey,
  markCurrentKeyExhausted,
  LIMITS
};
