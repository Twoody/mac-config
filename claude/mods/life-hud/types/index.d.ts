// One detail of a row; `tone` colors it, absent it is dim.
export type Item = { text: string; tone?: 'error' | 'warning' | 'success' }
// A header (`Claude Routines`) and its details.
export type Row = { label: string; items: Item[] }
export type Section = 'claude' | 'local' | 'life' | 'apps' | 'tracking' | 'sources'

declare module 'claude-code' {
  interface PluginState {
    'life-hud': { rows: Partial<Record<Section, Row>> }
  }
}
