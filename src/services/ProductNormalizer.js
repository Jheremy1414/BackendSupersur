/**
 * ProductNormalizer.js
 * Servicio de alto rendimiento para normalizar descripciones crudas del ERP.
 * Extrae marcas, presentaciones (cantidades y unidades), empaques y limpia abreviaciones.
 */

const PROVEEDOR_MARCAS = {
  3008: ['H&S', 'HEAD & SHOULDERS', 'PANTENE', 'ORAL-B', 'ORAL B', 'GILLETTE', 'PAMPERS', 'ARIEL', 'ACE', 'DOWNY', 'OLD SPICE', 'BADIA', 'HERBAL ESSENCES'], // Companex
  3003: ['DOVE', 'SEDAL', 'REXONA', 'LUX', 'CLEAR', 'KNORR', 'ADES', 'HELLMANNS', 'HELLMANN\'S', 'SKIP', 'OMO', 'TRESEMME', 'AXE', 'RI-K', 'SUPER RI-K'], // Unilever
  3060: ['ARCOR', 'BON O BON', 'BAGLEY', 'TOPPER', 'SERRINITAS', 'MYSKY'], // Airam Arcor
  3606: ['PIL', 'BONLE', 'PURA VIDA'], // Pil Andina
  3004: ['OLA', 'D\'LUX', 'DLUX', 'LIZ', 'BIO OLA'], // Astrix
  3011: ['FINO', 'SABROSA', 'KARINA', 'DON VICTORIO', 'PRIMOR'], // Industrias de Aceite / Alicorp
  3012: ['KRIS', 'VENADO', 'BRAN'], // Industrias Venado
  3016: ['SANCOR', 'DILLMANN', 'CORDILL'], // Cordill
  3726: ['BADIA'], // Ekkono
  3006: ['FLORIDA', 'RAVI'], // Industrias Ravi
  3021: ['DARNEL', 'DISPLAS'], // Displas
  3058: ['ECOLE', 'LA CASTELLANA'], // Jimenez Ltda
  3025: ['NEUTROGENA', 'L\'OREAL', 'LOREAL', 'MAYBELLINE', 'GARNIER', 'VOGUE', 'FRUCTIS', 'NUTRISSE'], // Bellcos
  3002: ['MINOIL', 'COLGATE', 'PALMOLIVE', 'PROTEX', 'SPEED STICK', 'AJAX', 'LIMPOL', 'AVAL'], // Minoil
  3029: ['NESTLE', 'MAGGI', 'NESCAFE', 'KIT KAT', 'NIDO', 'CHOCAPIC', 'CHOK STAR'], // Aidisa
  3022: ['VO5', 'V-05', 'SUAVE', 'KADUS', 'ST. IVES', 'ST.IVES'], // Masivos del Sur
};

