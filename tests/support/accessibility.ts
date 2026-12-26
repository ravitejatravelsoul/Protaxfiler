import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** Fails on any serious or critical WCAG A/AA finding: contrast, names, labels, roles. */
export async function expectAccessible(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const serious = violations.filter((item) => item.impact === "serious" || item.impact === "critical");
  expect(serious.map((item) => `${item.id} (${item.nodes.length}): ${item.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`), label).toEqual([]);
}

/** Neither the page nor any scrollable box inside it may need sideways scrolling. */
export async function expectNoSidewaysScroll(page: Page, label: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), label).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("main, main *, aside, aside *")]
    .filter((element) => element.scrollWidth > element.clientWidth + 1 && ["auto", "scroll"].includes(getComputedStyle(element).overflowX))
    .map((element) => `${element.tagName} ${element.className} ${element.scrollWidth}>${element.clientWidth}`)), label).toEqual([]);
}
