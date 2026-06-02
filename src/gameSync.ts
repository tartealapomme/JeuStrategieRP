import type { GameSnapshot } from './gameTypes'

const CHANNEL_NAME = 'jeustrategie-sync'

export type GameSyncMessage =
  | { type: 'snapshot'; tabId: string; gameId: string; version: number; snapshot: GameSnapshot }
  | { type: 'refresh'; tabId: string; gameId: string }

export function createTabId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

export class GameSyncChannel {
  private channel: BroadcastChannel
  private tabId: string
  private onSnapshot: (gameId: string, version: number, snapshot: GameSnapshot) => void
  private onRefreshRequest: (gameId: string) => void

  constructor(
    tabId: string,
    handlers: {
      onSnapshot: (gameId: string, version: number, snapshot: GameSnapshot) => void
      onRefreshRequest: (gameId: string) => void
    },
  ) {
    this.tabId = tabId
    this.onSnapshot = handlers.onSnapshot
    this.onRefreshRequest = handlers.onRefreshRequest
    this.channel = new BroadcastChannel(CHANNEL_NAME)
    this.channel.onmessage = (event: MessageEvent<GameSyncMessage>) => {
      const message = event.data
      if (message.tabId === this.tabId) return
      if (message.type === 'snapshot') this.onSnapshot(message.gameId, message.version, message.snapshot)
      if (message.type === 'refresh') this.onRefreshRequest(message.gameId)
    }
  }

  publishSnapshot(gameId: string, version: number, snapshot: GameSnapshot) {
    const message: GameSyncMessage = { type: 'snapshot', tabId: this.tabId, gameId, version, snapshot }
    this.channel.postMessage(message)
  }

  requestRefresh(gameId: string) {
    const message: GameSyncMessage = { type: 'refresh', tabId: this.tabId, gameId }
    this.channel.postMessage(message)
  }

  close() {
    this.channel.close()
  }
}
