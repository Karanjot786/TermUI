import { describe, it, expect } from "vitest";
import { createElement as h } from "@termuijs/jsx";
import { render } from "./render.js";

// render() lays the tree out with the real layout engine under the same
// 100%x100% column root as @termuijs/jsx render(). Before intrinsic sizing,
// an auto-height Box laid out to height 0 in a real app and showed nothing,
// while the old test-only layout still showed its text.
describe("render() layout matches the real app", () => {
    it("shows text inside an auto-height column Box", () => {
        const t = render(
            h("Box", { flexDirection: "column" }, h("Text", null, "hello"), h("Text", null, "world")),
            { width: 40, height: 8 },
        );
        const lines = t.lastFrame();
        expect(lines[0]).toContain("hello");
        expect(lines[1]).toContain("world");
        t.unmount();
    });

    it("places a bordered auto-height Box at its content height", () => {
        const t = render(
            h("Box", { flexDirection: "column" },
                h("Box", { border: "single" }, h("Text", null, "inside")),
                h("Text", null, "after"),
            ),
            { width: 20, height: 8 },
        );
        const lines = t.lastFrame();
        expect(lines[1]).toContain("inside");
        expect(lines[3]).toContain("after");
        t.unmount();
    });
});
