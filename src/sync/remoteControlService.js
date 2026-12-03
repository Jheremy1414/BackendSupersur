const { createClient } = require('@supabase/supabase-js');
const config = require('../config/env');
const erpGateway = require('../erp/ErpGateway');

class RemoteControlService {
  constructor() {
    this.supabase = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false }
    });
    this.timer = null;
    this.isActive = false;
    this.isPolling = false;
    this.tableWarned = false;
    this.isProcessingCommand = false;
    this.hasCustomColumns = null; // Detecta si existen columnas progreso_porcentaje, etc.
    this.hasV2Columns = null;     // Detecta columnas fast_price_interval_minutes, sync_activity_days, etc.
    this.lastKnownSyncStatus = null;
    this.lastKnownPriceSync = null;
    this.lastErpRetryMs = 0;
  }

  start({
    getIsSyncRunning,
    setIsSyncRunning,
    getIsAiRunning,
    setIsAiRunning,
    getLastSyncStatus,
    setLastSyncStatus,
    getCurrentInterval,
    onIntervalChange,
    getFastPriceInterval = () => Number(config.FAST_PRICE_SYNC_MINUTES || 3),
    onFastPriceIntervalChange = null,
    getSyncActivityDays = () => Number(config.SYNC_ACTIVITY_DAYS || 540),
    getSoloDisponibles = () => true,
    onSyncConfigChange = null,
    runSyncFn,
    runPriceSyncFn = null,
    runPriorityFn = null,
    runHeuristicFn,
    runGeminiFn
  }) {
    if (this.isActive) return;
    this.isActive = true;

    console.log('📡 [Control Remoto Supabase] Iniciando servicio de Heartbeat (4s) y Comandos en la nube...');

    const loop = async () => {
      if (this.isPolling) return;
      this.isPolling = true;
      try {
        await this.syncHeartbeatAndCheckCommands({
          getIsSyncRunning,
          setIsSyncRunning,
          getIsAiRunning,
          setIsAiRunning,
          getLastSyncStatus,
          setLastSyncStatus,
          getCurrentInterval,
          onIntervalChange,
          getFastPriceInterval,
          onFastPriceIntervalChange,
          getSyncActivityDays,
          getSoloDisponibles,
          onSyncConfigChange,
          runSyncFn,
          runPriceSyncFn,
          runPriorityFn,
          runHeuristicFn,
          runGeminiFn
        });
      } catch (err) {
        // Silencioso ante microcortes temporales
      } finally {
        this.isPolling = false;
      }
    };

    // Ejecutar inmediatamente y luego cada 4 segundos para respuesta ágil
    loop();
    this.timer = setInterval(loop, 4000);
  }

  async reportFastPriceSync(priceResult) {
    try {
      const payload = {
        timestamp: new Date().toISOString(),
        hora_la_paz: new Date().toLocaleString('es-BO', { timeZone: 'America/La_Paz' }),
        ...(priceResult || {})
      };
      this.lastKnownPriceSync = payload;
      if (this.hasV2Columns === false) return;
      const { error } = await this.supabase
        .from('sync_control')
        .update({
          ultima_sync_precios: payload,
          heartbeat: new Date().toISOString()
        })
        .eq('id', 1);
      if (error) {
        this.hasV2Columns = false;
      } else {
        this.hasV2Columns = true;
      }
    } catch {
      // Silencioso
    }
  }

  async updateInterval(minutes) {
    try {
      await this.supabase
        .from('sync_control')
        .update({
          intervalo_minutos: Number(minutes),
          ultimo_mensaje: `Frecuencia automática cambiada a ${minutes} minutos.`,
          heartbeat: new Date().toISOString()
        })
        .eq('id', 1);
    } catch (e) {
      // Ignorar si la tabla aún no existe
    }
  }

  async reportProgress({ percent, action, message, syncRunning = false }) {
    try {
      const cleanPercent = Math.min(100, Math.max(0, Math.round(Number(percent) || 0)));
      const basePayload = {
        sincronizacion_en_curso: Boolean(syncRunning),
        ultimo_mensaje: `[${cleanPercent}%] ${message}`,
        heartbeat: new Date().toISOString(),
        ultima_sincronizacion: {
          ...(this.lastKnownSyncStatus || {}),
          progreso: {
            porcentaje: cleanPercent,
            accion: action,
            detalle: message,
            timestamp: new Date().toISOString()
          }
        }
      };

      if (this.hasCustomColumns !== false) {
        const fullPayload = {
          ...basePayload,
          progreso_porcentaje: cleanPercent,
          progreso_detalle: message,
          accion_en_curso: action
        };
        const { error } = await this.supabase.from('sync_control').update(fullPayload).eq('id', 1);
        if (!error) {
          this.hasCustomColumns = true;
          return;
        }
        // Si falló por falta de columnas en Postgres, registrar y fallback
        this.hasCustomColumns = false;
      }

      // Fallback 100% seguro con columnas nativas
      await this.supabase.from('sync_control').update(basePayload).eq('id', 1);
    } catch (e) {
      // Ignorar errores menores durante reporte de progreso
    }
  }

  async reportCompleted({ action, message, syncStatus = null }) {
    try {
      if (syncStatus) {
        this.lastKnownSyncStatus = syncStatus;
      }
      const syncObj = {
        ...(syncStatus || this.lastKnownSyncStatus || {})
      };
      // Limpiar progreso activo de forma explícita en JSONB
      syncObj.progreso = null;
      if (this.lastKnownSyncStatus) {
        this.lastKnownSyncStatus.progreso = null;
      }

      console.log(`✅ [Control Remoto] Acción [${action}] completada: ${message}`);

      const basePayload = {
        sincronizacion_en_curso: false,
        comando_pendiente: null,
        ultimo_mensaje: message,
        heartbeat: new Date().toISOString(),
        ultima_sincronizacion: syncObj
      };

      if (this.hasCustomColumns !== false) {
        const fullPayload = {
          ...basePayload,
          progreso_porcentaje: 100,
          progreso_detalle: null,
          accion_en_curso: null
        };
        const { error } = await this.supabase.from('sync_control').update(fullPayload).eq('id', 1);
        if (!error) {
          this.hasCustomColumns = true;
          return;
        }
        this.hasCustomColumns = false;
      }

      await this.supabase.from('sync_control').update(basePayload).eq('id', 1);
    } catch (e) {
      console.error('Error en reportCompleted:', e.message);
    }
  }

  async syncHeartbeatAndCheckCommands(ctx) {
    // 1. Consultar estado en la tabla sync_control de Supabase
    const { data, error } = await this.supabase
      .from('sync_control')
      .select('*')
      .eq('id', 1)
      .single();

    if (error) {
      if (!this.tableWarned) {
        console.warn(`⏳ [Control Remoto Supabase] Esperando creación de tabla 'sync_control' en Supabase...`);
        this.tableWarned = true;
      }
      return;
    }

    if (this.tableWarned) {
      console.log(`✅ [Control Remoto Supabase] ¡Tabla 'sync_control' conectada exitosamente!`);
      this.tableWarned = false;
    }

    if (data.ultima_sincronizacion && !this.lastKnownSyncStatus) {
      this.lastKnownSyncStatus = data.ultima_sincronizacion;
    }

    const isSync = ctx.getIsSyncRunning();
    const isAi = ctx.getIsAiRunning();
    const intervalMins = ctx.getCurrentInterval();

    // 2. Si hay un comando pendiente y no estamos ocupados, ejecutarlo
    if (data.comando_pendiente && !this.isProcessingCommand) {
      const cmd = String(data.comando_pendiente).trim().toUpperCase();
      console.log(`📥 [Comando Remoto Recibido desde Supabase]: ${cmd}`);
      this.isProcessingCommand = true;
      let acquiredSyncLock = false;
      let acquiredAiLock = false;

      // Limpiar inmediatamente el comando en Supabase para evitar ejecuciones duplicadas
      await this.supabase
        .from('sync_control')
        .update({
          comando_pendiente: null,
          ultimo_mensaje: `[0%] Recibido comando ${cmd}. Iniciando en la empresa...`,
          heartbeat: new Date().toISOString()
        })
        .eq('id', 1);

      try {
        if (cmd === 'SYNC_MANUAL' || cmd === 'SYNC_FORCE') {
          if (isSync) {
            await this.supabase.from('sync_control').update({
              ultimo_mensaje: 'Ya hay una sincronización en curso. Espera a que finalice.',
              heartbeat: new Date().toISOString()
            }).eq('id', 1);
          } else {
            ctx.setIsSyncRunning(true);
            acquiredSyncLock = true;
            await this.reportProgress({
              percent: 5,
              action: 'SINCRONIZACION',
              message: 'Conectando con el ERP Informix y verificando estado...',
              syncRunning: true
            });

            console.log('🚀 [Control Remoto] Disparando sincronización con el ERP Informix...');
            const result = await ctx.runSyncFn({
              force: cmd === 'SYNC_FORCE',
              onProgress: async (p) => {
                await this.reportProgress({
                  percent: p.percent ?? 50,
                  action: 'SINCRONIZACION',
                  message: p.message,
                  syncRunning: true
                });
              }
            });

            const syncStatus = {
              timestamp: new Date().toISOString(),
              hora_la_paz: new Date().toLocaleString('es-BO', { timeZone: 'America/La_Paz' }),
              success: true,
              result
            };
            ctx.setLastSyncStatus(syncStatus);
            this.lastKnownSyncStatus = syncStatus;

            const finalMsg = `Sincronización completada (${result.totalCatalogo || 0} artículos leídos de Informix, ${result.discrepanciasActualizadas || 0} discrepancias actualizadas en ${result.durationSeconds || 0}s).`;
            await this.reportCompleted({
              action: 'SINCRONIZACION',
              message: finalMsg,
              syncStatus
            });
          }
        } else if (cmd === 'HEURISTICA') {
          if (isAi) {
            await this.supabase.from('sync_control').update({
              ultimo_mensaje: 'Ya hay un proceso de IA/heurística en curso. Espera a que finalice.',
              heartbeat: new Date().toISOString()
            }).eq('id', 1);
          } else {
            ctx.setIsAiRunning(true);
            acquiredAiLock = true;
            await this.reportProgress({
              percent: 5,
              action: 'HEURISTICA',
              message: 'Iniciando enriquecimiento heurístico en el catálogo...',
              syncRunning: ctx.getIsSyncRunning()
            });

            console.log('🧹 [Control Remoto] Disparando enriquecimiento heurístico...');
            const resHeur = await ctx.runHeuristicFn({
              onProgress: async (p) => {
                const totalTarget = 46656;
                const pct = Math.min(95, Math.floor(((p.escaneados || 0) / totalTarget) * 90) + 5);
                await this.reportProgress({
                  percent: pct,
                  action: 'HEURISTICA',
                  message: `Normalizando: ${p.escaneados.toLocaleString()} escaneados (+${p.heuristicaActualizados} marcas asignadas)...`,
                  syncRunning: ctx.getIsSyncRunning()
                });
              }
            });

            const finalMsg = `Heurística completada: ${resHeur.totalEscaneados || 0} artículos escaneados, ${resHeur.totalActualizadosHeuristica || 0} normalizados en ${resHeur.durationSeconds || 0}s.`;
            await this.reportCompleted({
              action: 'HEURISTICA',
              message: finalMsg
            });
          }
        } else if (cmd === 'GEMINI_BATCH') {
          if (isAi) {
            await this.supabase.from('sync_control').update({
              ultimo_mensaje: 'Ya hay un proceso de IA en curso. Espera a que finalice.',
              heartbeat: new Date().toISOString()
            }).eq('id', 1);
          } else {
            ctx.setIsAiRunning(true);
            acquiredAiLock = true;
            await this.reportProgress({
              percent: 5,
              action: 'GEMINI',
              message: 'Iniciando verificación masiva con Gemini...',
              syncRunning: ctx.getIsSyncRunning()
            });

            console.log('⚡ [Control Remoto] Disparando lote Gemini...');
            const resGemini = await ctx.runGeminiFn({
              onProgress: async (p) => {
                await this.reportProgress({
                  percent: p.percent ?? 50,
                  action: 'GEMINI',
                  message: p.message,
                  syncRunning: ctx.getIsSyncRunning()
                });
              }
            });

            const finalMsg = `Gemini completado: ${resGemini.totalProcesados || 0} productos corroborados (${resGemini.motivo === 'cuota_diaria_agotada' ? 'cuota diaria alcanzada' : 'completado'}).`;
            await this.reportCompleted({
              action: 'GEMINI',
              message: finalMsg
            });
          }
        } else if (cmd === 'PRICE_SYNC') {
          if (!ctx.runPriceSyncFn) {
            await this.reportCompleted({
              action: 'PRICE_SYNC',
              message: 'Sincronización rápida de precios no configurada en este worker.'
            });
          } else if (isSync) {
            await this.supabase.from('sync_control').update({
              ultimo_mensaje: 'Ya hay una sincronización en curso. Espera a que finalice.',
              heartbeat: new Date().toISOString()
            }).eq('id', 1);
          } else {
            ctx.setIsSyncRunning(true);
            acquiredSyncLock = true;
            await this.reportProgress({
              percent: 15,
              action: 'PRICE_SYNC',
              message: 'Consultando cambios recientes de precio (vtrmp) en Informix...',
              syncRunning: true
            });

            const resPrice = await ctx.runPriceSyncFn();
            await this.reportFastPriceSync(resPrice);
            const msgPrice = resPrice?.skipped
              ? `Revisión rápida omitida: ${resPrice.reason || 'requiere sync v2 previa'}.`
              : `Precios rápidos (vtrmp): ${Number(resPrice?.updated || 0)} precios actualizados.`;
            await this.reportCompleted({
              action: 'PRICE_SYNC',
              message: msgPrice
            });
          }
        } else if (cmd === 'PRIORITY_NORMALIZE') {
          if (!ctx.runPriorityFn) {
            await this.reportCompleted({
              action: 'PRIORITY_NORMALIZE',
              message: 'Normalización prioritaria no configurada en este worker.'
            });
          } else if (isAi) {
            await this.supabase.from('sync_control').update({
              ultimo_mensaje: 'Ya hay un proceso de IA en curso. Espera a que finalice.',
              heartbeat: new Date().toISOString()
            }).eq('id', 1);
          } else {
            ctx.setIsAiRunning(true);
            acquiredAiLock = true;
            await this.reportProgress({
              percent: 10,
              action: 'PRIORITY_NORMALIZE',
              message: 'Normalizando productos prioritarios (sala y disponibles) con Gemini...',
              syncRunning: ctx.getIsSyncRunning()
            });

            const resPrio = await ctx.runPriorityFn({ maxTotal: 350 });
            const msgPrio = `Normalización prioritaria completada (${resPrio?.totalActualizados || resPrio?.totalProcesados || 0} productos actualizados).`;
            await this.reportCompleted({
              action: 'PRIORITY_NORMALIZE',
              message: msgPrio
            });
          }
        } else if (cmd === 'INTERVAL_CHANGE' || cmd === 'CONFIG_UPDATE') {
          const targetMins = Number(data.intervalo_minutos) || intervalMins;
          if (targetMins !== intervalMins) {
            ctx.onIntervalChange(targetMins);
          }
          if (data.fast_price_interval_minutes !== undefined && data.fast_price_interval_minutes !== null && ctx.onFastPriceIntervalChange) {
            const targetFast = Math.max(0, Number(data.fast_price_interval_minutes));
            if (targetFast !== Number(ctx.getFastPriceInterval())) {
              ctx.onFastPriceIntervalChange(targetFast);
            }
          }
          if (ctx.onSyncConfigChange) {
            ctx.onSyncConfigChange({
              activityDays: data.sync_activity_days !== undefined ? Number(data.sync_activity_days) : undefined,
              soloDisponibles: data.solo_disponibles_sync !== undefined ? Boolean(data.solo_disponibles_sync) : undefined
            });
          }
          await this.reportCompleted({
            action: cmd,
            message: `Configuración actualizada: catálogo cada ${targetMins}m, precios vtrmp cada ${ctx.getFastPriceInterval()}m, ventana ${ctx.getSyncActivityDays()} días.`
          });
        }
      } catch (errCmd) {
        console.error(`❌ [Control Remoto] Error ejecutando comando ${cmd}:`, errCmd.message);
        const failSyncStatus = acquiredSyncLock ? {
          timestamp: new Date().toISOString(),
          hora_la_paz: new Date().toLocaleString('es-BO', { timeZone: 'America/La_Paz' }),
          success: false,
          error: errCmd.message
        } : null;
        if (failSyncStatus) {
          ctx.setLastSyncStatus(failSyncStatus);
        }
        await this.reportCompleted({
          action: cmd,
          message: `Error al ejecutar ${cmd}: ${errCmd.message}`,
          syncStatus: failSyncStatus
        });
      } finally {
        if (acquiredSyncLock) ctx.setIsSyncRunning(false);
        if (acquiredAiLock) ctx.setIsAiRunning(false);
        this.isProcessingCommand = false;
      }
    }

    // 3. Si la frecuencia o parámetros v2 cambiaron en Supabase
    if (data.intervalo_minutos && data.intervalo_minutos !== ctx.getCurrentInterval()) {
      ctx.onIntervalChange(data.intervalo_minutos);
    }
    if (
      data.fast_price_interval_minutes !== undefined &&
      data.fast_price_interval_minutes !== null &&
      ctx.onFastPriceIntervalChange &&
      Number(data.fast_price_interval_minutes) !== Number(ctx.getFastPriceInterval())
    ) {
      ctx.onFastPriceIntervalChange(Math.max(0, Number(data.fast_price_interval_minutes)));
    }
    if (ctx.onSyncConfigChange) {
      const targetDays = data.sync_activity_days !== undefined && data.sync_activity_days !== null
        ? Math.max(30, Number(data.sync_activity_days))
        : ctx.getSyncActivityDays();
      const targetSoloDisp = data.solo_disponibles_sync !== undefined && data.solo_disponibles_sync !== null
        ? Boolean(data.solo_disponibles_sync)
        : ctx.getSoloDisponibles();
      if (targetDays !== ctx.getSyncActivityDays() || targetSoloDisp !== ctx.getSoloDisponibles()) {
        ctx.onSyncConfigChange({ activityDays: targetDays, soloDisponibles: targetSoloDisp });
      }
    }

    // 3.5 Reconexión automática a Informix si se inició sin red ERP
    const now = Date.now();
    if (!erpGateway.isOnline() && !this.isProcessingCommand && !ctx.getIsSyncRunning() && (now - this.lastErpRetryMs >= 30000)) {
      this.lastErpRetryMs = now;
      try {
        await erpGateway.init();
      } catch (e) {}
    }

    // 4. Actualizar señal de vida (Heartbeat) continua si no estamos reportando progreso activo
    if (!this.isProcessingCommand) {
      const heartbeatPayload = {
        heartbeat: new Date().toISOString(),
        erp_online: erpGateway.isOnline(),
        erp_driver: erpGateway.getActiveDriver(),
        intervalo_minutos: ctx.getCurrentInterval(),
        sincronizacion_en_curso: ctx.getIsSyncRunning()
      };

      if (ctx.getLastSyncStatus()) {
        heartbeatPayload.ultima_sincronizacion = ctx.getLastSyncStatus();
      }
      if (this.hasV2Columns !== false) {
        heartbeatPayload.fast_price_interval_minutes = Number(ctx.getFastPriceInterval());
        heartbeatPayload.sync_activity_days = Number(ctx.getSyncActivityDays());
        heartbeatPayload.solo_disponibles_sync = Boolean(ctx.getSoloDisponibles());
        if (this.lastKnownPriceSync) {
          heartbeatPayload.ultima_sync_precios = this.lastKnownPriceSync;
        }
      }

      const { error: errHb } = await this.supabase
        .from('sync_control')
        .update(heartbeatPayload)
        .eq('id', 1);

      if (errHb && this.hasV2Columns !== false) {
        this.hasV2Columns = false;
        delete heartbeatPayload.fast_price_interval_minutes;
        delete heartbeatPayload.sync_activity_days;
        delete heartbeatPayload.solo_disponibles_sync;
        delete heartbeatPayload.ultima_sync_precios;
        await this.supabase.from('sync_control').update(heartbeatPayload).eq('id', 1);
      } else if (!errHb && this.hasV2Columns === null) {
        this.hasV2Columns = true;
      }
    }
  }
}

module.exports = new RemoteControlService();
