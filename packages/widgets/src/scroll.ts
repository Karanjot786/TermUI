/**
 * State of a spring-driven scroll animation.
 */
export interface ScrollSpringState {
    /** Current scroll offset. */
    position: number;
    /** Current scroll velocity. */
    velocity: number;
}

/**
 * Advance a scroll spring by `dt` seconds toward `target`.
 *
 * Uses a damped-spring model (stiffness 0.15, damping 0.8) so scrolling eases
 * into place instead of snapping. Pure and allocation-light.
 */
export const calculateSpringScroll = (
    current: ScrollSpringState,
    target: number,
    dt: number = 1/60
): ScrollSpringState => {
    const stiffness = 0.15;
    const damping = 0.8;
    
    const displacement = current.position - target;
    const springForce = -stiffness * displacement;
    const dampingForce = -damping * current.velocity;
    
    const newVelocity = current.velocity + (springForce + dampingForce) * dt;
    const newPosition = current.position + newVelocity * dt;
    
    return { position: newPosition, velocity: newVelocity };
};

/**
 * Clamp `value` into `[min, max]`. Equivalent to `Math.max(min, Math.min(max, value))`.
 */
export const clamp = (value: number, min: number, max: number): number =>
    Math.max(min, Math.min(max, value));

/**
 * Compute the scroll offset that keeps a row visible in a viewport.
 *
 * `top` is the row's start offset and `size` its height in rows (default 1).
 * The scroll offset is only changed when the row is outside the viewport,
 * and never goes below 0.
 */
export const ensureVisible = (
    top: number,
    scroll: number,
    viewport: number,
    size: number = 1,
): number => {
    let next = scroll;
    if (top < next) {
        next = top;
    } else if (top + size > next + viewport) {
        next = top + size - viewport;
    }
    return Math.max(0, next);
};
