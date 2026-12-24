/**
 * Likely Text Rule — Unit Tests
 *
 * Texts the other rules do not look at: conditions and templates in JSX, page metadata, state setters, error objects.
 */

import { describe, expect, it } from "bun:test";
import { analyzeSourceText } from "../index.js";
import type { LintConfig } from "../types.js";

const all = (source: string, config?: LintConfig) => analyzeSourceText(source, "page.tsx", config, false, { likelyText: true }).issues;
const found = (source: string, config?: LintConfig) => all(source, config).filter((i) => i.type === "likely-text").map((i) => i.text);
const jsx = (body: string) => `export function Page({ a, b, n, key, active }) { return <main>${body}</main>; }`;

describe("likely-text rule — detection", () => {
  it("both sides of a condition in JSX, also nested", () => {
    expect(found(jsx(`<p>{a ? "Add to cart" : "Out of stock"}</p>`))).toEqual(["Add to cart", "Out of stock"]);
    expect(found(jsx(`<p>{a ? "Out of stock" : b ? "Only 1 left" : n}</p>`))).toEqual(["Out of stock", "Only 1 left"]);
  });

  it("a string after && in JSX", () => {
    expect(found(jsx(`{a && "Please try again"}`))).toEqual(["Please try again"]);
  });

  it("a template string in JSX, with its names in the text", () => {
    expect(found(jsx("<p>{`${n} items`}</p>"))).toEqual(["${n} items"]);
    expect(found(jsx("<p>{a ? \"1 item\" : `Add ${n} more for free shipping`}</p>"))).toEqual(["1 item", "Add ${n} more for free shipping"]);
  });

  it("a condition in an attribute people read or hear", () => {
    expect(found(jsx(`<button aria-label={a ? "Close menu" : "Open menu"} />`))).toEqual(["Close menu", "Open menu"]);
  });

  it("title and description in export const metadata", () => {
    expect(found(`export const metadata: Metadata = { title: "Hearth Home Goods", description: "Simple things for a warm home.", robots: "Index this page" };`)).toEqual([
      "Hearth Home Goods",
      "Simple things for a warm home.",
    ]);
    expect(found(`export const metadata = { title: { default: "Hearth Home Goods" }, openGraph: { title: "A warm home" } } satisfies Metadata;`)).toEqual(["Hearth Home Goods", "A warm home"]);
  });

  it("title and description in what generateMetadata returns", () => {
    expect(found(`export async function generateMetadata() { return { title: "Your cart", description: "What you picked" }; }`)).toEqual(["Your cart", "What you picked"]);
    expect(found(`export const generateMetadata = () => ({ title: "Your cart" });`)).toEqual(["Your cart"]);
  });

  it("a string given to a state setter", () => {
    expect(found(`setError("Enter a valid email address");`)).toEqual(["Enter a valid email address"]);
    expect(found(`setNote(ok ? "Saved your changes" : "Could not save");`)).toEqual(["Saved your changes", "Could not save"]);
  });

  it("a string in an object named errors, or in one a set…Errors call takes", () => {
    expect(found(`const errors = { email: "Enter a valid email address" };`)).toEqual(["Enter a valid email address"]);
    expect(found(`errors.name = "Enter your full name"; errors["address"] = "Enter your delivery address";`)).toEqual(["Enter your full name", "Enter your delivery address"]);
    expect(found(`return_({ errors: { email: "Enter a valid email address" } });`)).toEqual(["Enter a valid email address"]);
    expect(found(`setErrors({ email: "Enter a valid email address" });`)).toEqual(["Enter a valid email address"]);
    expect(found(`setErrors((e) => ({ ...e, email: "Enter a valid email address" }));`)).toEqual(["Enter a valid email address"]);
    // The object has any name: what the setter takes is what the page shows.
    expect(found(`const found = {}; if (!x) found.name = "Enter your full name"; setErrors(found);`)).toEqual(["Enter your full name"]);
  });

  it("is info, says where it is, and names no key", () => {
    const [issue] = all(jsx(`{a && "Please try again"}`)).filter((i) => i.type === "likely-text");
    expect(issue).toMatchObject({ severity: "info", line: 1, message: 'Likely text: "Please try again"' });
    expect(issue!.key).toBeUndefined();
  });
});

