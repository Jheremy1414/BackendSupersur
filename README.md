# 🚀 SuperSury Sync & AI Worker (Producción)

Worker dedicado en Node.js para sincronizar el ERP **IBM Informix** hacia **Supabase**, mantener precios actualizados casi en tiempo real, gestionar multi-códigos de barra (`incba` / `incbe`), normalizar el catálogo con heurística + Gemini y responder al control remoto desde la tabla `sync_control` de Supabase.

---

## ⚙️ Arquitectura Principal

1. **Sincronización Inteligente ERP ➔ Supabase (`src/sync/syncService.js`):**
   - Filtra en Informix los artículos realmente vendibles (`inartstat = 1`, `inartmsto = 1`, `incarmven = 'S'`, precio `> 0`, en sala/depósito o con actividad dentro de `SYNC_ACTIVITY_DAYS`).
   - Compara artículo por artículo contra caché local incremental y solo sube discrepancias reales de precio, stock, proveedor, descripción o barras.
   - Marca `disponible_cliente = false` cuando un artículo deja de ser vendible, **protegiendo** los productos aprobados manualmente desde administración (`aprobado_admin = true`), a los que además les sigue actualizando precio y stock.
   - Sincroniza `producto_codigos_barra` dando prioridad a códigos vigentes (`incba`) y rescatando códigos históricos huérfanos válidos (`incbe`).
2. **Revisión Rápida de Precios (`vtrmp`):**
   - Cada `FAST_PRICE_SYNC_MINUTES` (por defecto `3` minutos) consulta únicamente cambios nuevos en `vtrmp` por `nreg` incremental y actualiza precios/estado en Supabase en segundos.
3. **Control Remoto vía Supabase (`src/sync/remoteControlService.js`):**
   - Envía *heartbeat* cada **4 segundos** a `sync_control` (`id = 1`), reporta progreso en tiempo real y ejecuta comandos enviados desde el panel Admin Web sin exponer puertos del servidor local a Internet.
4. **Enriquecimiento & Búsqueda (`src/services/ProductNormalizer.js`, `src/ai/`, `src/search/`):**
   - Heurística local (0 tokens) + lotes prioritarios y nocturnos con **Gemini** (soporta pool multi-key `GEMINI_API_KEY`..`GEMINI_API_KEY5`).
   - Cron nocturno automático configurable (`NIGHTLY_AI_CRON`, por defecto `0 2 * * *` hora `America/La_Paz`).

---

## 🌐 Endpoints HTTP Locales

El servidor Express corre por defecto en `http://localhost:3000` (configurable con `PORT`):

| Método | Endpoint (y alias) | Descripción | Parámetros (JSON body o query) |
| :--- | :--- | :--- | :--- |
| **GET** | `/` | Panel de Control Web interactivo (`SuperSury Sync & AI Panel`). | - |
| **GET** | `/api/status`<br>*(alias: `/api/config`, `/status`, `/config`)* | Devuelve estado del ERP (`erp_online`, `erp_driver`), intervalos activos, estado de última sync/IA y conteos en Supabase (`productos_totales`, `productos_disponibles_cliente`, `productos_pendientes_normalizar`). | - |
| **POST** | `/api/config/interval`<br>*(alias: `/config/interval`)* | Cambia en caliente la frecuencia de sincronización completa y actualiza `intervalo_minutos` en `sync_control`. | `{ "minutos": 30 }` *(o `intervalMinutes`)* |
| **GET / POST** | `/api/sync`<br>*(alias: `/sync`)* | Ejecuta sincronización diferencial ERP ➔ Supabase (productos vendibles, proveedores y multi-códigos de barra). | `{ "force": true }` *(opcional; sube el 100% del catálogo vendible)* |
| **GET / POST** | `/api/sync/prices`<br>*(alias: `/sync/prices`)* | Ejecuta la sincronización rápida incremental de cambios de precio desde `vtrmp` de Informix. | Vacío |
| **GET / POST** | `/api/ai/heuristic-all`<br>*(alias: `/api/ai/heuristic-normalize`, `/heuristic-all`, `/heuristic-normalize`)* | Corrección heurística exhaustiva sobre todo el catálogo (sin tope de 500). | `{ "con_gemini": false, "max_gemini": 300 }` *(opcionales)* |
| **GET / POST** | `/api/ai/priority-normalize`<br>*(alias: `/priority-normalize`)* | Normaliza con Gemini primero los productos prioritarios (con ubicación en sala y disponibles). | `{ "max": 350 }` *(opcional)* |
| **GET / POST** | `/api/ai/gemini-batch`<br>*(alias: `/api/ai/run-daily-quota`, `/gemini-batch`)* | Corre lote continuo de normalización con Gemini (`max: 0` procesa hasta completar o agotar cuota diaria). | `{ "max": 0 }` *(opcional)* |

---

## ☁️ Interacción con Supabase

