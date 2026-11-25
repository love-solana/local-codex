/** Schedule UI and run history are fetched separately; providers receive only a receipt. */
export function scheduleReceipt(output: unknown) {
  const value = output && typeof output === 'object' ? output as Record<string, unknown> : {}
  return { created: value.created === true, jobId: typeof value.jobId === 'string' ? value.jobId : null }
}
