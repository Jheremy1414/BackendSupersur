process.env.TZ = process.env.TZ || 'America/La_Paz';
require('dotenv').config();

module.exports = {
  PORT: process.env.PORT || 3000,
  TIMEZONE: 'America/La_Paz',
  
  // Supabase
  SUPABASE_URL: process.env.SUPABASE_URL || '',
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  
  // ERP (Netamente IBM Informix en Producción)
  ERP_DRIVER: process.env.ERP_DRIVER || 'informix', // 'informix' | 'none'
  INFORMIX_CONNECTION_STRING: process.env.DB_CONNECTION_STRING || '',

  // Configuración de sincronización dinámica
  SYNC_INTERVAL_MINUTES: Number(process.env.SYNC_INTERVAL_MINUTES || 30),
  FAST_PRICE_SYNC_MINUTES: Number(process.env.FAST_PRICE_SYNC_MINUTES || 3),
  SYNC_ACTIVITY_DAYS: Number(process.env.SYNC_ACTIVITY_DAYS || 540),
  BATCH_SIZE: Number(process.env.BATCH_SIZE || 500),

  // Normalización con Gemini (POOL MULTI-KEY Y CUOTA DINÁMICA)
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
  GEMINI_API_KEYS: [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY1,
    process.env.GEMINI_API_KEY2,
    process.env.GEMINI_API_KEY3,
    process.env.GEMINI_API_KEY4,
    process.env.GEMINI_API_KEY5
  ].filter(Boolean),
  NIGHTLY_AI_CRON: process.env.NIGHTLY_AI_CRON || '0 2 * * *',
  GEMINI_BATCH_SIZE: Number(process.env.GEMINI_BATCH_SIZE !== undefined ? process.env.GEMINI_BATCH_SIZE : 0),

  // Groq API (EXCLUSIVO PARA CHATBOT)
  GROQ_API_KEYS: [
    process.env.GROQ_API_KEY,
    process.env.GROQ_API_KEY1,
    process.env.GROQ_API_KEY2,
    process.env.GROQ_API_KEY3
  ].filter(Boolean),
  GROQ_MODEL: process.env.GROQ_MODEL || 'openai/gpt-oss-120b'
};