describe("likely-text rule — non-detection", () => {
  it("class names and other attributes nobody reads", () => {
    expect(found(jsx(`<p className={active ? "btn btn-active" : "btn btn-idle"} data-state={a ? "Is open" : "Is closed"} />`))).toEqual([]);
    expect(found(jsx("<p className={`btn ${active}`} />"))).toEqual([]);
  });

  it("URLs, paths and values with no words", () => {
    expect(found(jsx("{a ? \"https://example.com/a\" : \"/product/mug\"}{`/product/${n}`}{`${a} ${b}`}{`${n}px`}{\" \"}"))).toEqual([]);
  });

  it('key ? "a" : "b", and keys given to a translator', () => {
    expect(found(jsx(`{key ? "a" : "b"}{t(key ? "cart.added" : "cart.add")}{t(a ? "Added to cart" : "Add to cart")}`))).toEqual([]);
  });

  it("what is compared, thrown or logged", () => {
    expect(found(jsx(`{a === "Out of stock" ? n : b}`))).toEqual([]);
    expect(found(`throw new Error("useCart needs a provider"); console.log("Some text here"); setTimeout("Some text here");`)).toEqual([]);
  });

  it("setters and objects of technical values", () => {
    expect(found(`setClassName("btn btn-active"); setLocale("en"); setUser({ name: "Jane Doe" }); user.name = "Jane Doe"; const metadata = { title: "Not exported" };`)).toEqual([]);
  });

  it("headers, cookies, attributes, storage items and params", () => {
    // Two arguments: a name and a value, neither is a text of a state setter.
    expect(found(`setHeader("Content-Type", "text/html; charset=utf-8"); setCookie("session id", "Some value here"); setAttribute("Aria label", "x"); setItem("Last visit", "x"); setParam("Sort order", "x"); setError("Email address", { type: "x" });`)).toEqual([]);
    // One argument: the name says it.
    expect(found(`setHeader("Content-Type"); setHeaders("Cache-Control: no-store"); setCookie("Session id; Path=/"); setCookies("Session id"); setAttribute("Aria label"); setDataAttributes("Aria label"); setItem("Last visit"); setStorageItem("Last visit"); setLocalStorage("Last visit"); setSearchParams("Sort order"); setQueryParam("Sort order"); setProperty("Font size"); setToken("Some token here");`)).toEqual([]);
    // The state setters next to them are still found.
    expect(found(`setHeader("Content-Type", "x"); setStatus("Saved your changes"); setTitle("Your cart is empty");`)).toEqual(["Saved your changes", "Your cart is empty"]);
  });

  it("a locale condition is the ternary-locale rule's, once", () => {
    const issues = all(jsx(`{locale === "en" ? "Hello there" : "Hallo zusammen"}`));
    expect(issues.map((i) => i.type)).toEqual(["ternary-locale"]);
  });

  it("i18n-ignore, ignoreStrings, and the rule turned off", () => {
    const source = `// i18n-ignore\nsetError("Enter a valid email address");`;
    expect(found(source)).toEqual([]);
    expect(found(`setError("Hearth Home Goods");`, { ignoreStrings: ["Hearth Home Goods"] })).toEqual([]);
    expect(found(`setError("Enter your name");`, { rules: { "likely-text": "off" } })).toEqual([]);
  });

  it("is off unless it is asked for: the other commands see what they saw", () => {
    expect(analyzeSourceText(`setError("Enter a valid email address");`, "page.tsx").issues).toEqual([]);
  });
});
