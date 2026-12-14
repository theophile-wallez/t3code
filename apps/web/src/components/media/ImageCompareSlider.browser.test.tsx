import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
import { useForkFeatureStore } from "../../forkFeatures/forkFeatureStore";
import ChatMarkdown from "../ChatMarkdown";
import { ImageCompareSlider } from "./ImageCompareSlider";

const TINY_PNG_A =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8AARAwMDAwMABl4BAJ9zL3NAAAAAElFTkSuQmCC";
const TINY_PNG_B =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAAEklEQVR42mNk+M9QzwAEjAwMABmQAQLg4h/MAAAAAElFTkSuQmCC";
const FIXED_EXPIRES_AT = 4_102_444_800_000;
const BEFORE_DIMENSIONS = { width: 400, height: 240 } as const;
const AFTER_DIMENSIONS = { width: 400, height: 200 } as const;

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- stubs asset URL resolution in isolated browser component test, matching upstream markdown browser tests.
vi.mock(import("../../assets/assetUrls"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAssetUrlRefresh: () => async () => null,
    useAssetUrlState: (_envId, resource) => {
      if (!resource || resource._tag !== "media-file") return { _tag: "Loading" as const };
      if (resource.path.includes("missing")) return { _tag: "Failure" as const };
      const isBefore = resource.path.includes("before");
      return {
        _tag: "Success" as const,
        url: isBefore ? TINY_PNG_A : TINY_PNG_B,
        expiresAt: FIXED_EXPIRES_AT,
        imageDimensions: isBefore ? BEFORE_DIMENSIONS : AFTER_DIMENSIONS,
      };
    },
  };
});

const THREAD = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};

describe("ImageCompareSlider", () => {
  it("supports keyboard stepping, double-click reset, side-by-side toggle, and lightbox expand", async () => {
    const onImageExpand = vi.fn();
    await using screen = await render(
      <ImageCompareSlider
        before={{
          alt: "Before: dark mode",
          src: "/tmp/before.png",
          source: { _tag: "WorkspaceFile", path: "/tmp/before.png" },
          copyMarkdown: "![Before: dark mode](/tmp/before.png)",
        }}
        after={{
          alt: "After: dark mode",
          src: "/tmp/after.png",
          source: { _tag: "WorkspaceFile", path: "/tmp/after.png" },
          copyMarkdown: "![After: dark mode](/tmp/after.png)",
        }}
        caption="dark mode"
        threadRef={THREAD}
        onImageExpand={onImageExpand}
      />,
    );

    const slider = screen.container.querySelector('[role="slider"]') as HTMLElement;
    expect(slider).not.toBeNull();
    expect(slider.getAttribute("aria-valuenow")).toBe("50");
    expect(screen.container.querySelector("figcaption")?.textContent).toBe("dark mode");

    // Controls live in a header bar strictly above the stage so the divider never collides with them.
    const toolbar = screen.container.querySelector("[data-image-compare-toolbar]") as HTMLElement;
    const stage = screen.container.querySelector("[data-image-compare-stage]") as HTMLElement;
    expect(toolbar.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      stage.getBoundingClientRect().top + 1,
    );

    slider.focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(slider.getAttribute("aria-valuenow")).toBe("60");

    await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");
    expect(slider.getAttribute("aria-valuenow")).toBe("59");

    await userEvent.dblClick(stage);
    expect(slider.getAttribute("aria-valuenow")).toBe("50");

    // Toggle to side-by-side and back.
    const modeButton = screen.getByRole("button", { name: "Show side by side" });
    await userEvent.click(modeButton);
    expect(screen.container.querySelector("[data-image-compare-side-by-side]")).not.toBeNull();
    expect(screen.container.querySelector('[role="slider"]')).toBeNull();

    // Click lightbox button in toolbar.
    const expandButton = screen.getByRole("button", { name: "Open full-size comparison" });
    await userEvent.click(expandButton);
    expect(onImageExpand).toHaveBeenCalledTimes(1);
    const preview = onImageExpand.mock.calls[0]?.[0];
    expect(preview.images.map((item: { name: string }) => item.name)).toEqual([
      "Before: dark mode",
      "After: dark mode",
    ]);

    await userEvent.click(screen.getByRole("button", { name: "Show compare slider" }));
    expect(screen.container.querySelector('[role="slider"]')).not.toBeNull();
  });

  it("falls back cleanly when one side fails to load", async () => {
    await using screen = await render(
      <ImageCompareSlider
        before={{
          alt: "Before",
          src: "/tmp/missing-before.png",
          source: { _tag: "WorkspaceFile", path: "/tmp/missing-before.png" },
          copyMarkdown: "![Before](/tmp/missing-before.png)",
        }}
        after={{
          alt: "After",
          src: "/tmp/after.png",
          source: { _tag: "WorkspaceFile", path: "/tmp/after.png" },
          copyMarkdown: "![After](/tmp/after.png)",
        }}
        threadRef={THREAD}
      />,
    );

    expect(screen.container.querySelector('[role="slider"]')).toBeNull();
    expect(screen.container.textContent).toContain("Image unavailable");
  });

  it("activates inside ChatMarkdown and degrades to two normal images when the fork switch is off", async () => {
    const markdown =
      "Contrast update:\n\n![Before: dark mode](/tmp/before.png)\n![After: dark mode](/tmp/after.png)";

    useForkFeatureStore.setState({ values: {} });
    await using enabledScreen = await render(
      <ChatMarkdown text={markdown} cwd="/workspace/app" threadRef={THREAD} />,
    );
    expect(enabledScreen.container.querySelector("[data-image-compare-stage]")).not.toBeNull();

    useForkFeatureStore.setState({ values: { imageCompareSlider: false } });
    try {
      await using disabledScreen = await render(
        <ChatMarkdown text={markdown} cwd="/workspace/app" threadRef={THREAD} />,
      );
      expect(disabledScreen.container.querySelector("[data-image-compare-stage]")).toBeNull();
      await expect.poll(() => disabledScreen.container.querySelectorAll("img").length).toBe(2);
    } finally {
      useForkFeatureStore.setState({ values: {} });
    }
  });
});
