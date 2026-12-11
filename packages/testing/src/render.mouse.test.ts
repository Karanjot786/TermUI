import { describe, it, expect, vi } from "vitest";
import { Box } from "@termuijs/widgets";
import { createElement } from "@termuijs/jsx";
import { render } from "./render.js";

describe("mouse target resolution", () => {
    it("bubbles mouse events from the deepest matching widget", () => {
        // render() reconciles a VNode into a real Widget tree, so the tree under
        // test has to be built through createElement() rather than by constructing
        // Widget instances directly (those never enter the reconciled tree).
        // An outer <box> with a single nested <box> child reconciles into two
        // Box widgets. Both grow to fill the screen (an empty box has no content
        // height), so the two widgets fully overlap.
        const t = render(createElement("box", { flexGrow: 1 }, createElement("box", { flexGrow: 1 })));

        const parent = (t.container as any)._children[0] as Box; // as any: Widget._children is protected; needed to reach the reconciled widget under test
        const child = (parent as any)._children[0] as Box; // as any: Widget._children is protected; needed to reach the reconciled child widget under test

        const parentMouse = vi.fn();
        const childMouse = vi.fn();

        parent.events.on("mouse", parentMouse);
        child.events.on("mouse", childMouse);

        t.fireMouse(5, 5);

        expect(childMouse).toHaveBeenCalledTimes(1);
        expect(parentMouse).toHaveBeenCalledTimes(1);
    });

    it("stops bubbling when a mouse handler stops propagation", () => {
        const t = render(createElement("box", { flexGrow: 1 }, createElement("box", { flexGrow: 1 })));

        const parent = (t.container as any)._children[0] as Box; // as any: Widget._children is protected; needed to reach the reconciled widget under test
        const child = (parent as any)._children[0] as Box; // as any: Widget._children is protected; needed to reach the reconciled child widget under test

        const parentMouse = vi.fn();
        const childMouse = vi.fn((event: any) => event.stopPropagation());

        parent.events.on("mouse", parentMouse);
        child.events.on("mouse", childMouse);

        t.fireMouse(5, 5);

        expect(childMouse).toHaveBeenCalledTimes(1);
        expect(parentMouse).not.toHaveBeenCalled();
    });
});
