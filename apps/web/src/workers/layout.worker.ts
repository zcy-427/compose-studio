import ELK, { type ElkNode } from 'elkjs/lib/elk.bundled.js'

self.onmessage = async ({ data }: MessageEvent<ElkNode>) => {
  try {
    const result = await new ELK().layout({
      ...data, layoutOptions: { 'elk.algorithm': 'layered', 'elk.direction': 'DOWN',
        'elk.layered.spacing.nodeNodeBetweenLayers': '66', 'elk.spacing.nodeNode': '38',
        'elk.spacing.componentComponent': '66' }
    })
    self.postMessage(result.children?.map(({ x, y }) => ({ x, y })))
  } catch {
    self.postMessage(null)
  }
  self.close()
}
