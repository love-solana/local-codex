function read(key: string): string {
  return process.env[key]?.trim() ?? ''
}

export const env = {
  dataDir: read('EBB_DATA_DIR'),
  filesDir: read('EBB_FILES_DIR'),
  uiToken: read('EBB_UI_TOKEN'),
  internalToken: read('EBB_INTERNAL_TOKEN'),
  backendUrl: read('EBB_BACKEND_URL').replace(/\/$/, ''),
  bridgeUrl: read('EBB_BRIDGE_URL').replace(/\/$/, ''),
  workerUrl: read('EBB_WORKER_URL').replace(/\/$/, '')
}
