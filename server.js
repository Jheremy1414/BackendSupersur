const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const config = require('./src/config/env');
const erpGateway = require('./src/erp/ErpGateway');
const { runSync, runFastPriceSync, getSupabaseClient } = require('./src/sync/syncService');
const { runNightlyGeminiBatch } = require('./src/ai/nightlyGeminiBatch');
const remoteControlService = require('./src/sync/remoteControlService');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Helpers para formato de hora explícita en Bolivia (UTC-4)
function getIsoLaPaz(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false
  }).formatToParts(date).reduce((a, b) => ({ ...a, [b.type]: b.value }), {});
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}-04:00`;
}

function getHoraLegibleLaPaz(date = new Date()) {
  return date.toLocaleString('es-BO', {
    timeZone: 'America/La_Paz',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: true
  });
}

// Estado en memoria
let isSyncRunning = false;
let isAiBatchRunning = false;
let lastSyncStatus = null;
let lastAiBatchStatus = null;
let currentIntervalMinutes = config.SYNC_INTERVAL_MINUTES || 30;
let currentFastPriceMinutes = Number(config.FAST_PRICE_SYNC_MINUTES ?? 3);
let currentActivityDays = Math.max(30, Number(config.SYNC_ACTIVITY_DAYS || 540));
let currentSoloDisponibles = true;
let dynamicTimer = null;
let fastPriceTimer = null;

function restartFastPriceTimer(newMinutes = currentFastPriceMinutes) {
  if (fastPriceTimer) {
    clearInterval(fastPriceTimer);
    fastPriceTimer = null;
  }
  const fastMins = Math.max(0, Number(newMinutes) || 0);
  currentFastPriceMinutes = fastMins;
  if (fastMins <= 0) {
    console.log('⚡ [FastPriceSync] Revisión rápida de precios (vtrmp) pausada (0m).');
    return;
  }

  fastPriceTimer = setInterval(async () => {
    if (isSyncRunning || !erpGateway.isOnline()) return;
    isSyncRunning = true;
    try {
      const res = await runFastPriceSync();
      await remoteControlService.reportFastPriceSync(res);
      if (res && res.updated > 0) {
        console.log(`⚡ [FastPriceSync] ${res.updated} cambio(s) de precio sincronizado(s) desde vtrmp.`);
      }
    } catch (err) {
      console.warn('⚠️ [FastPriceSync] Error:', err.message);
    } finally {
      isSyncRunning = false;
    }
  }, fastMins * 60 * 1000);

  console.log(`⚡ [FastPriceSync] Revisión rápida de precios (vtrmp) cada ${fastMins} minutos.`);
}

function restartSyncTimer(minutes) {
  if (dynamicTimer) {
    clearInterval(dynamicTimer);
  }

  currentIntervalMinutes = Math.max(1, Number(minutes) || 30);
  const intervalMs = currentIntervalMinutes * 60 * 1000;

  dynamicTimer = setInterval(async () => {
    if (isSyncRunning) return;
    isSyncRunning = true;
    try {
      lastSyncStatus = {
        timestamp: getIsoLaPaz(),
        hora_la_paz: getHoraLegibleLaPaz(),
        success: true,
        result: await runSync({ activityDays: currentActivityDays, soloDisponibles: currentSoloDisponibles })
      };
    } catch (err) {
      lastSyncStatus = {
        timestamp: getIsoLaPaz(),
        hora_la_paz: getHoraLegibleLaPaz(),
        success: false,
        error: err.message
      };
    } finally {
      isSyncRunning = false;
    }
  }, intervalMs);

  console.log(`⏱️ [Temporizador] Sincronización continua cada ${currentIntervalMinutes} minutos.`);
}

// ==============================================================================
// 🖥️ PANEL DE CONTROL WEB INTERACTIVO (GET /)
// ==============================================================================
app.get('/', (req, res) => {
  res.send(`
