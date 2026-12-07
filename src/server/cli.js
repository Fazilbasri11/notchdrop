'use strict';

const { NotchDropServer, DEFAULT_PORT } = require('./transferServer');

async function main() {
  const port = process.env.NOTCHDROP_PORT ? Number(process.env.NOTCHDROP_PORT) : DEFAULT_PORT;
  const saveDir = process.env.NOTCHDROP_SAVE_DIR || undefined;

  const server = new NotchDropServer({ port, saveDir });
  const info = await server.start();

  console.log('===============================================');
  console.log('  NotchDrop High-Speed Wi-Fi LAN Server Ready');
  console.log('===============================================');
  console.log(`  Notch Preview : http://127.0.0.1:${info.port}/notch`);
  console.log(`  iPhone QR URL : ${info.url}`);
  console.log(`  Save Folder   : ${info.saveDir}`);
  console.log('===============================================');

  const shutdown = async () => {
    await server.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start NotchDrop server:', err);
  process.exit(1);
});
