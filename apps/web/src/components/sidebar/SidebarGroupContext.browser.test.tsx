import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";

import { useForkFeatureStore } from "../../forkFeatures/forkFeatureStore";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarGroupContextMenuItems } from "./SidebarGroupContext";

describe("SidebarGroupContextMenuItems", () => {
  it("renders Obsidian and folder actions when enabled, posts open requests, and hides when disabled", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/__fork/origin.json") {
        return new Response(JSON.stringify({ origin: window.location.origin }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/__fork/group-context/open") && init?.method === "POST") {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      useForkFeatureStore.setState({ values: {} });
      await using enabledScreen = await render(
        <Menu open>
          <MenuTrigger render={<button type="button">Menu</button>} />
          <MenuPopup>
            <SidebarGroupContextMenuItems group={{ id: "g-1", name: "Alpha Group" }} />
          </MenuPopup>
        </Menu>,
      );

      const obsidianBtn = enabledScreen.getByRole("menuitem", { name: "Open in Obsidian" });
      const folderBtn = enabledScreen.getByRole("menuitem", { name: "Open context folder" });
      await expect.element(obsidianBtn).toBeVisible();
      await expect.element(folderBtn).toBeVisible();

      await obsidianBtn.click();
      await expect
        .poll(() =>
          fetchMock.mock.calls.some(
            ([url, init]) =>
              String(url).endsWith("/__fork/group-context/open") &&
              typeof init?.body === "string" &&
              init.body.includes('"target":"obsidian"') &&
              init.body.includes('"id":"g-1"'),
          ),
        )
        .toBe(true);

      useForkFeatureStore.setState({ values: { sidebarGroupContext: false } });
      await using disabledScreen = await render(
        <Menu open>
          <MenuTrigger render={<button type="button">Menu</button>} />
          <MenuPopup>
            <SidebarGroupContextMenuItems group={{ id: "g-1", name: "Alpha Group" }} />
          </MenuPopup>
        </Menu>,
      );

      expect(disabledScreen.container.textContent).not.toContain("Open in Obsidian");
      expect(document.body.textContent).not.toContain("Open context folder");
    } finally {
      useForkFeatureStore.setState({ values: {} });
      vi.restoreAllMocks();
    }
  });
});