const MARCAS_CATALOGO = [
  { raw: 'HEAD & SHOULDERS', display: 'Head & Shoulders' },
  { raw: 'H&S', display: 'Head & Shoulders' },
  { raw: 'PANTENE PRO-V', display: 'Pantene Pro-V' },
  { raw: 'PANTENE', display: 'Pantene' },
  { raw: 'HERBAL ESSENCES', display: 'Herbal Essences' },
  { raw: 'BADIA', display: 'Badia' },
  { raw: 'SANCOR', display: 'Sancor' },
  { raw: 'ARCOR', display: 'Arcor' },
  { raw: 'BON O BON', display: 'Bon o Bon' },
  { raw: 'BAGLEY', display: 'Bagley' },
  { raw: 'PIL', display: 'Pil' },
  { raw: 'BONLE', display: 'Bonle' },
  { raw: 'PURA VIDA', display: 'Pura Vida' },
  { raw: 'OLA', display: 'Ola' },
  { raw: 'LIZ', display: 'Liz' },
  { raw: 'D\'LUX', display: 'D\'Lux' },
  { raw: 'FINO', display: 'Fino' },
  { raw: 'SABROSA', display: 'Sabrosa' },
  { raw: 'DON VICTORIO', display: 'Don Victorio' },
  { raw: 'KRIS', display: 'Kris' },
  { raw: 'VENADO', display: 'Venado' },
  { raw: 'ECOLE', display: 'Ecole' },
  { raw: 'DARNEL', display: 'Darnel' },
  { raw: 'FLORIDA', display: 'Florida' },
  { raw: 'DOVE', display: 'Dove' },
  { raw: 'SEDAL', display: 'Sedal' },
  { raw: 'REXONA', display: 'Rexona' },
  { raw: 'CLEAR', display: 'Clear' },
  { raw: 'AXE', display: 'Axe' },
  { raw: 'LUX', display: 'Lux' },
  { raw: 'KNORR', display: 'Knorr' },
  { raw: 'HELLMANNS', display: 'Hellmann\'s' },
  { raw: 'HELLMANN\'S', display: 'Hellmann\'s' },
  { raw: 'COLGATE', display: 'Colgate' },
  { raw: 'PALMOLIVE', display: 'Palmolive' },
  { raw: 'PROTEX', display: 'Protex' },
  { raw: 'SPEED STICK', display: 'Speed Stick' },
  { raw: 'AJAX', display: 'Ajax' },
  { raw: 'LIMPOL', display: 'Limpol' },
  { raw: 'AVAL', display: 'Aval' },
  { raw: 'ORAL-B', display: 'Oral-B' },
  { raw: 'ORAL B', display: 'Oral-B' },
  { raw: 'GILLETTE', display: 'Gillette' },
  { raw: 'PRESTOBARBA', display: 'Prestobarba' },
  { raw: 'MACH3', display: 'Mach3' },
  { raw: 'DILLMANN', display: 'Dillmann' },
  { raw: 'SOFIA', display: 'Sofía' },
  { raw: 'DELIZIA', display: 'Delizia' },
  { raw: 'NESTLE', display: 'Nestlé' },
  { raw: 'MAGGI', display: 'Maggi' },
  { raw: 'NESCAFE', display: 'Nescafé' },
  { raw: 'NIDO', display: 'Nido' },
  { raw: 'L\'OREAL', display: 'L\'Oréal' },
  { raw: 'LOREAL', display: 'L\'Oréal' },
  { raw: 'FRUCTIS', display: 'Fructis' },
  { raw: 'GARNIER', display: 'Garnier' },
  { raw: 'NUTRISSE', display: 'Nutrisse' },
  { raw: 'MAYBELLINE', display: 'Maybelline' },
  { raw: 'NIVEA', display: 'Nivea' },
  { raw: 'NEUTROGENA', display: 'Neutrogena' },
  { raw: 'JOHNSONS', display: 'Johnson\'s' },
  { raw: 'JOHNSON\'S', display: 'Johnson\'s' },
  { raw: 'FINI', display: 'Fini' },
  { raw: 'SAKURA', display: 'Sakura' },
  { raw: 'KENKO', display: 'Kenko' },
  { raw: 'YPE', display: 'Ypê' },
  { raw: 'COCA COLA', display: 'Coca-Cola' },
  { raw: 'COCA-COLA', display: 'Coca-Cola' },
  { raw: 'FANTA', display: 'Fanta' },
  { raw: 'SPRITE', display: 'Sprite' },
  { raw: 'PEPSI', display: 'Pepsi' },
  { raw: 'PACEÑA', display: 'Paceña' },
  { raw: 'HUARI', display: 'Huari' },
  { raw: 'TAQUIÑA', display: 'Taquiña' },
  { raw: 'LA FRANCESA', display: 'La Francesa' },
  { raw: 'PARA TI', display: 'Para Ti' },
  { raw: 'TRAMONTINA', display: 'Tramontina' },
  { raw: 'FAGAL', display: 'Fagal' },
  { raw: 'MABEL\'S', display: 'Mabel\'s' },
  { raw: 'MABELS', display: 'Mabel\'s' },
  { raw: 'HUGGIES', display: 'Huggies' },
  { raw: 'BABYSEC', display: 'Babysec' },
  { raw: 'MAMI', display: 'Mami' },
  { raw: 'KOTEX', display: 'Kotex' },
  { raw: 'NOSOTRAS', display: 'Nosotras' },
  { raw: 'ALWAYS', display: 'Always' },
  { raw: 'LADYSOFT', display: 'Ladysoft' },
  { raw: 'PLENITUD', display: 'Plenitud' },
  { raw: 'OMO', display: 'Omo' },
  { raw: 'SKIP', display: 'Skip' },
  { raw: 'ACE', display: 'Ace' },
  { raw: 'ARIEL', display: 'Ariel' },
  { raw: 'SURF', display: 'Surf' },
  { raw: 'DOWNY', display: 'Downy' },
  { raw: 'FABULOSO', display: 'Fabuloso' },
  { raw: 'POETT', display: 'Poett' },
  { raw: 'CLOROX', display: 'Clorox' },
  { raw: 'MR MUSCULO', display: 'Mr Músculo' },
  { raw: 'SAPOLIO', display: 'Sapolio' },
  { raw: 'CIF', display: 'Cif' },
  { raw: 'BLEM', display: 'Blem' },
  { raw: 'PINOCLIN', display: 'Pinoclin' },
  { raw: 'GLADE', display: 'Glade' },
  { raw: 'SCOTT', display: 'Scott' },
  { raw: 'ELITE', display: 'Elite' },
  { raw: 'FAMILIA', display: 'Familia' },
  { raw: 'NOBLE', display: 'Noble' },
  { raw: 'STEGE', display: 'Stege' },
  { raw: 'SAN GABRIEL', display: 'San Gabriel' },
  { raw: 'COLONIA PIRAI', display: 'Colonia Piraí' },
  { raw: 'PRINCESA', display: 'Princesa' },
  { raw: 'DON MARIO', display: 'Don Mario' },
  { raw: 'LAZZARONI', display: 'Lazzaroni' },
  { raw: 'FERRARI GHEZZI', display: 'Ferrari Ghezzi' },
  { raw: 'CEAB', display: 'Ceab' },
  { raw: 'DELY', display: 'Dely' },
  { raw: 'OREO', display: 'Oreo' },
  { raw: 'CLUB SOCIAL', display: 'Club Social' },
  { raw: 'CASCADA', display: 'La Cascada' },
  { raw: 'MENDOCINA', display: 'Mendocina' },
  { raw: 'SIMBA', display: 'Simba' },
  { raw: 'VILLA SANTA', display: 'Villa Santa' },
  { raw: 'AGUA CLARA', display: 'Agua Clara' },
  { raw: 'VITAL', display: 'Vital' },
  { raw: 'GATORADE', display: 'Gatorade' },
  { raw: 'POWERADE', display: 'Powerade' },
  { raw: 'HEINEKEN', display: 'Heineken' },
  { raw: 'CORONA', display: 'Corona' },
  { raw: 'STELLA ARTOIS', display: 'Stella Artois' },
  { raw: 'LOS PARRALES', display: 'Los Parrales' },
  { raw: 'CASA REAL', display: 'Casa Real' },
  { raw: 'RUJERO', display: 'Rujero' },
  { raw: 'KOHLBERG', display: 'Kohlberg' },
  { raw: 'CAMPOS DE SOLANA', display: 'Campos de Solana' },
  { raw: 'ARANJUEZ', display: 'Aranjuez' },
  { raw: 'CONDOR', display: 'Cóndor' },
  { raw: 'TABOADA', display: 'Taboada' },
  { raw: 'EL CEIBO', display: 'El Ceibo' },
  { raw: 'BAURE', display: 'Baure' },
  { raw: 'BREICK', display: 'Breick' },
  { raw: 'ILVA', display: 'Ilva' },
  { raw: 'PEPSODENT', display: 'Pepsodent' },
  { raw: 'BAYGON', display: 'Baygon' },
  { raw: 'PANDA', display: 'Panda' },
  { raw: 'BOM BRIL', display: 'Bom Bril' },
  { raw: 'PINHO BRIL', display: 'Pinho Bril' },
  { raw: 'PILFRUT', display: 'Pilfrut' },
  { raw: 'TREBOL', display: 'Trébol' },
  { raw: 'SOALE', display: 'Soale' },
  { raw: 'PRESTO', display: 'Presto' },
  { raw: 'PLATEX', display: 'Platex' }
];