<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <title>SuperSury Sync & AI Panel</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    :root {
      --bg: #0f172a;
      --card: #1e293b;
      --text: #f8fafc;
      --muted: #94a3b8;
      --primary: #3b82f6;
      --success: #10b981;
      --warning: #f59e0b;
      --border: #334155;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      margin: 0;
      padding: 24px;
    }
    .container {
      max-width: 800px;
      margin: 0 auto;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--border);
      padding-bottom: 16px;
      margin-bottom: 24px;
    }
    h1 { margin: 0; font-size: 24px; }
    .badge {
      padding: 6px 12px;
      border-radius: 9999px;
      font-size: 13px;
      font-weight: 600;
    }
    .badge-ok { background: rgba(16, 185, 129, 0.2); color: var(--success); }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 20px;
      margin-bottom: 20px;
    }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    .btn {
      background: var(--primary);
      color: white;
      border: none;
      padding: 12px 20px;
      border-radius: 8px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      transition: opacity 0.2s;
    }
    .btn:hover { opacity: 0.9; }
    .btn-purple { background: #8b5cf6; }
    .input {
      background: #0f172a;
      border: 1px solid var(--border);
      color: white;
      padding: 10px 14px;
      border-radius: 8px;
      width: 100px;
    }
    pre {
      background: #020617;
      padding: 16px;
      border-radius: 8px;
      overflow-x: auto;
      font-size: 13px;
      color: #38bdf8;
      max-height: 250px;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div>
        <h1>🚀 SuperSury Sync & AI Panel</h1>
        <small style="color:var(--muted)">Sincronizador ERP & Normalización Masiva Gemini</small>
      </div>
      <span class="badge badge-ok" id="erp-status">Cargando ERP...</span>
    </div>

    <div class="grid">
      <!-- 1. Sincronización ERP Diferencial -->
      <div class="card">
        <h3>⚡ Sincronización ERP Diferencial</h3>
        <p style="color:var(--muted); font-size: 14px;">Compara con el catálogo en la nube y solo sube artículos con discrepancias reales (precios, stock o nuevos).</p>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn" onclick="triggerSync(false)">⚡ Sincronizar Discrepancias</button>
          <button class="btn" style="background:#475569" onclick="triggerSync(true)" title="Fuerza subida de todo el catálogo">🔄 Forzar 100%</button>
        </div>
      </div>

      <!-- 2. Corrección Heurística Exhaustiva -->
      <div class="card">
        <h3>🧹 Corrección Heurística (100% Catálogo)</h3>
        <p style="color:var(--muted); font-size: 14px;">Recorre toda la base de datos (sin tope de 500) con verificación de guardado.</p>
        <div style="display:flex; gap:8px; align-items:center; margin-bottom:12px;">
          <label style="font-size:13px; color:var(--muted); cursor:pointer;">
            <input type="checkbox" id="check-con-gemini"> Enviar no detectados a Gemini en lote
          </label>
        </div>
        <button class="btn" style="background:#059669" onclick="triggerHeuristicsAll()">🧹 Ejecutar Heurística a Todo</button>
      </div>

      <!-- 3. Normalización con Gemini (Multi-Key y Cuota Diaria) -->
      <div class="card">
        <h3>🧠 Normalización con Gemini (Multi-Key)</h3>
        <p style="color:var(--muted); font-size: 14px;">Procesa en bloques de 35 productos hasta completar el catálogo o agotar la cuota diaria de la IA.</p>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn btn-purple" onclick="triggerFullGeminiBatch()">🚀 Normalizar hasta agotar cuota día</button>
          <button class="btn" style="background:#475569" onclick="triggerPriorityGemini()">🎯 Solo Prioritarios (350)</button>
        </div>
      </div>

      <!-- 4. Frecuencia Dinámica -->
      <div class="card">
        <h3>⏱️ Sincronización Periódica</h3>
        <p style="color:var(--muted); font-size: 14px;">Frecuencia automática en segundo plano (por defecto 30 minutos):</p>
        <div style="display:flex; gap: 8px; align-items:center;">
          <input type="number" id="interval-input" class="input" min="1" max="1440" value="${currentIntervalMinutes}" style="max-width:100px;">
          <span>min</span>
          <button class="btn" onclick="saveInterval()" style="padding: 10px 14px;">Guardar</button>
        </div>
      </div>
    </div>

    <!-- Consola de Estado en Vivo -->
    <div class="card">
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <h3 style="margin:0">📟 Registro y Estado del Sistema</h3>
        <button onclick="loadConfig()" style="background:transparent; border:none; color:var(--primary); cursor:pointer">🔄 Refrescar</button>
      </div>
      <pre id="log-output">Cargando estado...</pre>
    </div>
  </div>

  <script>
    async function loadConfig() {
      try {
        const res = await fetch('/api/status');
        const data = await res.json();
        document.getElementById('erp-status').innerText = 'ERP: [' + (data.erp_driver || 'NONE').toUpperCase() + ']';
        document.getElementById('interval-input').value = data.intervalo_minutos_actual;
        document.getElementById('log-output').innerText = JSON.stringify(data, null, 2);
      } catch (e) {
        document.getElementById('log-output').innerText = 'Error conectando con el worker: ' + e.message;
      }
    }

    async function triggerSync(force = false) {
      document.getElementById('log-output').innerText = force 
        ? 'Iniciando sincronización completa del 100% del catálogo (Modo Forzado)...'
        : 'Iniciando sincronización inteligente diferencial (comparando discrepancias con ERP)...';
      try {
        const res = await fetch('/api/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ force })
        });
        const data = await res.json();
        document.getElementById('log-output').innerText = JSON.stringify(data, null, 2);
      } catch (e) {
        document.getElementById('log-output').innerText = 'Error: ' + e.message;
      }
    }

    async function triggerHeuristicsAll() {
      const conGemini = document.getElementById('check-con-gemini').checked;
      document.getElementById('log-output').innerText = 'Ejecutando corrección heurística sobre TODO el catálogo de Supabase...' + (conGemini ? ' (con pase a Gemini en lote)' : '');
      try {
        const res = await fetch('/api/ai/heuristic-all', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ con_gemini: conGemini })
        });
        const data = await res.json();
        document.getElementById('log-output').innerText = JSON.stringify(data, null, 2);
      } catch (e) {
        document.getElementById('log-output').innerText = 'Error: ' + e.message;
      }
    }

    async function triggerFullGeminiBatch() {
      document.getElementById('log-output').innerText = 'Iniciando proceso continuo con Gemini Flash Lite (procesará de forma continua hasta agotar la cuota de tokens del día o terminar el catálogo)...';
      try {
        const res = await fetch('/api/ai/gemini-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ max: 0 })
        });
        const data = await res.json();
        document.getElementById('log-output').innerText = JSON.stringify(data, null, 2);
      } catch (e) {
        document.getElementById('log-output').innerText = 'Error: ' + e.message;
      }
    }

    async function triggerPriorityGemini() {
      document.getElementById('log-output').innerText = 'Iniciando normalización de alta prioridad con Gemini Flash Lite (sala, ventas y no detectados)...';
      try {
        const res = await fetch('/api/ai/priority-normalize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ max: 350 })
        });
        const data = await res.json();
        document.getElementById('log-output').innerText = JSON.stringify(data, null, 2);
      } catch (e) {
        document.getElementById('log-output').innerText = 'Error: ' + e.message;
      }
    }

    async function saveInterval() {
      const val = document.getElementById('interval-input').value;
      try {
        const res = await fetch('/api/config/interval', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ minutos: Number(val) })
        });
        const data = await res.json();
        alert(data.mensaje);
        loadConfig();
      } catch (e) {
        alert('Error: ' + e.message);
      }
    }

    loadConfig();
  </script>
