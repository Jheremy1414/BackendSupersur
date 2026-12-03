const { createClient } = require('@supabase/supabase-js');
const config = require('./src/config/env');

const supabase = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false }
});

async function resetStockToZero() {
  console.log('==================================================================');
  console.log('🔄 [RESETEO DE STOCK] PONIENDO TODO EL STOCK EN 0 EN SUPABASE...');
  console.log('==================================================================');

  let totalReseteados = 0;
  const BATCH_SIZE = 1000;

  while (true) {
    // Buscar artículos que aún tengan stock_total > 0 o stock_comprometido > 0 o distinto de 0
    const { data, error } = await supabase
      .from('productos')
      .select('codigo')
      .or('stock_total.neq.0,stock_comprometido.neq.0')
      .limit(BATCH_SIZE);

    if (error) {
      console.error('❌ Error consultando productos:', error.message);
      break;
    }

    if (!data || data.length === 0) {
      break; // Ya no quedan productos con stock diferente de 0
    }

    const codigos = data.map(p => p.codigo);
    const { error: errUpd } = await supabase
      .from('productos')
      .update({ stock_total: 0, stock_comprometido: 0 })
      .in('codigo', codigos);

    if (errUpd) {
      console.error('❌ Error actualizando lote a 0:', errUpd.message);
      break;
    }

    totalReseteados += codigos.length;
    console.log(`   ✓ ${totalReseteados} productos actualizados a stock 0...`);
  }

  console.log('==================================================================');
  console.log(`✅ [COMPLETADO] Total de artículos con stock reseteado a 0: ${totalReseteados}`);
  console.log('==================================================================');
}

resetStockToZero().then(() => process.exit(0)).catch(err => {
  console.error('Error fatal:', err);
  process.exit(1);
});
