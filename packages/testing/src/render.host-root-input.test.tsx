/**
 * fireKey reaches useInput handlers when the element passed to render() is a
 * host element (a <box>) rather than a component. Such a root has no fiber of
 * its own, so input must be routed to the components below it.
 */
import { describe, it, expect } from "vitest"
import { render } from "./render.js"
import { useInput, useState } from "@termuijs/jsx"

function Toggle({ id }: { id: string }) {
    const [on, setOn] = useState(false)
    useInput((key: string) => {
        if (key === "space") setOn((v: boolean) => !v)
    })
    return <text>{`${id} ${on ? "ON" : "OFF"}`}</text>
}

describe("render(): input under a host root", () => {
    it("updates a component nested in a root <box>", () => {
        const t = render(
            <box>
                <Toggle id="a" />
            </box>,
        )
        expect(t.lastFrame()[0]).toBe("a OFF")
        t.fireKey("space")
        expect(t.lastFrame()[0]).toBe("a ON")
        t.fireKey("space")
        expect(t.lastFrame()[0]).toBe("a OFF")
        t.unmount()
    })

    it("reaches every top-level component under nested host elements", () => {
        const t = render(
            <box flexDirection="column">
                <Toggle id="a" />
                <box>
                    <Toggle id="b" />
                </box>
            </box>,
        )
        t.fireKey("space")
        expect(t.lastFrame().slice(0, 2)).toEqual(["a ON", "b ON"])
        t.unmount()
    })
})
