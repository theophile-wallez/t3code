import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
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
});
