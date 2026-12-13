import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "./context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarTrigger,
} from "./menubar";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";
import {
  getOverlayLockCount,
  resetOverlayLocksForTest,
} from "@/shared/overlay-lock";

describe("Radix overlay primitives portal children contract", () => {
  afterEach(() => {
    resetOverlayLocksForTest();
  });

  it("renders Select closed and open without throwing React.Children.only in SelectPortal", () => {
    expect(() =>
      renderToStaticMarkup(
        <Select defaultValue="a">
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">Alpha</SelectItem>
            <SelectItem value="b">Beta</SelectItem>
          </SelectContent>
        </Select>,
      ),
    ).not.toThrow();

    expect(() =>
      renderToStaticMarkup(
        <Select open value="a">
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">Alpha</SelectItem>
          </SelectContent>
        </Select>,
      ),
    ).not.toThrow();

    // Closed SSR render must not leak overlay locks.
    expect(getOverlayLockCount()).toBe(0);
  });

  it("renders Popover, DropdownMenu, ContextMenu and Menubar open without Portal single-child crashes", () => {
    expect(() =>
      renderToStaticMarkup(
        <Popover open>
          <PopoverTrigger>Open</PopoverTrigger>
          <PopoverContent>Body</PopoverContent>
        </Popover>,
      ),
    ).not.toThrow();

    expect(() =>
      renderToStaticMarkup(
        <DropdownMenu open>
          <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Item</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>,
      ),
    ).not.toThrow();

    expect(() =>
      renderToStaticMarkup(
        <ContextMenu>
          <ContextMenuTrigger>Area</ContextMenuTrigger>
          <ContextMenuContent forceMount>
            <ContextMenuItem>Action</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>,
      ),
    ).not.toThrow();

    expect(() =>
      renderToStaticMarkup(
        <Menubar value="file">
          <MenubarMenu value="file">
            <MenubarTrigger>File</MenubarTrigger>
            <MenubarContent forceMount>
              <MenubarItem>New</MenubarItem>
            </MenubarContent>
          </MenubarMenu>
        </Menubar>,
      ),
    ).not.toThrow();
  });
});
