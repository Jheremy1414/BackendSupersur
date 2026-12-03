# 🚀 SuperSury Sync & AI Worker (Producción)

Backend worker especializado para el Supermercado SuperSur con **doble motor**:
1. **Sincronización Directa en Vivo (ERP ➔ Supabase):** Precios y stock actualizados en segundos sin latencia ni dependencia de IA.
2. **Normalización Nocturna con Gemini (Batch Masivo):** Procesa artículos sin marca en masa a las 2:00 AM aprovechando el gran contexto de Gemini.

---

## 🛠️ Endpoints de Control Dinámico (HTTP)

El backend corre en `http://localhost:3000`:

| Método | Endpoint | Descripción | Ejemplo de Body |
| :--- | :--- | :--- | :--- |
| **POST** | `/api/sync` | **Fuerza una sincronización inmediata** de precios y catálogo desde el ERP. | Vacío |
| **POST** | `/api/config/interval` | **Cambia la frecuencia de sincronización en caliente** sin reiniciar el backend. | `{ "minutos": 15 }` |
| **POST** | `/api/ai/batch-normalize` | **Dispara manualmente el lote masivo de Gemini** (prueba o demanda). | `{ "max": 100 }` |
| **GET** | `/api/config` | Consulta el estado del ERP, tiempo configurado y última sincronización. | - |

---

## 🏃 Comandos de Terminal

Desde la carpeta `f:\tbsai27072026\backend_supersury_sync`:

### 1. Iniciar el servicio permanente (Producción 24/7):
```bash
npm start
```
* Ejecuta la sincronización continua cada `X` minutos (por defecto 30m, modificable en caliente).
* Corre el cron nocturno de Gemini automáticamente a las `02:00 AM`.
* Expone los endpoints HTTP.

### 2. Sincronización manual de precios inmediata (CLI):
```bash
npm run sync
```

### 3. Migración total de tu SQLite hacia Supabase (Mapas, Zonas, Usuarios):
```bash
npm run migrate
```

### 4. Ejecutar el enriquecedor masivo de Gemini manualmente:
```bash
npm run ai:batch
```
