import * as React from 'react'

let canvas: CanvasRenderingContext2D | null | undefined

/** The first of `options` (longest first) that fits inside an input at its current width, else the last. */
export function useFittingText(ref: React.RefObject<HTMLInputElement | null>, ...options: string[]): string {
  const [at, setAt] = React.useState(0)
  const key = options.join('\n')
  React.useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      canvas ??= document.createElement('canvas').getContext('2d')
      if (!canvas) return
      const style = getComputedStyle(el)
      canvas.font = style.font
      const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 1
      const texts = key.split('\n')
      const fits = texts.findIndex((text) => canvas!.measureText(text).width <= room)
      setAt(fits < 0 ? texts.length - 1 : fits)
    }
    measure()
    void document.fonts?.ready.then(measure)
    const size = new ResizeObserver(measure)
    size.observe(el)
    return () => size.disconnect()
  }, [ref, key])
  return options[Math.min(at, options.length - 1)]
}
