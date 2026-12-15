import { describe, expect, it } from "vite-plus/test";

import {
  detectImageRole,
  extractPullRequestImagesFromHtml,
  isNoiseImage,
  prMediaProxyUrl,
  stableImageId,
} from "../../../vite/forkPrMedia";

describe("forkPrMedia", () => {
  it("extracts signed private-user-images from GitHub bodyHTML and filters badges/avatars/emojis", () => {
    const html = `
      <p><img src="https://img.shields.io/badge/build-passing-green.svg" alt="build status"></p>
      <p><img class="emoji" src="https://github.githubassets.com/images/icons/emoji/unicode/1f680.png" width="20" height="20" alt=":rocket:"></p>
      <p><img src="https://avatars.githubusercontent.com/u/12345?v=4" alt="author"></p>
      <table><tr>
        <td><a href="..."><img src="https://private-user-images.githubusercontent.com/66305625/741350071-aaa.png?jwt=token1" alt="Delete group before" style="max-width: 100%;"></a></td>
        <td><a href="..."><img src="https://private-user-images.githubusercontent.com/66305625/741350101-bbb.png?jwt=token2" alt="Delete group after" style="max-width: 100%;"></a></td>
      </tr></table>
      <p><img src="https://private-user-images.githubusercontent.com/66305625/741350071-aaa.png?jwt=different-jwt" alt="Duplicate with refreshed jwt"></p>
      <p><img src="https://private-user-images.githubusercontent.com/66305625/741350191-ccc.png?jwt=token3" alt="Letter avatars dark mode before vs. after" width="1200" height="600"></p>
    `;

    const result = extractPullRequestImagesFromHtml(html);
    expect(result.totalImages).toBe(3);
    expect(result.images).toHaveLength(3);
    expect(result.images[0]).toMatchObject({
      alt: "Delete group before",
      role: "before",
      width: null,
      height: null,
    });
    expect(result.images[1]).toMatchObject({
      alt: "Delete group after",
      role: "after",
    });
    // Combined "before vs. after" board is a single image, not one side of a pair.
    expect(result.images[2]).toMatchObject({
      alt: "Letter avatars dark mode before vs. after",
      width: 1200,
      height: 600,
    });
    expect(result.images[2]?.role).toBeUndefined();
  });

  it("caps returned images at 6 while preserving totalImages", () => {
    const tags = Array.from(
      { length: 9 },
      (_, i) =>
        `<img src="https://private-user-images.githubusercontent.com/1/${i}.png?jwt=t${i}" alt="Shot ${i}">`,
    ).join("");
    const result = extractPullRequestImagesFromHtml(tags);
    expect(result.images).toHaveLength(6);
    expect(result.totalImages).toBe(9);
  });

  it("computes stable ids ignoring ephemeral jwt query params", () => {
    const a = stableImageId(
      "https://private-user-images.githubusercontent.com/1/file.png?jwt=abc123",
    );
    const b = stableImageId(
      "https://private-user-images.githubusercontent.com/1/file.png?jwt=xyz987",
    );
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });

  it("detects prefix and suffix before/after roles while skipping combined comparisons", () => {
    expect(detectImageRole("Before: dark mode")).toBe("before");
    expect(detectImageRole("After — dark mode")).toBe("after");
    expect(detectImageRole("Workspaces tab before")).toBe("before");
    expect(detectImageRole("Workspaces tab after")).toBe("after");
    expect(detectImageRole("Before vs. after")).toBeUndefined();
    expect(detectImageRole("Before / After comparison")).toBeUndefined();
    expect(detectImageRole("Backfill pipeline diagram")).toBeUndefined();
  });

  it("identifies noise images reliably", () => {
    expect(
      isNoiseImage({
        src: "https://img.shields.io/npm/v/foo.svg",
        alt: "npm",
        width: null,
        height: null,
        className: null,
      }),
    ).toBe(true);
    expect(
      isNoiseImage({
        src: "https://example.com/pixel.png",
        alt: "",
        width: 16,
        height: 16,
        className: null,
      }),
    ).toBe(true);
    expect(
      isNoiseImage({
        src: "https://private-user-images.githubusercontent.com/1/shot.png?jwt=x",
        alt: "Screenshot",
        width: 800,
        height: 500,
        className: null,
      }),
    ).toBe(false);
  });

  it("builds normalized local proxy URLs", () => {
    expect(prMediaProxyUrl("Acme/App", 42, "0123456789abcdef")).toBe(
      "/__fork/dot-pr-image?repo=acme%2Fapp&number=42&id=0123456789abcdef",
    );
  });
});
