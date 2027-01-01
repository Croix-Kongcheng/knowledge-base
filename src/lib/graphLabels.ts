import type { ECharts, graphic } from 'echarts/core'

type GraphText = InstanceType<typeof graphic.Text>

const MIN_ZOOM = 0.15
const MAX_ZOOM = 6
const LABEL_START_ZOOM = 1.4
const LABEL_FULL_ZOOM = 2.6

function labelProgress(zoom: number) {
  const amount = Math.max(0, Math.min(1, (zoom - LABEL_START_ZOOM) / (LABEL_FULL_ZOOM - LABEL_START_ZOOM)))
  return amount * amount * (3 - 2 * amount)
}

/** Animate attached text only; roaming keeps ECharts' existing force layout. */
export function createGraphLabels(instance: ECharts, canvas: HTMLElement) {
  let labels: GraphText[] = []
  let zoom = 1
  let enabled = true
  let description = ''
  let progress = 0
  let target = 0
  let frame = 0
  let lastTime = 0
  let layoutTimer = 0
  let lastPositions = ''
  let disposed = false
  let layoutActive = false
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const fontSize = () => 7.5 + 4.5 * progress

  const describe = () => {
    canvas.setAttribute('aria-label', `${description}当前缩放 ${Math.round(zoom * 100)}%。拖动节点，滚轮缩放，点击节点打开知识库文档。`)
  }

  const paint = () => {
    for (const label of labels) {
      // Preserve ECharts' emphasis/blur and collision visibility. Changing an
      // active style directly otherwise leaves its saved normal state stale.
      const states = label.currentStates?.slice() || []
      if (states.length) label.clearStates(true)
      label.setStyle({ fontSize: fontSize(), opacity: 0.7 * progress })
      const emphasis = label.ensureState('emphasis')
      emphasis.style = { ...emphasis.style, fontSize: 12, opacity: 1 }
      emphasis.ignore = false
      const blur = label.ensureState('blur')
      blur.style = { ...blur.style, fontSize: fontSize(), opacity: 0.08 * progress }
      if (states.length) label.useStates(states, true)
    }
  }

  const layout = () => {
    // Compute collisions in normal state, then reapply hover/adjacency styles.
    // Otherwise emphasis can overwrite the normal visibility saved by zrender.
    const states = labels.map(label => label.currentStates?.slice() || [])
    labels.forEach((label, index) => { if (states[index].length) label.clearStates(true) })
    paint()
    layoutActive = true
    try { instance.updateLabelLayout() }
    finally { layoutActive = false }
    labels.forEach((label, index) => { if (states[index].length) label.useStates(states[index], true) })
  }

  const animate = (now: number) => {
    frame = 0
    if (disposed) return
    const elapsed = Math.min(64, Math.max(0, now - lastTime))
    lastTime = now
    progress += (target - progress) * (1 - Math.exp(-elapsed / 45))
    if (Math.abs(target - progress) < 0.002) progress = target
    paint()
    if (progress !== target) frame = requestAnimationFrame(animate)
    else if (!layoutTimer) layout()
  }

  const transition = () => {
    target = enabled ? labelProgress(zoom) : 0
    if (reducedMotion.matches) {
      cancelAnimationFrame(frame)
      frame = 0
      progress = target
      paint()
      layout()
    } else if (!frame && progress !== target) {
      lastTime = performance.now()
      frame = requestAnimationFrame(animate)
    }
  }

  const onRoam = (event: unknown) => {
    const amount = (event as { zoom?: number }).zoom
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return
    // Native roam actions supply a relative scale. Apply the same bounds as
    // the series, without copying up to 800 notes through getOption per wheel.
    zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * amount))
    describe()
    transition()
    // ECharts also updates text on native zoom. Reapply emphasis even when the
    // labels are already fully hidden or visible and no fade needs to run.
    paint()
    if (progress > 0 || target > 0) scheduleLayout()
  }

  const positions = () => Array.from({ length: Math.min(16, labels.length) }, (_, index) => {
    const label = labels[Math.floor(index * labels.length / Math.min(16, labels.length))]
    const transform = label.getComputedTransform()
    return transform ? `${Math.round(transform[4])},${Math.round(transform[5])}` : ''
  }).join(';')

  const scheduleLayout = () => {
    if (disposed || layoutTimer) return
    // Force layout and panning can still move labels after the last wheel.
    // Recheck collisions only while geometry changes, never on every fade frame.
    layoutTimer = window.setTimeout(() => {
      layoutTimer = 0
      if (disposed) return
      layout()
      lastPositions = positions()
    }, 120)
  }

  const onRendered = () => {
    if (disposed || layoutTimer || progress === 0) return
    const next = positions()
    if (next === lastPositions) return
    lastPositions = next
    scheduleLayout()
  }

  instance.on('graphRoam', onRoam)
  instance.getZr().on('rendered', onRendered)

  return {
    // Keep ECharts' native zoom pass lightweight; our throttled pass checks
    // collisions once at the current animated font size.
    layoutOptions: () => ({ hideOverlap: layoutActive, fontSize: fontSize() }),
    refresh(showLabels = enabled, accessibleDescription = description) {
      enabled = showLabels
      description = accessibleDescription
      labels = []
      instance.getZr().storage.traverse(element => {
        const label = element.getTextContent()
        if (label && typeof label.style.text === 'string' && label.style.text) labels.push(label)
      })
      const series = instance.getOption().series as { zoom?: number }[] | undefined
      zoom = series?.[0]?.zoom ?? 1
      lastPositions = ''
      describe()
      layout()
      transition()
    },
    dispose() {
      disposed = true
      cancelAnimationFrame(frame)
      clearTimeout(layoutTimer)
      instance.off('graphRoam', onRoam)
      instance.getZr().off('rendered', onRendered)
      labels = []
    },
  }
}
