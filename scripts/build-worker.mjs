import { spawnSync } from 'node:child_process'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const result = spawnSync('uv', ['run', '--project', path.join(root, 'worker'), '--with', 'pyinstaller', 'python', '-m', 'PyInstaller',
  '--noconfirm', '--clean', '--onedir', '--console', '--name', 'ebb-worker',
  '--distpath', path.join(root, 'worker/runtime'), '--workpath', path.join(root, 'worker/build'), '--specpath', path.join(root, 'worker'),
  '--collect-all', 'pandas', '--collect-all', 'numpy', '--collect-all', 'openpyxl', '--collect-all', 'lxml', '--collect-submodules', 'uvicorn',
  '--copy-metadata', 'pandas', '--copy-metadata', 'numpy', '--copy-metadata', 'openpyxl',
  path.join(root, 'worker/main.py')], { cwd: root, stdio: 'inherit', windowsHide: true,
  env: { ...process.env, UV_PROJECT_ENVIRONMENT: path.join(root, 'worker/.venv-build') } })
if (result.error) throw new Error(`Could not build the bundled Python worker. Install uv, then retry. ${result.error.message}`)
process.exitCode = result.status ?? 1
