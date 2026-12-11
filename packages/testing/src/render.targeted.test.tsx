/**
 * Targeted re-render: a state change re-renders only the component that owns
 * the state (and its subtree), not the whole tree from the root.
 */
import { describe, it, expect } from "vitest"
import { render } from "./render.js"
import { useInput, useState } from "@termuijs/jsx"

let parentRenders = 0
let siblingRenders = 0

function Sibling() {
    siblingRenders++
    const [n] = useState(7)
    return <text>sib {n}</text>
}

function Child() {
    const [count, setCount] = useState(0)
    useInput((input: string) => {
        if (input === "+") setCount((c: number) => c + 1)
    })
    return <text>child {count}</text>
}

function Parent() {
    parentRenders++
    return (
        <box flexDirection="column">
            <Sibling />
            <Child />
        </box>
    )
}

describe("targeted re-render", () => {
    it("re-renders only the component whose state changed", () => {
        parentRenders = 0
        siblingRenders = 0
        const screen = render(<Parent />)
        const siblingWidget = screen.getByText("sib 7")
        expect(siblingWidget).toBeTruthy()
        expect(parentRenders).toBe(1)
        expect(siblingRenders).toBe(1)

        screen.pressKey("+")
        screen.pressKey("+")

        expect(screen.renderToString()).toContain("child 2")
        expect(screen.renderToString()).toContain("sib 7")
        // Neither the parent nor the sibling ran again, and the sibling's widget survived.
        expect(parentRenders).toBe(1)
        expect(siblingRenders).toBe(1)
        expect(screen.getByText("sib 7")).toBe(siblingWidget)
    })
})