const UNIT_REGEX = /\b(\d+(?:\.\d+)?)\s*(ML|CC|LT|LTS|LTRO|LTROS|LITRO|LITROS|L|GR|GRS|G|KG|KGS|KILOS|ONZAS|OZ|UND|UNID|U|PZAS|PZA|SOBRES|TB|CM|MM|M)\.?\b/i;
const PACK_REGEX = /\b(?:ROJO|AZUL|VERDE)?\s*X\s*(\d+)\s*(?:UND|U|PZAS|SOBRES)?\b/i;
const DIM_REGEX = /\b(\d+(?:\.\d+)?\s*[xX]\s*\d+(?:\.\d+)?\s*(?:CM|MM|M))\b/i;

const EMPAQUES = [
  'LATA', 'SACHET', 'BOLSA', 'CAJA', 'BOTELLA', 'BOT', 'BOTE', 'TETRA', 'POUCH', 'PACK', 'TUBO', 'DOYPACK'
];

const ABREVIACIONES = [
  { regex: /\bCD\b/gi, replace: 'Crema Dental ' },
  { regex: /\bX\s*KILO\b/gi, replace: 'por Kilo' },
  { regex: /\bC\//gi, replace: 'con ' },
  { regex: /\bD\//gi, replace: 'de ' },
  { regex: /\bP\//gi, replace: 'para ' },
  { regex: /\bS\/P\b/gi, replace: 'sin pimienta' },
  { regex: /\bC\/P\b/gi, replace: 'con pimienta' },
  { regex: /\bS\/GAS\b/gi, replace: 'sin gas' },
  { regex: /\bC\/GAS\b/gi, replace: 'con gas' },
  { regex: /\bCUID\./gi, replace: 'Cuidado ' },
  { regex: /\bLIMP\//gi, replace: 'Limpieza ' },
  { regex: /\bRENOV\//gi, replace: 'Renovadora ' },
  { regex: /\bPURIF\b/gi, replace: 'Purificante' },
  { regex: /\bREFRES\//gi, replace: 'Refrescante ' },
  { regex: /\b2EN1\b/gi, replace: '2 en 1' },
  { regex: /\b3EN1\b/gi, replace: '3 en 1' },
  { regex: /\bEXT\b/gi, replace: 'Extra' },
  { regex: /\bDS\b/gi, replace: 'Shampoo' },
  { regex: /\bDISENO\b/gi, replace: 'Diseño' },
  { regex: /\bSASONADOR\b/gi, replace: 'Sazonador' },
  { regex: /\bDESIF\./gi, replace: 'Desinfectante ' },
  { regex: /\bJAB\//gi, replace: 'Jabón ' },
  { regex: /\bJABON\s+D\s+/gi, replace: 'Jabón de ' },
  { regex: /\bPANAL\b/gi, replace: 'Pañal' },
  { regex: /\bPEQUENO\b/gi, replace: 'Pequeño' },
  { regex: /\bC\/QUESO\b/gi, replace: 'con Queso' },
  { regex: /\bC\/DULCE\b/gi, replace: 'con Dulce' },
  { regex: /\bC\/TAPA\b/gi, replace: 'con Tapa' },
  { regex: /\bLIQ\b/gi, replace: 'Líquido' },
  { regex: /\bANTIB\b/gi, replace: 'Antibacteriano' },
  { regex: /\bHUMECT\b/gi, replace: 'Humectante' },
  { regex: /\bTRAD\//gi, replace: 'Tradicional ' },
  { regex: /\bCHOCO\//gi, replace: 'Chocolate ' },
  { regex: /\bALIMEN\//gi, replace: 'Alimento ' },
  { regex: /\bAMB\b/gi, replace: 'Ambientador' }
];

function escapeRegex(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toTitleCase(str) {
  if (!str) return '';
  const minorWords = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'en', 'con', 'sin', 'para', 'por', 'y', 'o', 'a', 'al']);
  return str
    .toLowerCase()
    .split(/\s+/)
    .map((word, idx) => {
      if (idx > 0 && minorWords.has(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

class ProductNormalizer {
  static normalizar(descripcion, proveedorId = null, proveedorNombre = null) {
    if (!descripcion || typeof descripcion !== 'string') {
      return {
        nombre_normalizado: 'Sin Descripción',
        marca: 'Genérico / No detectada',
        presentacion_cantidad: null,
        presentacion_unidad: null,
        tipo_empaque: null,
        variedad_detalle: null,
        es_confuso: 1
      };
    }

    let text = descripcion.trim();
    let marca = null;
    let presentacionCantidad = null;
    let presentacionUnidad = null;
    let tipoEmpaque = null;
    let variedadDetalle = null;
    let esConfuso = 0;

    if (/^VALES\s+\d+/i.test(text)) {
      return {
        nombre_normalizado: toTitleCase(text),
        marca: 'SuperSur (Interno)',
        presentacion_cantidad: null,
        presentacion_unidad: null,
        tipo_empaque: 'VALE',
        variedad_detalle: null,
        es_confuso: 1
      };
    }

    // 1. Dimensiones
    const dimMatch = text.match(DIM_REGEX);
    if (dimMatch) {
      variedadDetalle = dimMatch[1].toUpperCase();
      text = text.replace(dimMatch[0], ' ');
    }

    // 2. Medidas / Unidades
    const unitMatch = text.match(UNIT_REGEX);
    if (unitMatch) {
      presentacionCantidad = parseFloat(unitMatch[1]);
      presentacionUnidad = unitMatch[2].toUpperCase().replace('.', '');
      if (presentacionUnidad === 'G' || presentacionUnidad === 'GRS') presentacionUnidad = 'GR';
      if (presentacionUnidad === 'LTS' || presentacionUnidad === 'L' || presentacionUnidad === 'LTRO' || presentacionUnidad === 'LTROS' || presentacionUnidad === 'LITRO' || presentacionUnidad === 'LITROS') presentacionUnidad = 'LT';
      if (presentacionUnidad === 'CC') presentacionUnidad = 'ML';
      text = text.replace(unitMatch[0], ' ');
    } else {
      const packMatch = text.match(PACK_REGEX);
      if (packMatch) {
        presentacionCantidad = parseInt(packMatch[1], 10);
        presentacionUnidad = 'UND';
        text = text.replace(packMatch[0], ' ');
      }
    }

    // 3. Empaque
    for (const emp of EMPAQUES) {
      const reg = new RegExp(`\\b${emp}\\b`, 'i');
      if (reg.test(text)) {
        tipoEmpaque = emp === 'BOT' ? 'BOTELLA' : emp;
        break;
      }
    }

    // 4. Marca con Proveedor y Catálogo
    const provIdNum = parseInt(proveedorId, 10);
    if (provIdNum && PROVEEDOR_MARCAS[provIdNum]) {
      for (const m of PROVEEDOR_MARCAS[provIdNum]) {
        const reg = new RegExp(`\\b${escapeRegex(m)}\\b`, 'i');
        if (reg.test(text)) {
          const catEntry = MARCAS_CATALOGO.find(c => c.raw.toUpperCase() === m.toUpperCase());
          marca = catEntry ? catEntry.display : toTitleCase(m);
          text = text.replace(reg, ' ');
          break;
        }
      }
    }

    if (!marca) {
      for (const item of MARCAS_CATALOGO) {
        const reg = new RegExp(`\\b${escapeRegex(item.raw)}\\b`, 'i');
        if (reg.test(text)) {
          marca = item.display;
          text = text.replace(reg, ' ');
          break;
        }
      }
    }

    if (!marca && proveedorNombre) {
      const provUpper = proveedorNombre.toUpperCase();
      for (const item of MARCAS_CATALOGO) {
        const provReg = new RegExp(`\\b${escapeRegex(item.raw)}\\b`, 'i');
        if (provReg.test(provUpper)) {
          marca = item.display;
          break;
        }
      }
    }

    // 5. Abreviaciones
    for (const ab of ABREVIACIONES) {
      text = text.replace(ab.regex, ab.replace);
    }

    // 6. Limpieza final
    let cleanName = text
      .replace(/[/\\*_#]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[\s,.-]+|[\s,.-]+$/g, '')
      .trim();

    if (!marca || marca === 'Genérico / No detectada') {
      if (cleanName.length < 5 || /\d{4,}/.test(cleanName) || /[¿?¡!$%^&*]/.test(cleanName) || /\b[A-Z]{1,2}\b/.test(cleanName)) {
        esConfuso = 1;
      }
    }

    if (cleanName.length < 3) {
      cleanName = descripcion;
      esConfuso = 1;
    }

    return {
      nombre_normalizado: toTitleCase(cleanName),
      marca: marca || 'Genérico / No detectada',
      presentacion_cantidad: presentacionCantidad,
      presentacion_unidad: presentacionUnidad,
      tipo_empaque: tipoEmpaque,
      variedad_detalle: variedadDetalle,
      es_confuso: esConfuso
    };
  }

  /**
   * Ejecuta una pasada de normalización heurística exhaustiva recorriendo TODA la base de datos
   * mediante paginación real (.range), garantizando que ningún producto quede sin evaluar.
   * Verifica cada guardado en Supabase y opcionalmente envía los no detectados a Gemini en lote.
   */
  static async ejecutarHeuristicaCompleta({
    soloPendientes = true,
    enviarNoDetectadosAGemini = false,
    maxGemini = 300,
    supabaseClient = null,
    onProgress = null
  } = {}) {
    const client = supabaseClient || require('../sync/syncService').getSupabaseClient();
    const startTime = Date.now();
    const PAGE_SIZE = 1000;
    const SAVE_CHUNK = 250;

    console.log('==================================================================');
    console.log(`🧹 [HEURÍSTICA ${soloPendientes ? 'PENDIENTES' : 'COMPLETA'}] ESCANEANDO PRODUCTOS...`);
    console.log(`   Modo: ${soloPendientes ? 'Solo productos sin normalizar o modificados' : '100% del catálogo'}`);
    console.log(`   Paginación: Bloques de ${PAGE_SIZE} registros`);
    console.log(`   Enviar no detectados a Gemini: ${enviarNoDetectadosAGemini ? 'SÍ (lote)' : 'NO'}`);
    console.log('==================================================================');

    let totalEscaneados = 0;
    let totalActualizadosHeuristica = 0;
    let pendientesGuardar = [];
    const noDetectadosList = [];
    let lastCodigo = null;

    const flushBatch = async (batch) => {
      if (!batch || batch.length === 0) return 0;
      try {
        const { data: confirmed, error: errUp } = await client
          .from('productos')
          .upsert(batch, { onConflict: 'codigo' })
          .select('codigo');

        if (errUp) {
          console.error(`   ⚠️ [Supabase Upsert Error]: ${errUp.message}`);
          return 0;
        }
        const savedCount = confirmed ? confirmed.length : batch.length;
        console.log(`   💾 [Lote Verificado] ${savedCount} productos actualizados con éxito en Supabase.`);
        return savedCount;
      } catch (e) {
        console.error(`   ❌ [Error Crítico en Guardado]: ${e.message}`);
        return 0;
      }
    };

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

    while (true) {
      let query = client
        .from('productos')
        .select('codigo, descripcion, proveedor_id, marca, nombre_normalizado')
        .order('codigo', { ascending: true })
        .limit(PAGE_SIZE);

      if (soloPendientes) {
        if (usesEstado) {
          query = query.or('estado_normalizacion.is.null,estado_normalizacion.eq.PENDIENTE');
        } else {
          query = query.is('normalizado_en', null);
        }
      }
      if (lastCodigo) {
        query = query.gt('codigo', lastCodigo);
      }

      const { data: page, error } = await query;

      if (error) {
        console.error(`❌ Error en consulta paginada: ${error.message}`);
        break;
      }

      if (!page || page.length === 0) {
        break; // Fin de la consulta
      }

      totalEscaneados += page.length;
      lastCodigo = page[page.length - 1].codigo;

      for (const p of page) {
        const norm = ProductNormalizer.normalizar(p.descripcion, p.proveedor_id);
        const tieneMarcaDetectada = norm.marca && norm.marca !== 'Genérico / No detectada';

        if (tieneMarcaDetectada) {
          const item = {
            codigo: p.codigo,
            nombre_normalizado: norm.nombre_normalizado,
            marca: norm.marca,
            presentacion_cantidad: norm.presentacion_cantidad,
            presentacion_unidad: norm.presentacion_unidad,
            tipo_empaque: norm.tipo_empaque,
            variedad_detalle: norm.variedad_detalle,
            es_confuso: norm.es_confuso,
            normalizado_en: null // Queda nulo para que Gemini lo corrobore obligatoriamente
          };
          if (usesEstado) {
            item.estado_normalizacion = 'HEURISTICA';
          }
          pendientesGuardar.push(item);

          if (pendientesGuardar.length >= SAVE_CHUNK) {
            const guardados = await flushBatch(pendientesGuardar);
            totalActualizadosHeuristica += guardados;
            pendientesGuardar = [];
          }
        }

        // Si la marca NO fue detectada por el diccionario, acumular para Gemini
        if (!tieneMarcaDetectada) {
          noDetectadosList.push({
            codigo: p.codigo,
            descripcion: p.descripcion,
            proveedor_id: p.proveedor_id
          });
        }
      }

      if (onProgress) {
        onProgress({
          escaneados: totalEscaneados,
          heuristicaActualizados: totalActualizadosHeuristica,
          noDetectados: noDetectadosList.length
        });
      }

      if (page.length < PAGE_SIZE) {
        break; // Última página
      }
    }

    // Guardar remanente si quedó algo pendiente
    if (pendientesGuardar.length > 0) {
      const guardados = await flushBatch(pendientesGuardar);
      totalActualizadosHeuristica += guardados;
      pendientesGuardar = [];
    }

    console.log(`📊 [Fase 1 Heurística Fin]: ${totalEscaneados} escaneados, ${totalActualizadosHeuristica} actualizados, ${noDetectadosList.length} no detectados.`);

    // Fase 2 Opcional: Si se solicita mandar lo no detectado a Gemini en lote
    let totalActualizadosGemini = 0;
    if (enviarNoDetectadosAGemini && noDetectadosList.length > 0) {
      const { callGeminiBatch, getActiveApiKey } = require('../ai/nightlyGeminiBatch');
      const apiKey = getActiveApiKey();
      if (apiKey) {
        const candidatosGemini = noDetectadosList.slice(0, Math.min(maxGemini, 500));
        console.log(`🤖 [Fase 2 Gemini Batch] Enviando ${candidatosGemini.length} no detectados a Gemini Flash Lite...`);

        const CHUNK_GEMINI = 20;
        for (let i = 0; i < candidatosGemini.length; i += CHUNK_GEMINI) {
          const activeKey = getActiveApiKey();
          if (!activeKey) {
            console.warn('⚠️ Sin clave Gemini activa (cuota agotada); deteniendo fase 2.');
            break;
          }
          const chunk = candidatosGemini.slice(i, i + CHUNK_GEMINI);
          const chunkCodes = new Set(chunk.map(c => String(c.codigo)));
          try {
            const normalizados = await callGeminiBatch(chunk, activeKey);
            if (Array.isArray(normalizados) && normalizados.length > 0) {
              const updatesGemini = normalizados
                .filter(n => n && n.codigo !== undefined && n.codigo !== null && chunkCodes.has(String(n.codigo)))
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
                    normalizado_en: new Date().toISOString()
                  };
                  if (usesEstado) {
                    item.estado_normalizacion = 'CORROBORADO_GEMINI';
                  }
                  return item;
                });

              if (updatesGemini.length > 0) {
                const { data: confGemini, error: errGemini } = await client
                  .from('productos')
                  .upsert(updatesGemini, { onConflict: 'codigo' })
                  .select('codigo');

                if (!errGemini && confGemini) {
                  totalActualizadosGemini += confGemini.length;
                  console.log(`   ✓ [Gemini Lote ${Math.floor(i / CHUNK_GEMINI) + 1}] ${confGemini.length} productos guardados.`);
                }
              }
            }
            await new Promise(r => setTimeout(r, 4000));
          } catch (eGemini) {
            console.warn(`   ⚠️ Error en lote Gemini: ${eGemini.message}`);
          }
        }
      } else {
        console.warn('⚠️ GEMINI_API_KEY no configurada o sin cuota; omitiendo fase 2.');
      }
    }

    const dur = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log('==================================================================');
    console.log(`🎉 [NORMALIZACIÓN EXHAUSTIVA COMPLETADA EN ${dur}s]`);
    console.log(`   Total productos escaneados  : ${totalEscaneados}`);
    console.log(`   Actualizados por Heurística : ${totalActualizadosHeuristica}`);
    console.log(`   Actualizados por Gemini     : ${totalActualizadosGemini}`);
    console.log(`   Pendientes sin detectar     : ${noDetectadosList.length - totalActualizadosGemini}`);
    console.log('==================================================================');

    return {
      success: true,
      totalEscaneados,
      totalActualizadosHeuristica,
      totalActualizadosGemini,
      pendientesNoDetectados: Math.max(0, noDetectadosList.length - totalActualizadosGemini),
      durationSeconds: dur
    };
  }

  /**
   * Alias de compatibilidad
   */
  static async ejecutarLoteHeuristico(maxLimit = 2000, supabaseClient = null) {
    return ProductNormalizer.ejecutarHeuristicaCompleta({ supabaseClient });
  }
}

module.exports = ProductNormalizer;
