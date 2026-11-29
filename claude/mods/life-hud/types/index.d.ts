export type Row = { text: string; isBad: boolean }

declare module 'claude-code' {
  interface PluginState {
    'life-hud': { routines: Row | null; due: string | null }
  }
}
