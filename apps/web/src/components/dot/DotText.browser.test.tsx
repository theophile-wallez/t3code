import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
import { useForkFeatureStore } from "../../forkFeatures/forkFeatureStore";
import { ReferenceThreadContext } from "../references/ReferenceCards";
import { DotBubbleContent, DotText } from "./DotText";
import { dotBubbleBlocks, dotSegments } from "./dot.logic";

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

vi.mock(import("../../assets/assetUrls"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAssetUrlRefresh: () => async () => null,
    useAssetUrlState: (_envId, resource) =>
      resource && resource._tag === "media-file"
        ? {
            _tag: "Success" as const,
            url: `${TINY_PNG}#${encodeURIComponent(resource.path)}`,
            expiresAt: Date.now() + 60_000,
            imageDimensions: { width: 320, height: 180 },
          }
        : { _tag: "Loading" as const },
  };
});

const THREAD = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};

describe("DotText and DotBubbleContent images", () => {
  it("renders short labels for images in inline DotText (toasts and reply quotes)", async () => {
    await using screen = await render(
      <DotText text="See ![Dark mode](/tmp/screens/dark.png) and ![](/tmp/screens/light.png)" />,
    );
    expect(screen.container.textContent).toBe("See [Dark mode] and [image]");
    expect(screen.container.querySelector("img")).toBeNull();
  });

  it("renders local images inline without empty paragraphs and expands into a gallery on click", async () => {
    const onImageExpand = vi.fn();
    const blocks = dotBubbleBlocks(
      dotSegments(
        "![Dark mode](/tmp/screens/dark.png)\n![](/tmp/screens/light.png)",
        null,
        "/workspace/app",
      ),
    );
    await using screen = await render(
      <ReferenceThreadContext value={THREAD}>
        <div data-image-gallery>
          <DotBubbleContent blocks={blocks} cwd="/workspace/app" onImageExpand={onImageExpand} />
        </div>
      </ReferenceThreadContext>,
    );

    expect(screen.container.querySelector("p")).toBeNull();
    await expect.poll(() => screen.container.querySelectorAll('img[role="button"]').length).toBe(2);
    const captions = [...screen.container.querySelectorAll("figcaption")].map(
      (node) => node.textContent,
    );
    expect(captions).toEqual(["Dark mode"]);

    const firstImage = screen.container.querySelectorAll('img[role="button"]')[0]!;
    await userEvent.click(firstImage);
    expect(onImageExpand).toHaveBeenCalledTimes(1);
    const preview = onImageExpand.mock.calls[0]?.[0];
    expect(preview.index).toBe(0);
    expect(preview.images).toHaveLength(2);
    expect(preview.images.map((item: { name: string }) => item.name)).toEqual([
      "Dark mode",
      "image",
    ]);
  });

  it("renders mixed text and image bubbles with clean ordering", async () => {
    const blocks = dotBubbleBlocks(
      dotSegments("Contrast looks solid:\n![Dark mode](/tmp/screens/dark.png)"),
    );
    await using screen = await render(
      <ReferenceThreadContext value={THREAD}>
        <DotBubbleContent blocks={blocks} />
      </ReferenceThreadContext>,
    );

    expect(screen.container.querySelector("p")?.textContent).toBe("Contrast looks solid:");
    await expect
      .poll(() => screen.container.querySelector("img")?.getAttribute("alt"))
      .toBe("Dark mode");
  });

  it("pairs consecutive Before / After images into a compare slider and respects the fork toggle", async () => {
    const blocks = dotBubbleBlocks(
      dotSegments(
        "![Before: dark mode](/tmp/screens/before.png)\n![After: dark mode](/tmp/screens/after.png)",
      ),
    );
    useForkFeatureStore.setState({ values: {} });
    await using onScreen = await render(
      <ReferenceThreadContext value={THREAD}>
        <DotBubbleContent blocks={blocks} />
      </ReferenceThreadContext>,
    );
    expect(onScreen.container.querySelector('[role="slider"]')).not.toBeNull();
    expect(onScreen.container.querySelector("figcaption")?.textContent).toBe("dark mode");

    useForkFeatureStore.setState({ values: { imageCompareSlider: false } });
    try {
      await using offScreen = await render(
        <ReferenceThreadContext value={THREAD}>
          <DotBubbleContent blocks={blocks} />
        </ReferenceThreadContext>,
      );
      expect(offScreen.container.querySelector('[role="slider"]')).toBeNull();
      await expect.poll(() => offScreen.container.querySelectorAll("img").length).toBe(2);
    } finally {
      useForkFeatureStore.setState({ values: {} });
    }
  });

  it("keeps Pip chat bubbles, wide images, and Live Workers pills free of horizontal overflow", async () => {
    const longToken = `https://example.com/${"verylongsegment".repeat(25)}`;
    const longProse =
      "Standalone Before/After compare cards and images now render frameless in Pip chat with no outer bubble around them — live on your fork and pushed to origin/custom cleanly.";
    const wideSvg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="2560" height="400"><rect width="2560" height="400" fill="#444"/></svg>')}`;
    const blocks = dotBubbleBlocks(dotSegments(`Check ${longToken}`));
    const proseBlocks = dotBubbleBlocks(dotSegments(longProse));

    await using screen = await render(
      <div
        className="flex h-96 w-[760px] min-w-0 flex-col overflow-hidden"
        style={{ "--chat-content-max-width": "58rem" } as React.CSSProperties}
      >
        <div
          data-testid="workers-strip"
          className="grid w-full min-w-0 shrink-0 grid-cols-[minmax(0,1fr)] grid-rows-[1fr]"
        >
          <div className="min-h-0 min-w-0 overflow-hidden">
            <div className="min-w-0 overflow-x-hidden border-b">
              <div className="chat-composer-lane w-full min-w-0">
                <div className="mx-auto flex min-h-10 w-full min-w-0 max-w-(--chat-content-max-width) items-center gap-2 py-1.5">
                  <span className="shrink-0 text-xs">6 active</span>
                  <div
                    data-testid="workers-track"
                    className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5"
                  >
                    {Array.from({ length: 6 }, (_, index) => (
                      <span
                        key={index}
                        className="inline-flex shrink-0 items-center rounded-full border px-2.5 py-1 text-xs"
                      >
                        <span className="max-w-56 truncate">
                          Worker session number {index + 1} with a fairly long title
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div
          data-testid="dot-scroll"
          className="flex min-h-0 min-w-0 flex-1 scrollbar-gutter-both flex-col-reverse overflow-x-hidden overflow-y-auto"
        >
          <div className="chat-composer-lane w-full min-w-0">
            <div
              data-testid="dot-lane"
              className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) flex-col gap-2 pt-6 pb-4"
            >
              <div className="flex min-w-0 flex-col">
                <div className="flex min-w-0 flex-col items-end gap-0.5 pl-10">
                  <div className="flex min-w-0 max-w-[80%] flex-wrap justify-end gap-1">
                    <a href={wideSvg} className="min-w-0 max-w-full">
                      <img
                        src={wideSvg}
                        alt=""
                        className="max-h-48 max-w-full rounded-2xl border"
                      />
                    </a>
                  </div>
                  <p
                    data-testid="user-bubble"
                    className="min-w-0 max-w-[75%] rounded-3xl bg-primary px-3.5 py-2 text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-primary-foreground"
                  >
                    My messages should align with the composer right edge.
                  </p>
                </div>
              </div>
              <div className="flex min-w-0 flex-col">
                <div className="group/row flex min-w-0 items-end gap-2">
                  <span className="flex w-8 shrink-0" />
                  <div className="min-w-0 max-w-[82%]">
                    <div
                      data-testid="prose-bubble"
                      className="min-w-0 w-fit max-w-full rounded-3xl bg-foreground/8 px-3.5 py-2 text-sm"
                    >
                      <ReferenceThreadContext value={THREAD}>
                        <DotBubbleContent blocks={proseBlocks} />
                      </ReferenceThreadContext>
                    </div>
                  </div>
                </div>
              </div>
              <div className="flex min-w-0 flex-col">
                <div className="group/row flex min-w-0 items-end gap-2">
                  <span className="flex w-8 shrink-0" />
                  <div className="min-w-0 max-w-[82%]">
                    <div className="min-w-0 w-fit max-w-full rounded-3xl bg-foreground/8 px-3.5 py-2 text-sm">
                      <ReferenceThreadContext value={THREAD}>
                        <DotBubbleContent blocks={blocks} />
                      </ReferenceThreadContext>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>,
    );

    const scroller = screen.container.querySelector('[data-testid="dot-scroll"]') as HTMLElement;
    const lane = screen.container.querySelector('[data-testid="dot-lane"]') as HTMLElement;
    const proseBubble = screen.container.querySelector(
      '[data-testid="prose-bubble"]',
    ) as HTMLElement;
    const userBubble = screen.container.querySelector('[data-testid="user-bubble"]') as HTMLElement;
    const workersStrip = screen.container.querySelector(
      '[data-testid="workers-strip"]',
    ) as HTMLElement;
    const workersTrack = screen.container.querySelector(
      '[data-testid="workers-track"]',
    ) as HTMLElement;

    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth);
    expect(workersStrip.scrollWidth).toBeLessThanOrEqual(workersStrip.clientWidth);
    expect(workersTrack.scrollWidth).toBeGreaterThan(workersTrack.clientWidth);
    expect(proseBubble.getBoundingClientRect().right).toBeLessThanOrEqual(
      lane.getBoundingClientRect().right + 1,
    );
    expect(proseBubble.getBoundingClientRect().height).toBeGreaterThan(40);
    expect(userBubble.getBoundingClientRect().right).toBeLessThanOrEqual(
      lane.getBoundingClientRect().right + 1,
    );
  });
});