</body>
</html>
  `);
});

// ==============================================================================
// RUTAS DE LA API (Soportan POST y GET para flexibilidad)
// ==============================================================================

// Estado del Worker y Métricas de Catálogo
app.get(['/api/status', '/api/config', '/status', '/config'], async (req, res) => {
  let productosTotal = null;
  let productosDisponibles = null;
  let productosPendientes = null;

  try {
    const sb = getSupabaseClient();
    const { error: chkErr } = await sb.from('productos').select('estado_normalizacion').limit(1);
    const usesEstado = !chkErr;

    const [totRes, dispRes, pendRes] = await Promise.all([
      sb.from('productos').select('*', { count: 'exact', head: true }),
      sb.from('productos').select('*', { count: 'exact', head: true }).eq('disponible_cliente', true),
      usesEstado
        ? sb.from('productos').select('*', { count: 'exact', head: true }).or('estado_normalizacion.is.null,estado_normalizacion.neq.CORROBORADO_GEMINI')
        : sb.from('productos').select('*', { count: 'exact', head: true }).is('normalizado_en', null)
    ]);
    productosTotal = totRes ? totRes.count : null;
    productosDisponibles = dispRes ? dispRes.count : null;
    productosPendientes = pendRes ? pendRes.count : null;
  } catch (e) {
    console.warn('⚠️ [Status] Error consultando métricas de Supabase:', e.message);
  }

  res.json({
    status: 'ok',
    service: 'SuperSury ERP Sync & AI Worker (Informix)',
    zona_horaria: config.TIMEZONE || 'America/La_Paz',
    hora_local_la_paz: getHoraLegibleLaPaz(),
    erp_online: erpGateway.isOnline(),
    erp_driver: erpGateway.getActiveDriver(),
    intervalo_minutos_actual: currentIntervalMinutes,
    fast_price_sync_minutos: currentFastPriceMinutes,
    sync_activity_days: currentActivityDays,
    solo_disponibles_sync: currentSoloDisponibles,
    sincronizacion_en_curso: isSyncRunning,
    ultima_sincronizacion_erp: lastSyncStatus,
    cron_nocturno_ai: config.NIGHTLY_AI_CRON,
    ai_batch_en_curso: isAiBatchRunning,
    ultimo_proceso_ai: lastAiBatchStatus,
    supabase: {
      productos_totales: productosTotal,
      productos_disponibles_cliente: productosDisponibles,
      productos_pendientes_normalizar: productosPendientes
    },
    gemini_keys_configuradas: (config.GEMINI_API_KEYS || []).length,
    timestamp: getIsoLaPaz()
  });
});

// Modificar Intervalo Dinámico (ej. cada 30 minutos)
app.post(['/api/config/interval', '/config/interval'], async (req, res) => {
  const { minutos, intervalMinutes } = req.body;
  const nuevoIntervalo = Number(minutos || intervalMinutes);

  if (!nuevoIntervalo || isNaN(nuevoIntervalo) || nuevoIntervalo < 1) {
    return res.status(400).json({ error: 'Debes enviar un número de minutos válido (ej. { "minutos": 30 })' });
  }

  restartSyncTimer(nuevoIntervalo);
  await remoteControlService.updateInterval(currentIntervalMinutes);
  res.json({
    mensaje: `Frecuencia de sincronización actualizada con éxito.`,
    nuevo_intervalo_minutos: currentIntervalMinutes
  });
});

// 1. Sincronización ERP -> Supabase (Diferencial con detección de discrepancias)
app.all(['/api/sync', '/sync'], async (req, res) => {
  if (isSyncRunning) {
    return res.status(409).json({ error: 'Ya hay una sincronización en curso. Por favor espera a que termine.' });
  }

  const force = req.body?.force === true || req.query?.force === 'true';

  isSyncRunning = true;
  try {
    const result = await runSync({ force, activityDays: currentActivityDays, soloDisponibles: currentSoloDisponibles });
    lastSyncStatus = { timestamp: getIsoLaPaz(), hora_la_paz: getHoraLegibleLaPaz(), success: true, result };
    res.json({ mensaje: 'Sincronización completada exitosamente', ...result });
  } catch (err) {
    lastSyncStatus = { timestamp: getIsoLaPaz(), hora_la_paz: getHoraLegibleLaPaz(), success: false, error: err.message };
    res.status(500).json({ error: 'Error durante la sincronización', detalles: err.message });
  } finally {
    isSyncRunning = false;
  }
});

// 1.1 Sincronización Rápida de Precios (vtrmp)
app.all(['/api/sync/prices', '/sync/prices'], async (req, res) => {
  if (isSyncRunning) {
    return res.status(409).json({ error: 'Ya hay una sincronización en curso. Por favor espera a que termine.' });
  }
  isSyncRunning = true;
  try {
    const result = await runFastPriceSync();
    res.json({ mensaje: 'Sincronización rápida de precios completada', ...result });
  } catch (err) {
    res.status(500).json({ error: 'Error en sincronización rápida de precios', detalles: err.message });
  } finally {
    isSyncRunning = false;
  }
});

// 2. Corrección Heurística Exhaustiva a TODO el catálogo (paginada sin tope de 500)
const ProductNormalizer = require('./src/services/ProductNormalizer');

app.all(['/api/ai/heuristic-all', '/api/ai/heuristic-normalize', '/heuristic-all', '/heuristic-normalize'], async (req, res) => {
  if (isAiBatchRunning) {
    return res.status(409).json({ error: 'Ya hay un proceso de enriquecimiento en curso.' });
  }

  const conGemini = req.body?.con_gemini === true || req.query?.con_gemini === 'true';
  const maxGemini = Number(req.body?.max_gemini || req.query?.max_gemini || 300);

  isAiBatchRunning = true;
  try {
    const result = await ProductNormalizer.ejecutarHeuristicaCompleta({
      enviarNoDetectadosAGemini: conGemini,
      maxGemini
    });
    lastAiBatchStatus = { timestamp: getIsoLaPaz(), hora_la_paz: getHoraLegibleLaPaz(), success: true, result };
    res.json({ mensaje: 'Corrección heurística exhaustiva completada', ...result });
  } catch (err) {
    lastAiBatchStatus = { timestamp: getIsoLaPaz(), hora_la_paz: getHoraLegibleLaPaz(), success: false, error: err.message };
    res.status(500).json({ error: 'Error en corrección heurística', detalles: err.message });
  } finally {
    isAiBatchRunning = false;
  }
});

// 3. Normalización Prioritaria con Gemini (sala, ventas y no detectados)
const { runPriorityNormalization } = require('./src/ai/priorityNormalizationService');

app.all(['/api/ai/priority-normalize', '/priority-normalize'], async (req, res) => {
  if (isAiBatchRunning) {
    return res.status(409).json({ error: 'Ya hay un proceso de normalización en curso.' });
  }

  const max = Number(req.body?.max || req.query?.max || 350);
  isAiBatchRunning = true;
  try {
    const result = await runPriorityNormalization({ maxTotal: max });
    lastAiBatchStatus = { timestamp: getIsoLaPaz(), hora_la_paz: getHoraLegibleLaPaz(), success: true, result };
    res.json({ mensaje: 'Normalización prioritaria completada', ...result });
  } catch (err) {
    lastAiBatchStatus = { timestamp: getIsoLaPaz(), hora_la_paz: getHoraLegibleLaPaz(), success: false, error: err.message };
    res.status(500).json({ error: 'Error en normalización prioritaria', detalles: err.message });
  } finally {
    isAiBatchRunning = false;
  }
});

// 4. Normalización Masiva Continua con Gemini (Hasta agotar cuota diaria de la IA)
app.all(['/api/ai/gemini-batch', '/api/ai/run-daily-quota', '/gemini-batch'], async (req, res) => {
  if (isAiBatchRunning) {
    return res.status(409).json({ error: 'Ya hay un proceso de IA en curso.' });
  }

  const max = req.body?.max !== undefined ? Number(req.body.max) : (req.query?.max !== undefined ? Number(req.query.max) : null);
  isAiBatchRunning = true;
  try {
    const result = await runNightlyGeminiBatch(max);
    lastAiBatchStatus = { timestamp: getIsoLaPaz(), hora_la_paz: getHoraLegibleLaPaz(), success: true, result };
    res.json({ mensaje: 'Proceso de Gemini ejecutado', ...result });
  } catch (err) {
    lastAiBatchStatus = { timestamp: getIsoLaPaz(), hora_la_paz: getHoraLegibleLaPaz(), success: false, error: err.message };
    res.status(500).json({ error: 'Error en proceso Gemini', detalles: err.message });
  } finally {
    isAiBatchRunning = false;
  }
});

// ==============================================================================
// INICIALIZACIÓN Y CRON NOCTURNO
// ==============================================================================
const start = async () => {
  console.log('==================================================================');
  console.log('🚀 [SUPERSURY SYNC & AI WORKER] INICIANDO...');
  console.log(`   Puerto: ${config.PORT}`);
  console.log(`   Zona Horaria: ${config.TIMEZONE || 'America/La_Paz'}`);
  console.log(`   Hora actual: ${new Date().toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}`);
  console.log('==================================================================');

  await erpGateway.init();
  restartSyncTimer(currentIntervalMinutes);
  restartFastPriceTimer();

  // Iniciar servicio de Control Remoto y Heartbeat en la nube (Supabase)
  remoteControlService.start({
    getIsSyncRunning: () => isSyncRunning,
    setIsSyncRunning: (val) => { isSyncRunning = val; },
    getIsAiRunning: () => isAiBatchRunning,
    setIsAiRunning: (val) => { isAiBatchRunning = val; },
    getLastSyncStatus: () => lastSyncStatus,
    setLastSyncStatus: (val) => { lastSyncStatus = val; },
    getCurrentInterval: () => currentIntervalMinutes,
    onIntervalChange: (mins) => restartSyncTimer(mins),
    getFastPriceInterval: () => currentFastPriceMinutes,
    onFastPriceIntervalChange: (mins) => restartFastPriceTimer(mins),
    getSyncActivityDays: () => currentActivityDays,
    getSoloDisponibles: () => currentSoloDisponibles,
    onSyncConfigChange: ({ activityDays, soloDisponibles }) => {
      if (activityDays !== undefined && !isNaN(activityDays) && activityDays >= 30) {
        currentActivityDays = Math.round(activityDays);
      }
      if (soloDisponibles !== undefined) {
        currentSoloDisponibles = Boolean(soloDisponibles);
      }
    },
    runSyncFn: (opts = {}) => runSync({
      activityDays: currentActivityDays,
      soloDisponibles: currentSoloDisponibles,
      ...opts
    }),
    runPriceSyncFn: () => runFastPriceSync(),
    runPriorityFn: (opts = {}) => runPriorityNormalization(opts),
    runHeuristicFn: (opts = {}) => ProductNormalizer.ejecutarHeuristicaCompleta({ enviarNoDetectadosAGemini: false, ...opts }),
    runGeminiFn: (opts = {}) => runNightlyGeminiBatch(opts)
  });

  // Proceso Nocturno Automático (Hora de La Paz):
  // Paso 1: Heurística Completa sobre todo el catálogo (0 costo)
  // Paso 2: Normalización Masiva con Gemini hasta agotar la cuota de tokens del día
  cron.schedule(config.NIGHTLY_AI_CRON, async () => {
    if (isAiBatchRunning) return;
    console.log(`\n🌙 [PROCESO NOCTURNO] Disparando enriquecimiento nocturno (${config.NIGHTLY_AI_CRON}) - Hora La Paz: ${getHoraLegibleLaPaz()}...`);
    isAiBatchRunning = true;
    try {
      console.log('🌙 [Nocturno Paso 1/2] Ejecutando Heurística Completa (0 costo de tokens)...');
      const resHeur = await ProductNormalizer.ejecutarHeuristicaCompleta({ enviarNoDetectadosAGemini: false });

      console.log('🌙 [Nocturno Paso 2/2] Ejecutando Normalización Continua con Gemini (hasta agotar cuota diaria de la IA)...');
      const resGemini = await runNightlyGeminiBatch(config.GEMINI_BATCH_SIZE || 0);

      lastAiBatchStatus = {
        timestamp: getIsoLaPaz(),
        hora_la_paz: getHoraLegibleLaPaz(),
        success: true,
        result: {
          heuristica: resHeur,
          gemini: resGemini
        }
      };
      console.log('🎉 [PROCESO NOCTURNO COMPLETADO]');
    } catch (err) {
      console.error('❌ [PROCESO NOCTURNO] Error:', err.message);
      lastAiBatchStatus = {
        timestamp: getIsoLaPaz(),
        hora_la_paz: getHoraLegibleLaPaz(),
        success: false,
        error: err.message
      };
    } finally {
      isAiBatchRunning = false;
    }
  }, {
    scheduled: true,
    timezone: config.TIMEZONE || 'America/La_Paz'
  });

  const server = app.listen(config.PORT, () => {
    console.log(`✅ [WORKER SUPERSURY LISTO] Abre en tu navegador: http://localhost:${config.PORT}`);
    console.log(`   -> Sincronizar ERP (código, barras, desc, precio) : POST /api/sync`);
    console.log(`   -> Frecuencia periódica (minutos)                 : POST /api/config/interval`);
    console.log(`   -> Heurística exhaustiva (100% catálogo)           : POST /api/ai/heuristic-all`);
    console.log(`   -> Normalización prioritaria con Gemini            : POST /api/ai/priority-normalize`);
    console.log(`   -> Estado y métricas del catálogo                 : GET /api/status`);
  });

  server.on('error', (err) => {
    console.error(`❌ Error en servidor HTTP (puerto ${config.PORT}):`, err.message);
    process.exit(1);
  });
};

process.on('unhandledRejection', (reason) => {
  console.error('⚠️ [UnhandledRejection]:', reason);
});

start().catch(err => {
  console.error('❌ Error fatal al iniciar:', err);
  process.exit(1);
});

