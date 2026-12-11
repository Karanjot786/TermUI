// ─────────────────────────────────────────────────────
// @termuijs/jsx — useElementSize
//
// Hook to track the size of a widget element.
// Returns a ref to attach to the widget and the current size.
//
// Usage:
//   function MyComponent() {
//       const [ref, { width, height }] = useElementSize();
//       return <Box ref={ref}>Size: {width}x{height}</Box>;
//   }
// ─────────────────────────────────────────────────────

import { useEffect, useRef, useState } from '../hooks.js';

// Minimal structural shape this hook needs. Avoids importing the Widget
// base from @termuijs/widgets, which would create a jsx -> widgets cycle.
// Widgets emit 'resize' on their event emitter when layout changes their size.
interface SizedWidget {
    rect?: { width: number; height: number };
    events?: {
        on(event: 'resize', cb: () => void): unknown;
        off(event: 'resize', cb: () => void): void;
    };
}
type Widget = SizedWidget;

export interface ElementSize {
    width: number;
    height: number;
}

/**
 * useElementSize — track the size of a widget element.
 *
 * ```tsx
 * function ResizableBox() {
 *     const [ref, { width, height }] = useElementSize();
 *     return <Box ref={ref}>Size: {width}x{height}</Box>;
 * }
 * ```
 */
export function useElementSize(): [{ current: Widget | null }, ElementSize] {
    const widgetRef = useRef<Widget | null>(null);
    const [size, setSize] = useState<ElementSize>({ width: 0, height: 0 });

    // No deps: a re-render can attach the ref to a freshly built widget, so
    // resubscribe to whichever widget the ref holds after every render.
    useEffect(() => {
        const widget = widgetRef.current;
        if (!widget) return;

        const updateSize = () => {
            const rect = widget.rect;
            if (!rect) return;
            const { width, height } = rect;
            // Same size keeps the same object, so useState skips the re-render.
            setSize(prev => (prev.width === width && prev.height === height ? prev : { width, height }));
        };

        // A widget built by this render is not laid out yet (0x0): wait for its
        // 'resize' instead of reporting 0x0 and re-rendering back and forth.
        if (widget.rect && (widget.rect.width > 0 || widget.rect.height > 0)) updateSize();
        widget.events?.on('resize', updateSize);
        return () => widget.events?.off('resize', updateSize);
    });

    return [widgetRef, size];
}
