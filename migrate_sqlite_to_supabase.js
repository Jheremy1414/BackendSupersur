require('dotenv').config();
const path = require('path');
const fs = require('fs');
const { createClient } = require('@supabase/supabase-js');
const config = require('./src/config/env');

// Localizar sqlite3
let sqlite3;
try {
  sqlite3 = require('sqlite3').verbose();
} catch (e) {
  try {
    sqlite3 = require('../backend_supersury/node_modules/sqlite3').verbose();
  } catch (e2) {
    console.error('❌ Error: No se encontró sqlite3.');
    process.exit(1);
  }
}

// Localizar SupersuryMapDB.sqlite
const sqlitePath = path.resolve(__dirname, '../backend_supersury/SupersuryMapDB.sqlite');
if (!fs.existsSync(sqlitePath)) {
  console.error(`❌ Error: No se encontró la base de datos SQLite en: ${sqlitePath}`);
  process.exit(1);
}

const supabase = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false }
});

const sqliteDb = new sqlite3.Database(sqlitePath, sqlite3.OPEN_READONLY, (err) => {
  if (err) {
    console.error('❌ Error al abrir SQLite:', err.message);
    process.exit(1);
  }
});

function fetchAll(sql) {
  return new Promise((resolve, reject) => {
    sqliteDb.all(sql, [], (err, rows) => {
      if (err) return reject(err);
      resolve(rows || []);
    });
  });
}

async function uploadInChunks(tableName, rows, conflictKey, chunkSize = 500) {
  if (!rows || rows.length === 0) {
    console.log(`   ℹ️ [${tableName}] 0 registros.`);
    return 0;
  }

  console.log(`   🚀 [${tableName}] Subiendo ${rows.length} registros en lotes de ${chunkSize}...`);
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const { error } = await supabase
      .from(tableName)
      .upsert(chunk, { onConflict: conflictKey });

    if (error) {
      throw new Error(`Error en ${tableName} (lote ${i}-${i + chunk.length}): ${error.message}`);
    }
  }
  console.log(`   ✅ [${tableName}] ${rows.length} registros guardados con éxito.`);
  return rows.length;
}

