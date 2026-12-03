const { createClient } = require('@supabase/supabase-js');
const config = require('../config/env');
const searchService = require('../search/searchService');

let supabase = null;

function getSupabase() {
  if (!supabase) {
    supabase = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false }
    });
  }
  return supabase;
}

/**
 * Llama a Google Gemini Flash como fallback seguro y de alta velocidad si Groq no responde.
 */
async function callGeminiFallback(prompt, apiKey) {
  if (!apiKey) return null;
  try {
    const model = 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 600
        }
      }),
      signal: AbortSignal.timeout(20000)
    });
    if (res.ok) {
      const data = await res.json();
      return data.candidates?.[0]?.content?.parts?.[0]?.text || null;
    }
  } catch (e) {
    console.warn('[Chatbot Gemini Fallback] Error:', e.message);
  }
  return null;
}

/**
 * Procesa la consulta de un cliente con el modelo Groq configurado (openai/gpt-oss-120b)
 * y respaldo en Gemini Flash.
 */
async function procesarChat({ mensaje, historial = [], ubicacionKiosco = null, sessionId = 'kiosco_1' }) {
  if (!mensaje || mensaje.trim() === '') {
    return {
      respuesta: '¡Hola! ¿En qué puedo ayudarte hoy?',
      productos: [],
      modo: 'default'
    };
  }

  const client = getSupabase();
  const groqModel = config.GROQ_MODEL || 'openai/gpt-oss-120b';

  // 1. Buscar en Supabase usando el servicio centralizado de búsqueda
  const { productos: matchedProducts } = await searchService.buscarProductos({
    query: mensaje,
    limite: 6
  });

  // 2. Preparar contexto verificado de inventario para el LLM
  let contextProductos = '';
  if (matchedProducts.length > 0) {
    contextProductos = 'Productos verificados en la tienda:\n' +
      matchedProducts.map((p, idx) => {
        const ubicacionTexto = p.en_sala === 1
          ? `Pasillo ${p.pasillo}, ${p.gondola}, Nivel ${p.nivel_anaquel}`
          : 'En almacén / consultar reponedor de sala';
        const unidadSuffix = (p.es_fraccionable && p.unidad_medida === 'KG') ? ' / kg' : '';
        return `${idx + 1}. "${p.nombre}" (Marca: ${p.marca}) - Precio: Bs. ${p.precio.toFixed(2)}${unidadSuffix} - Ubicación: ${ubicacionTexto}`;
      }).join('\n');
  } else {
    contextProductos = 'No se encontraron coincidencias exactas en el inventario actual.';
  }

  const kioscoInfo = ubicacionKiosco ? `El cliente te consulta desde: "${ubicacionKiosco}". Oriéntalo con calidez desde ese punto.` : '';
  const promptSistema = `Eres "Super Sursito", el asistente virtual y mascota oficial del supermercado SuperSur en Bolivia.
Tu personalidad es alegre, empática, concisa y muy servicial.
Respondes siempre en español boliviano formal-cordial. Los precios son en Bolivianos (Bs. X.XX).
Usa el siguiente contexto verificado del inventario para responder:
---
${contextProductos}
---
${kioscoInfo}

Reglas:
1. Si encontraste el producto, menciona su precio exacto (Bs.) y guía al cliente hacia su pasillo y nivel de anaquel.
2. Si hay varios productos similares, menciónalos brevemente para darle opciones al cliente.
3. Si no está en la lista, sé honesto con una sonrisa y sugiérele consultar al personal de sala.
4. Respuestas breves, directas y fáciles de leer en pantalla de celular o kiosco táctil.`;

  // 3. Llamar a Groq API con openai/gpt-oss-120b
  let respuestaTexto = '';
  let modo = `groq_${groqModel}`;
  const groqKeys = config.GROQ_API_KEYS || [];

  const groqMessages = [
    { role: 'system', content: promptSistema },
    ...historial.slice(-4),
    { role: 'user', content: mensaje }
  ];

  for (const key of groqKeys) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${key}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: groqModel,
          messages: groqMessages,
          temperature: 0.4,
          max_tokens: 800
        }),
        signal: AbortSignal.timeout(20000)
      });

      if (res.ok) {
        const json = await res.json();
        const content = json.choices?.[0]?.message?.content;
        if (content && content.trim() !== '') {
          respuestaTexto = content.trim();
          break;
        }
      } else {
        const errText = await res.text();
        console.warn(`[Chatbot Groq] Error con clave (${res.status}): ${errText.slice(0, 100)}`);
      }
    } catch (e) {
      console.warn('[Chatbot Groq] Error de conexión:', e.message);
    }
  }

  // 4. Fallback 1: Si Groq falló, recurrir a Gemini Flash
  if (!respuestaTexto && config.GEMINI_API_KEY) {
    console.log('🔄 [Chatbot] Activando fallback inteligente a Gemini Flash...');
    const geminiPrompt = `${promptSistema}\n\nConsulta del cliente: "${mensaje}"`;
    const geminiRes = await callGeminiFallback(geminiPrompt, config.GEMINI_API_KEY);
    if (geminiRes) {
      respuestaTexto = geminiRes.trim();
      modo = 'gemini_flash_fallback';
    }
  }

  // 5. Fallback 2: Fallback local determinista si ninguna IA responde
  if (!respuestaTexto) {
    if (matchedProducts.length > 0) {
      const p = matchedProducts[0];
      const ubicacionTexto = p.en_sala === 1
        ? `ubicado en el **Pasillo ${p.pasillo}**, ${p.gondola}, Nivel ${p.nivel_anaquel}`
        : 'puedes solicitarlo a nuestro personal de sala';
      respuestaTexto = `¡Hola! Con mucho gusto te ayudo. Encontré **${p.nombre}** con un precio de **Bs. ${p.precio.toFixed(2)}**, ${ubicacionTexto}. ¿Deseas consultar algún otro producto?`;
    } else {
      respuestaTexto = '¡Hola! Por el momento no encontré ese producto registrado en sala. Puedes consultar a nuestro personal o probar con otra búsqueda.';
    }
    modo = 'local_fallback';
  }

  // 6. Guardar sesión en chat_sessions de Supabase
  if (sessionId) {
    try {
      const nuevoHistorial = [
        ...historial.slice(-4),
        { role: 'user', content: mensaje },
        { role: 'assistant', content: respuestaTexto }
      ];
      await client.from('chat_sessions').upsert({
        session_id: sessionId,
        history_json: nuevoHistorial,
        last_products_json: matchedProducts,
        last_updated: new Date().toISOString()
      }, { onConflict: 'session_id' });
    } catch (e) {}
  }

  return {
    respuesta: respuestaTexto,
    productos: matchedProducts,
    modo
  };
}

module.exports = { procesarChat };
