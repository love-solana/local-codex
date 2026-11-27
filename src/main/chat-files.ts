import { constants } from 'node:fs'
import { access, mkdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { validChatId } from '../shared/data-files'

export async function writableFilesRoot(preferred: string, fallback: string): Promise<string> {
  for (const root of [preferred, fallback]) {
    try {
      await mkdir(path.join(root, 'inputs'), { recursive: true })
      await mkdir(path.join(root, 'outputs'), { recursive: true })
      await access(root, constants.W_OK)
      return root
    } catch (error) { if (root === fallback) throw error }
  }
  throw new Error('File storage is unavailable')
}

export async function generatedFilePath(root: string, chatId: string, name: string): Promise<string> {
  if (!root || !validChatId(chatId) || !name || name.includes('\\') || path.isAbsolute(name) || name.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error('Invalid generated file')
  const folder = await realpath(path.join(root, 'outputs', chatId))
  const actualRoot = await realpath(root)
  const folderRelative = path.relative(actualRoot, folder)
  if (folderRelative.startsWith('..') || path.isAbsolute(folderRelative)) throw new Error('Invalid output folder')
  const file = await realpath(path.join(folder, name))
  const relative = path.relative(folder, file)
  if (relative.startsWith('..') || path.isAbsolute(relative) || !(await stat(file)).isFile()) throw new Error('Invalid generated file')
  return file
}
