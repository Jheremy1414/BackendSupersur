const { procesarChat } = require('./src/ai/chatbotService');

async function test() {
  console.log('🤖 Probando Chatbot Super Sursito con Supabase y Gemini 3.8 Flash...');
  const res = await procesarChat({
    mensaje: '¿Dónde está el pan y cuánto cuesta?',
    ubicacionKiosco: 'Entrada Principal'
  });

  console.log('\n--- RESPUESTA DEL ASISTENTE ---');
  console.log(res.respuesta);
  console.log('\n--- MODO ---');
  console.log(res.modo);
  console.log('\n--- PRODUCTOS ENCONTRADOS ---');
  console.log(res.productos);

  process.exit(0);
}

test().catch(e => {
  console.error('Error:', e);
  process.exit(1);
});
