export interface GeneratedDataFile {
  chatId: string
  name: string
  size: number
}

export interface DataAnalysisResult {
  kind: 'data-analysis'
  chatId: string
  exit_code: number
  stdout: string
  stderr: string
  timed_out: boolean
  duration_ms: number
  files: GeneratedDataFile[]
}

export const isDataFile = (name: string) => /\.(csv|tsv|xlsx|xlsm|xltx|xltm)$/i.test(name)
export const validChatId = (id: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(id)
