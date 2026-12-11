declare module 'cytoscape' {
  export interface Point { x: number; y: number }
  export interface GraphElement { data: Record<string, string | number>; position?: Point; classes?: string }
  export interface GraphStyle { selector: string; style: Record<string, string | number> }
  export interface AnimationProperties { position?: Point; style?: Record<string, number>; zoom?: number; pan?: Point }
  export interface AnimationOptions { duration: number; easing?: string; queue?: boolean; complete?: () => void }
  export interface Element {
    id(): string
    data(key: string): string | number
    data(values: Record<string, string | number>): void
    position(): Point
    position(value: Point): void
    addClass(value: string): void
    removeClass(value: string): void
  }
  export interface Layout { run(): void; stop(): void }
  export interface Collection {
    length: number
    boundingBox(): { x1: number; y1: number; w: number; h: number }
    forEach(callback: (element: Element) => void): void
    addClass(value: string): void
    removeClass(value: string): void
    unselect(): void
    select(): void
    remove(): void
    style(key: string, value: number): void
    removeStyle(key: string): void
    stop(clearQueue?: boolean, jumpToEnd?: boolean): void
    animate(properties: AnimationProperties, options: AnimationOptions): void
  }
  export interface Core {
    destroy(): void
    resize(): void
    pan(): Point
    pan(value: Point): void
    stop(clearQueue?: boolean, jumpToEnd?: boolean): void
    animate(properties: AnimationProperties, options: AnimationOptions): void
    style(styles: GraphStyle[]): void
    zoom(): number
    zoom(level: number): void
    elements(): Collection
    nodes(): Collection
    getElementById(id: string): Collection & Element
    add(elements: GraphElement[]): Collection
    layout(options: Record<string, unknown>): Layout
    batch(callback: () => void): void
    on(event: string, selector: string, listener: (event: { target: Element }) => void): void
    on(event: string, listener: (event: { target: Element | Core }) => void): void
  }
  interface Cytoscape {
    (options: { container: HTMLElement; elements: GraphElement[]; style: GraphStyle[]; layout: Record<string, unknown>; minZoom: number; maxZoom: number; wheelSensitivity: number; selectionType?: string }): Core
    use(extension: unknown): void
  }
  const cytoscape: Cytoscape
  export default cytoscape
}
declare module 'cytoscape-fcose' { const extension: unknown; export default extension }