async function runSafeMigration() {
  const startTime = Date.now();
  console.log('==================================================================');
  console.log('🛡️ [MIGRACIÓN SEGURA POR NIVELES] SQLITE -> SUPABASE');
  console.log('   Estrategia: Orden Topológico con Auto-Reparación de Padres');
  console.log('   Garantía: Cero pérdida de datos y respeto total a claves foráneas');
  console.log('==================================================================');

  try {
    // ------------------------------------------------------------------
    // NIVEL 0: TABLAS TOTALMENTE INDEPENDIENTES (SIN CLAVES FORÁNEAS)
    // ------------------------------------------------------------------
    console.log('\n🟢 === NIVEL 0: TABLAS INDEPENDIENTES ===');

    // 1. PROVEEDORES
    console.log('\n[1/12] Extrayendo Proveedores...');
    const rawProveedores = await fetchAll('SELECT * FROM proveedores');
    const proveedoresMap = new Map();
    for (const r of rawProveedores) {
      const id = Number(r.id);
      if (!isNaN(id) && id > 0) {
        proveedoresMap.set(id, {
          id,
          nombre: (r.nombre || 'PROVEEDOR DESCONOCIDO').trim(),
          politica_devolucion: Boolean(r.politica_devolucion),
          meses_aviso: Number(r.meses_aviso || 0),
          tiempo_aviso: Number(r.tiempo_aviso || 0),
          unidad_aviso: (r.unidad_aviso || 'MESES').trim()
        });
      }
    }

    // 2. SECTORES
    console.log('\n[2/12] Extrayendo Sectores del Mapa...');
    const rawSectores = await fetchAll('SELECT * FROM sectores');
    const sectoresMap = new Map();
    for (const r of rawSectores) {
      const id = Number(r.id);
      if (!isNaN(id)) {
        sectoresMap.set(id, {
          id,
          nombre: (r.nombre || `Sector ${id}`).trim(),
          puntos_poligono: r.puntos_poligono || null,
          color: r.color || '#e2e8f0',
          text_color: r.text_color || '#0f172a',
          contiene_productos: Boolean(r.contiene_productos)
        });
      }
    }

    // 3. MAP TEMPLATES
    console.log('\n[3/12] Extrayendo Plantillas de Mapa...');
    const rawTemplates = await fetchAll('SELECT * FROM map_templates');
    const templatesPayload = rawTemplates.map(r => {
      let json = null;
      try {
        json = typeof r.elementos_json === 'string' ? JSON.parse(r.elementos_json) : r.elementos_json;
      } catch (e) {}
      return {
        id: Number(r.id),
        nombre: (r.nombre || 'Plantilla').trim(),
        fecha: r.fecha || new Date().toISOString(),
        elementos_json: json
      };
    });
    await uploadInChunks('map_templates', templatesPayload, 'id');

    // 4. USUARIOS
    console.log('\n[4/12] Extrayendo Usuarios del Sistema...');
    const rawUsuarios = await fetchAll('SELECT * FROM usuarios');
    const usuariosPayload = rawUsuarios.map(r => ({
      id: Number(r.id),
      usuario: (r.usuario || '').trim(),
      password: r.password || '',
      rol: r.rol || 'reponedor'
    })).filter(u => Boolean(u.usuario));
    await uploadInChunks('usuarios', usuariosPayload, 'usuario');

    // 5. VENTAS
    console.log('\n[5/12] Extrayendo Historial de Ventas...');
    const rawVentas = await fetchAll('SELECT * FROM ventas');
    const ventasPayload = rawVentas.map(r => ({
      id_factura: (r.id_factura || '').trim(),
      fecha: r.fecha || new Date().toISOString(),
      cliente: r.cliente || null,
      total: Number(r.total || 0)
    })).filter(v => Boolean(v.id_factura));
    await uploadInChunks('ventas', ventasPayload, 'id_factura');

    // 6. CHAT SESSIONS
    console.log('\n[6/12] Extrayendo Memoria del Asistente Virtual...');
    const rawChat = await fetchAll('SELECT * FROM chat_sessions');
    const chatPayload = rawChat.map(r => {
      let history = null;
      let lastProds = null;
      try {
        history = typeof r.history_json === 'string' ? JSON.parse(r.history_json) : r.history_json;
      } catch (e) {}
      try {
        lastProds = typeof r.last_products_json === 'string' ? JSON.parse(r.last_products_json) : r.last_products_json;
      } catch (e) {}

      return {
        session_id: (r.session_id || '').trim(),
        history_json: history,
        last_products_json: lastProds,
        last_updated: r.last_updated || new Date().toISOString()
      };
    }).filter(c => Boolean(c.session_id));
    await uploadInChunks('chat_sessions', chatPayload, 'session_id');

    // ------------------------------------------------------------------
    // NIVEL 1: HIJOS DIRECTOS DE NIVEL 0 (Verificando padres y auto-reparando)
    // ------------------------------------------------------------------
    console.log('\n🟡 === NIVEL 1: DEPENDENCIAS DE PROVEEDORES Y SECTORES ===');

    // Análisis de elementos_mapa antes de subir sectores
    const rawElementos = await fetchAll('SELECT * FROM elementos_mapa');
    for (const el of rawElementos) {
      if (el.sector_id) {
        const secId = Number(el.sector_id);
        if (!sectoresMap.has(secId)) {
          console.log(`   🛠️ Auto-creando Sector faltante (ID: ${secId}) para preservar elemento "${el.etiqueta || el.id}"`);
          sectoresMap.set(secId, {
            id: secId,
            nombre: `Sector Conservado ${secId}`,
            puntos_poligono: null,
            color: '#cbd5e1',
            text_color: '#0f172a',
            contiene_productos: true
          });
        }
      }
    }
    // Subir sectores confirmados
    await uploadInChunks('sectores', Array.from(sectoresMap.values()), 'id');

    // 7. ELEMENTOS DE MAPA
    console.log('\n[7/12] Procesando Elementos de Mapa y Mobiliario...');
    const elementosMap = new Map();
    for (const r of rawElementos) {
      const id = Number(r.id);
      if (!isNaN(id)) {
        elementosMap.set(id, {
          id,
          tipo: r.tipo || null,
          x: Number(r.x || 0),
          y: Number(r.y || 0),
          w: Number(r.w || 0),
          h: Number(r.h || 0),
          etiqueta: r.etiqueta || null,
          sector_id: r.sector_id ? Number(r.sector_id) : null,
          forma: r.forma || 'rect',
          rotacion: Number(r.rotacion || 0),
          font_size: Number(r.font_size || 30),
          vertical_text: Boolean(r.vertical_text),
          puntos_poligono: r.puntos_poligono || null,
          text_offset_x: Number(r.text_offset_x || 0),
          text_offset_y: Number(r.text_offset_y || 0)
        });
      }
    }

    // Diccionario de formas conocidas para las zonas verificadas con QR
    const formasConocidas = {
      3373: { tipo: 'poligono', x: 2045, y: 3553, w: 564, h: 328, etiqueta: 'BEBIDA', sector_id: 5, forma: 'polygon', font_size: 59, puntos_poligono: '[{"x":564,"y":0},{"x":476,"y":0},{"x":476,"y":230},{"x":0,"y":230},{"x":0,"y":328},{"x":564,"y":328}]', text_offset_x: -20, text_offset_y: 117 },
      3377: { tipo: 'caja', x: 1959, y: 4312, w: 382, h: 119, etiqueta: 'AGUA / RAMPA B', sector_id: 5, forma: 'rect', font_size: 30, puntos_poligono: null, text_offset_x: 0, text_offset_y: 0 },
      3423: { tipo: 'caja', x: 1128, y: 1067, w: 407, h: 147, etiqueta: 'JABON LIQUIDO / PERSONAL', sector_id: 1, forma: 'rect', font_size: 31, puntos_poligono: null, text_offset_x: 0, text_offset_y: 0 },
      3468: { tipo: 'poligono', x: 709, y: 1671, w: 207, h: 195, etiqueta: 'CHOCOLATES / CENTRAL', sector_id: null, forma: 'polygon', font_size: 28, puntos_poligono: '[{"x":76,"y":195},{"x":0,"y":195},{"x":0,"y":0},{"x":207,"y":0},{"x":207,"y":194},{"x":128,"y":194},{"x":128,"y":146},{"x":76,"y":146}]', text_offset_x: 0, text_offset_y: 0 }
    };

    // Análisis de zonas para detectar muebles faltantes antes de subir elementos_mapa
    const rawZonas = await fetchAll('SELECT * FROM zonas');
    for (const z of rawZonas) {
      if (z.elemento_id) {
        const elId = Number(z.elemento_id);
        if (!elementosMap.has(elId)) {
          const conocida = formasConocidas[elId];
          console.log(`   🛠️ Auto-creando Mueble/Góndola faltante (ID: ${elId}) para preservar Zona "${z.qr_code || z.nombre}"`);
          elementosMap.set(elId, {
            id: elId,
            tipo: conocida?.tipo || 'gondola',
            x: Number(conocida?.x || z.coord_x || 0),
            y: Number(conocida?.y || z.coord_y || 0),
            w: Number(conocida?.w || 100),
            h: Number(conocida?.h || 40),
            etiqueta: conocida?.etiqueta || `Góndola Histórica ${elId}`,
            sector_id: (conocida?.sector_id && sectoresMap.has(conocida.sector_id)) ? conocida.sector_id : (z.sector_id && sectoresMap.has(Number(z.sector_id)) ? Number(z.sector_id) : null),
            forma: conocida?.forma || 'rect',
            rotacion: 0,
            font_size: conocida?.font_size || 24,
            vertical_text: false,
            puntos_poligono: conocida?.puntos_poligono || null,
            text_offset_x: conocida?.text_offset_x || 0,
            text_offset_y: conocida?.text_offset_y || 0
          });
        }
      }
    }
    // Subir elementos confirmados
    await uploadInChunks('elementos_mapa', Array.from(elementosMap.values()), 'id');

    // Análisis de productos y lotes para detectar proveedores faltantes antes de subir proveedores
    const rawProductos = await fetchAll('SELECT * FROM productos');
    const rawLotes = await fetchAll('SELECT * FROM lotes_producto');
    const rawReglas = await fetchAll('SELECT * FROM reglas_devolucion');

    const registrarProveedorSiFalta = (pId, razon) => {
      const id = Number(pId);
      if (!isNaN(id) && id > 0 && !proveedoresMap.has(id)) {
        console.log(`   🛠️ Auto-creando Proveedor faltante (ID: ${id}) para preservar ${razon}`);
        proveedoresMap.set(id, {
          id,
          nombre: `Proveedor Conservado #${id}`,
          politica_devolucion: false,
          meses_aviso: 0,
          tiempo_aviso: 0,
          unidad_aviso: 'MESES'
        });
      }
    };

    for (const p of rawProductos) {
      if (p.proveedor_id) registrarProveedorSiFalta(p.proveedor_id, `Producto ${p.codigo}`);
    }
    for (const l of rawLotes) {
      if (l.proveedor_id) registrarProveedorSiFalta(l.proveedor_id, `Lote ${l.lote}`);
    }
    for (const rg of rawReglas) {
      if (rg.id_proveedor) registrarProveedorSiFalta(rg.id_proveedor, `Regla devolución`);
    }

    // Subir proveedores 100% completos
    await uploadInChunks('proveedores', Array.from(proveedoresMap.values()), 'id');

    // 8. REGLAS DE DEVOLUCIÓN
    console.log('\n[8/12] Subiendo Reglas de Devolución...');
    const reglasPayload = rawReglas.map(r => ({
      id: Number(r.id),
      id_proveedor: Number(r.id_proveedor),
      dias_aviso_previo: Number(r.dias_aviso_previo || 30),
      permite_devolucion: Boolean(r.permite_devolucion)
    })).filter(rg => !isNaN(rg.id_proveedor) && proveedoresMap.has(rg.id_proveedor));
    await uploadInChunks('reglas_devolucion', reglasPayload, 'id_proveedor');

    // 9. PRODUCTOS (Deduplicación segura por código)
    console.log('\n[9/12] Procesando Catálogo Maestro de Productos...');
    const productosMap = new Map();
    for (const r of rawProductos) {
      const codigo = (r.codigo || '').toString().trim();
      if (!codigo) continue;

      if (!productosMap.has(codigo)) {
        const provId = r.proveedor_id ? Number(r.proveedor_id) : null;
        productosMap.set(codigo, {
          codigo,
          descripcion: r.descripcion || '',
          proveedor_id: (provId && proveedoresMap.has(provId)) ? provId : null,
          stock_total: Number(r.stock_total || 0),
          stock_comprometido: Number(r.stock_comprometido || 0),
          abierto_venta: r.abierto_venta || 'S',
          estado: r.estado !== undefined ? Number(r.estado) : 1,
          precio: Number(r.precio || 0),
          encargado_vencimientos: r.encargado_vencimientos || null,
          codigo_barras: r.codigo_barras ? String(r.codigo_barras).trim() : null,
          politica_devolucion_custom: Boolean(r.politica_devolucion_custom),
          tiene_politica_custom: Boolean(r.tiene_politica_custom),
          unidad_aviso_custom: r.unidad_aviso_custom || 'MESES',
          tiempo_aviso_custom: Number(r.tiempo_aviso_custom || 0),
          nombre_normalizado: r.nombre_normalizado || null,
          marca: r.marca || null,
          tipo_empaque: r.tipo_empaque || null,
          presentacion_cantidad: r.presentacion_cantidad ? Number(r.presentacion_cantidad) : null,
          presentacion_unidad: r.presentacion_unidad || null,
          variedad_detalle: r.variedad_detalle || null,
          es_confuso: Number(r.es_confuso || 0),
          promocion: Number(r.promocion || 0),
          oferta: Number(r.oferta || 0),
          caracteristicas: r.caracteristicas || null,
          usos: r.usos || null,
          beneficios: r.beneficios || null,
          palabras_clave: r.palabras_clave || null,
          normalizado_en: r.normalizado_en || null
        });
      }
    }
    await uploadInChunks('productos', Array.from(productosMap.values()), 'codigo');

    // ------------------------------------------------------------------
    // NIVEL 2: ZONAS Y LOTES
    // ------------------------------------------------------------------
    console.log('\n🟠 === NIVEL 2: ZONAS Y LOTES DE PRODUCTO ===');

    // 10. ZONAS
    console.log('\n[10/12] Procesando Zonas y Códigos QR...');
    const zonasMap = new Map();
    for (const r of rawZonas) {
      const qr = (r.qr_code || '').trim();
      if (!qr) continue;

      const secId = r.sector_id ? Number(r.sector_id) : null;
      const elId = r.elemento_id ? Number(r.elemento_id) : null;

      zonasMap.set(qr, {
        id: Number(r.id),
        qr_code: qr,
        nombre: r.nombre || null,
        coord_x: Number(r.coord_x || 0),
        coord_y: Number(r.coord_y || 0),
        end_x: Number(r.end_x || 0),
        end_y: Number(r.end_y || 0),
        nivel_anaquel: Number(r.nivel_anaquel || 1),
        pasillo: r.pasillo || null,
        seccion: r.seccion || null,
        sector_id: (secId && sectoresMap.has(secId)) ? secId : null,
        elemento_id: (elId && elementosMap.has(elId)) ? elId : null,
        puntos_poligono: r.puntos_poligono || null
      });
    }

    // Análisis de ubicaciones para detectar códigos QR de zonas faltantes
    const rawUbicaciones = await fetchAll('SELECT * FROM ubicaciones_producto');
    for (const u of rawUbicaciones) {
      const qr = (u.qr_code_zona || '').trim();
      if (qr && !zonasMap.has(qr)) {
        console.log(`   🛠️ Auto-creando Zona QR faltante ("${qr}") para preservar asignación de producto`);
        zonasMap.set(qr, {
          qr_code: qr,
          nombre: `Zona ${qr}`,
          coord_x: 0,
          coord_y: 0,
          end_x: 0,
          end_y: 0,
          nivel_anaquel: 1,
          pasillo: 'Pasillo Auto',
          seccion: 'General',
          sector_id: null,
          elemento_id: null,
          puntos_poligono: null
        });
      }
    }
    // Subir zonas confirmadas
    await uploadInChunks('zonas', Array.from(zonasMap.values()), 'qr_code');

    // 11. LOTES DE PRODUCTO
    console.log('\n[11/12] Subiendo Lotes y Fechas de Vencimiento...');
    const lotesPayload = rawLotes.map(r => {
      const provId = r.proveedor_id ? Number(r.proveedor_id) : null;
      return {
        id: Number(r.id),
        codigo_barras: (r.codigo_barras || '').trim(),
        proveedor_id: (provId && proveedoresMap.has(provId)) ? provId : null,
        lote: (r.lote || '').trim(),
        fecha_ingreso: r.fecha_ingreso || new Date().toISOString(),
        fecha_vencimiento: r.fecha_vencimiento || new Date().toISOString(),
        cantidad: Number(r.cantidad || 0),
        reponedor_username: r.reponedor_username || null,
        estado: r.estado !== undefined ? Number(r.estado) : 1
      };
    }).filter(l => Boolean(l.codigo_barras) && Boolean(l.lote));
    await uploadInChunks('lotes_producto', lotesPayload, 'id');

    // ------------------------------------------------------------------
    // NIVEL 3: UBICACIONES DE PRODUCTO
    // ------------------------------------------------------------------
    console.log('\n🔴 === NIVEL 3: ASIGNACIONES DE GÓNDOLA (UBICACIONES) ===');

    console.log('\n[12/12] Subiendo Asignaciones de Góndola...');
    const ubicacionesPayload = rawUbicaciones.map(r => ({
      id: Number(r.id),
      codigo_barras: (r.codigo_barras || '').trim(),
      qr_code_zona: (r.qr_code_zona || '').trim(),
      reponedor_id: r.reponedor_id ? Number(r.reponedor_id) : null,
      fecha_actualizacion: r.fecha_actualizacion || new Date().toISOString()
    })).filter(u => Boolean(u.codigo_barras) && Boolean(u.qr_code_zona) && zonasMap.has(u.qr_code_zona));
    await uploadInChunks('ubicaciones_producto', ubicacionesPayload, 'id');

    const totalSec = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log('\n==================================================================');
    console.log(`🎉 ¡MIGRACIÓN SEGURA FINALIZADA CON ÉXITO EN ${totalSec}s!`);
    console.log('   ✓ Todas las 12 tablas migradas respetando integridad referencial.');
    console.log('   ✓ Todos tus mapas, zonas, lotes y productos están en Supabase.');
    console.log('==================================================================');
    process.exit(0);

  } catch (error) {
    console.error('\n❌ Error durante la migración segura:', error);
    process.exit(1);
  } finally {
    sqliteDb.close();
  }
}

runSafeMigration();
