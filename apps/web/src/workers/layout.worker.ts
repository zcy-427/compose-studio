import ELK, { type ElkNode } from 'elkjs/lib/elk.bundled.js'

self.onmessage = async ({ data }: MessageEvent<ElkNode & { direction: 'DOWN' | 'RIGHT' }>) => {
  try {
    const result = await new ELK().layout({
      ...data, layoutOptions: { 'elk.algorithm': 'layered', 'elk.direction': data.direction,
        'elk.layered.spacing.nodeNodeBetweenLayers': '66', 'elk.spacing.nodeNode': '38',
        'elk.spacing.componentComponent': '66' }
    })
    self.postMessage(Object.fromEntries((result.children ?? []).map(({ id, x, y }) => [id, { x, y }])))
  } catch {
    self.postMessage(null)
  }
  self.close()
}
