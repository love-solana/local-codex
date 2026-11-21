import { create } from 'zustand'
import type { ServiceName, ServicesState } from '@shared/ipc'
import { classifyChatError } from '@shared/chat-errors'

interface ServicesStore {
  state: ServicesState | null
  setState(state: ServicesState): void
}

export const useServices = create<ServicesStore>((set) => ({
  state: null,
  setState: (state) => set({ state })
}))

let started = false

export function startServicesSync(): void {
  if (started) return
  started = true
  const { setState } = useServices.getState()
  window.desktop.services.getState().then(setState)
  window.desktop.services.onState(setState)
}

const NO_SERVICES: ServicesState['services'] = []

export function useServiceList(): ServicesState['services'] {
  return useServices((s) => s.state?.services ?? NO_SERVICES)
}

export function useServiceRunning(name: ServiceName): boolean {
  return useServices((s) => s.state?.services.find((x) => x.name === name)?.state === 'running')
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

async function request<T>(base: 'backendUrl' | 'agentUrl', path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const state = useServices.getState().state
  const url = state?.[base]
  if (!state || !url) throw new ApiError(503, 'Services are still starting')
  const res = await fetch(`${url}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${state.uiToken}`,
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body)
  })
  const text = await res.text()
  const data = text ? JSON.parse(text) : null
  if (!res.ok) {
    const failure = classifyChatError(typeof data?.error === 'string' ? data.error : { status: res.status, message: data?.error?.message ?? `Request failed (${res.status})` })
    throw new ApiError(res.status, failure.message)
  }
  return data as T
}

export const backendApi = <T>(path: string, init?: { method?: string; body?: unknown }) => request<T>('backendUrl', path, init)
export const agentApi = <T>(path: string, init?: { method?: string; body?: unknown }) => request<T>('agentUrl', path, init)