### 1. Control Remoto por Tabla `sync_control` (`id = 1`)
El panel web administrativo interactúa con el backend escribiendo comandos o parámetros en `sync_control`. El worker hace polling cada **4 segundos**:

#### Comandos soportados en `comando_pendiente`:
| Comando | Acción ejecutada en el worker |
| :--- | :--- |
| `SYNC_MANUAL` | Ejecuta sincronización diferencial ERP ➔ Supabase (`force: false`). |
| `SYNC_FORCE` | Ejecuta sincronización completa forzada del 100% del catálogo vendible (`force: true`). |
| `PRICE_SYNC` | Ejecuta sincronización rápida de precios desde `vtrmp` (`runFastPriceSync`) y actualiza `ultima_sync_precios`. |
| `HEURISTICA` | Ejecuta corrección heurística completa sin consumo de tokens de IA. |
| `PRIORITY_NORMALIZE` | Ejecuta normalización prioritaria con Gemini (`maxTotal: 350`). |
| `GEMINI_BATCH` | Ejecuta normalización masiva continua con Gemini hasta agotar cuota o terminar pendientes. |
| `INTERVAL_CHANGE` / `CONFIG_UPDATE` | Aplica de inmediato los nuevos parámetros leídos desde `sync_control`. |

#### Columnas leídas y actualizadas en `sync_control`:
- **Estado y progreso:** `heartbeat`, `erp_online`, `erp_driver`, `sincronizacion_en_curso`, `ultima_sincronizacion`, `ultima_sync_precios`, `ultimo_mensaje`, `progreso_porcentaje`, `progreso_detalle`, `accion_en_curso`.
- **Configuración sincronizada en caliente:** `intervalo_minutos`, `fast_price_interval_minutes`, `sync_activity_days`, `solo_disponibles_sync`.

### 2. Tablas y RPCs de Supabase que utiliza este backend
| Recurso | Uso en `backend_supersury_sync` |
| :--- | :--- |
| `productos` | Catálogo principal, disponibilidad (`disponible_cliente`), estado de aprobación manual (`aprobado_admin`), precios, stock y campos normalizados. |
| `producto_codigos_barra` | Relación multi-código por producto (`codigo_barra`, `codigo_producto`, `origen`, `es_principal`). |
| `proveedores` | Catálogo de proveedores sincronizado desde Informix (`gbage` + `copvd`). |
| `sync_control` | Heartbeat, progreso en vivo, comandos remotos y parámetros de frecuencia/ventana. |
| `ubicaciones_producto` | Priorización de productos en sala de ventas y enriquecimiento de búsqueda. |
| `chat_sessions` | Registro de sesiones del asistente de chat (`src/ai/chatbotService.js`). |
| RPC `fn_buscar_productos_avanzado` / `fn_buscar_productos_paginados` | Búsqueda avanzada con paridad ERP en `src/search/searchService.js`. |

---

## 🔧 Instalación y Variables de Entorno

Requisitos previos: **Node.js**, **Java** instalado (para el cliente JDBC `lib/InformixJdbcCli.class` + `lib/jdbc-4.50.10.1.jar`) y acceso de red al servidor **IBM Informix** de la tienda.

```powershell
npm install
copy .env.example .env
```

Variables principales en `.env` (ver [`.env.example`](.env.example)):
- **Servidor:** `PORT` (`3000`), `TZ` (`America/La_Paz`).
- **Supabase:** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`.
- **Informix ERP:** `ERP_DRIVER` (`informix`), `DB_CONNECTION_STRING`.
- **Sincronización:** `SYNC_INTERVAL_MINUTES` (`30`), `FAST_PRICE_SYNC_MINUTES` (`3`), `SYNC_ACTIVITY_DAYS` (`540`), `BATCH_SIZE` (`500`).
- **Gemini IA:** `GEMINI_API_KEY` *(opcionales `GEMINI_API_KEY1`..`GEMINI_API_KEY5`)*, `NIGHTLY_AI_CRON` (`0 2 * * *`), `GEMINI_BATCH_SIZE` (`0`).
- **Groq Chatbot:** `GROQ_MODEL` (`openai/gpt-oss-120b`), `GROQ_API_KEY` *(opcionales `GROQ_API_KEY1`..`GROQ_API_KEY3`)*.

---

## 🏃 Comandos de Terminal

```bash
# Iniciar worker en producción (HTTP + timers + control remoto Supabase + cron nocturno)
npm start

# Desarrollo con recarga automática (requiere nodemon)
npm run dev

# Sincronización manual puntual desde CLI (agrega --force para subida del 100%)
npm run sync
node sync.js --force

# Enriquecimiento heurístico completo (0 costo)
npm run ai:heuristics

# Normalización prioritaria con Gemini (hasta 200 productos)
npm run ai:priority

# Lote masivo Gemini (500 productos)
npm run ai:batch

# Secuencia nocturna manual (Heurística + Prioritarios 500)
npm run ai:nightly

# Migración inicial SQLite -> Supabase
npm run migrate
```
