const { runSync } = require('./src/sync/syncService');

const force = process.argv.includes('--force');

runSync({ force })
  .then((result) => {
    console.log('✅ Proceso terminado exitosamente:', result);
    process.exit(0);
  })
  .catch((err) => {
    console.error('❌ Error fatal en el proceso de sincronización:', err.message);
    process.exit(1);
  });
