/**
 * Tests for translation hook detection
 *
 * Focuses on getTranslations() server-side detection patterns
 */

import { describe, it, expect } from 'bun:test';
import { analyzeSourceText } from './index.js';

describe('getTranslations detection', () => {
  describe('string literal namespace', () => {
    it('should detect basic string literal', () => {
      const source = `
        const t = await getTranslations("welcome");
        t("title");
      `;

      const result = analyzeSourceText(source, 'test.tsx');

      // Should NOT be marked as dynamic or root scoped
      expect(result.stats.dynamicNamespaces).toBe(0);
      expect(result.stats.rootScopedTranslators).toBe(0);
    });

    it('should handle await expression', () => {
      const source = `
        async function Page() {
          const t = await getTranslations("maintenance");
          return <h1>{t("title")}</h1>;
        }
      `;

      const result = analyzeSourceText(source, 'page.tsx');

      expect(result.stats.dynamicNamespaces).toBe(0);
      expect(result.stats.rootScopedTranslators).toBe(0);
    });

    it('should detect in destructured assignment', () => {
      const source = `
        const { t } = await getTranslations("auth");
        t("login");
      `;

      const result = analyzeSourceText(source, 'test.tsx');

      expect(result.stats.dynamicNamespaces).toBe(0);
    });
  });

  describe('object literal with namespace', () => {
    it('should detect namespace property in object', () => {
      const source = `
        const t = await getTranslations({
          locale: "en",
          namespace: "maintenance"
        });
        t("title");
      `;

      const result = analyzeSourceText(source, 'test.tsx');

      expect(result.stats.dynamicNamespaces).toBe(0);
      expect(result.stats.rootScopedTranslators).toBe(0);
    });

    it('should handle object without namespace as root scoped', () => {
      const source = `
        const t = await getTranslations({ locale: "en" });
        t("title");
      `;

      const result = analyzeSourceText(source, 'test.tsx');

      expect(result.stats.rootScopedTranslators).toBe(1);
      expect(result.stats.dynamicNamespaces).toBe(0);
    });

    it('should mark dynamic namespace in object', () => {
      const source = `
        const ns = getNamespace();
        const t = await getTranslations({
          locale: "en",
          namespace: ns
        });
      `;

      const result = analyzeSourceText(source, 'test.tsx');

      expect(result.stats.dynamicNamespaces).toBe(1);
    });
  });

  describe('no arguments (root scoped)', () => {
    it('should mark as root scoped when no arguments', () => {
      const source = `
        const t = await getTranslations();
        t("title");
      `;

      const result = analyzeSourceText(source, 'test.tsx');

      expect(result.stats.rootScopedTranslators).toBe(1);
      expect(result.stats.dynamicNamespaces).toBe(0);
    });

    it('should handle root scoped in component', () => {
      const source = `
        export default async function Page() {
          const t = await getTranslations();
          return <h1>{t("global.title")}</h1>;
        }
      `;

      const result = analyzeSourceText(source, 'page.tsx');

      expect(result.stats.rootScopedTranslators).toBe(1);
    });
  });
});

describe('useTranslations detection', () => {
  describe('client-side hook', () => {
    it('should detect useTranslations with namespace', () => {
      const source = `
        const t = useTranslations("auth");
        t("login");
      `;

      const result = analyzeSourceText(source, 'test.tsx');

      expect(result.stats.dynamicNamespaces).toBe(0);
      expect(result.stats.rootScopedTranslators).toBe(0);
    });

    it('should mark root scoped without namespace', () => {
      const source = `
        const t = useTranslations();
        t("title");
      `;

      const result = analyzeSourceText(source, 'test.tsx');

      expect(result.stats.rootScopedTranslators).toBe(1);
    });

    it('should handle destructured hook', () => {
      const source = `
        const { t } = useTranslations("nav");
        t("home");
      `;

      const result = analyzeSourceText(source, 'test.tsx');

      expect(result.stats.dynamicNamespaces).toBe(0);
    });
  });
});

describe('mixed patterns', () => {
  it('should detect both client and server hooks in same file', () => {
    const source = `
      const clientT = useTranslations("client");

      async function serverFunction() {
        const serverT = await getTranslations("server");
        return serverT("title");
      }

      clientT("hello");
    `;

    const result = analyzeSourceText(source, 'mixed.tsx');

    expect(result.stats.dynamicNamespaces).toBe(0);
    expect(result.stats.rootScopedTranslators).toBe(0);
  });

  it('should handle multiple server components', () => {
    const source = `
      async function Welcome() {
        const t1 = await getTranslations("welcome");
        return <h1>{t1("title")}</h1>;
      }

      async function Maintenance() {
        const t2 = await getTranslations("maintenance");
        return <p>{t2("message")}</p>;
      }
    `;

    const result = analyzeSourceText(source, 'pages.tsx');

    expect(result.stats.dynamicNamespaces).toBe(0);
    expect(result.stats.rootScopedTranslators).toBe(0);
  });
});

describe('edge cases', () => {
  it('should handle nested function scopes', () => {
    const source = `
      async function outer() {
        const t1 = await getTranslations("outer");

        async function inner() {
          const t2 = await getTranslations("inner");
          return t2("nested");
        }

        return t1("title");
      }
    `;

    const result = analyzeSourceText(source, 'nested.tsx');

    expect(result.stats.dynamicNamespaces).toBe(0);
  });

  it('should handle conditional getTranslations', () => {
    const source = `
      async function ConditionalPage({ isAdmin }: Props) {
        const t = await getTranslations(isAdmin ? "admin" : "user");
        return <h1>{t("title")}</h1>;
      }
    `;

    const result = analyzeSourceText(source, 'conditional.tsx');

    // Ternary namespace is dynamic
    expect(result.stats.dynamicNamespaces).toBe(1);
  });

  it('should not confuse with other functions named getTranslations', () => {
    const source = `
      // Custom function with same name
      function getTranslations(ns: string) {
        return (key: string) => key;
      }

      const t = getTranslations("custom");
    `;

    const result = analyzeSourceText(source, 'custom.tsx');

    // Should still detect it (we check function name, not import source)
    expect(result.stats.dynamicNamespaces).toBe(0);
  });
});

describe("lefine translators", () => {
  const keys = (source: string) =>
    analyzeSourceText(source, "test.tsx")
      .issues.filter((i) => i.key)
      .map((i) => `${i.key}:${i.bindingType}`);

  it("useStrings(\"ns\") from lefine/react binds the namespace", () => {
    expect(keys(`const t = useStrings("example"); t("title"); t("clicks", { count });`)).toEqual(["example.title:bound-scoped", "example.clicks:bound-scoped"]);
  });

  it("getStrings(locale, \"ns\") from lefine/server and lefine/next, also as lefine.getStrings / strings.getStrings", () => {
    expect(keys(`const t = await lefine.getStrings(locale, "example"); t("title");`)).toEqual(["example.title:bound-scoped"]);
    expect(keys(`const t = await strings.getStrings(locale, "nav"); t("home");`)).toEqual(["nav.home:bound-scoped"]);
    expect(keys(`const t = await getStrings("en", \`home\`); t("hero");`)).toEqual(["home.hero:bound-scoped"]);
  });

  it("no namespace means full names (root-scoped); a variable namespace is dynamic", () => {
    const root = analyzeSourceText(`const t = await lefine.getStrings(locale); t("nav.home");`, "test.tsx");
    expect(root.stats.rootScopedTranslators).toBe(1);
    expect(root.issues.filter((i) => i.key).map((i) => i.key)).toEqual(["nav.home"]);
    const dynamic = analyzeSourceText(`const t = await lefine.getStrings(locale, ns); t("title");`, "test.tsx");
    expect(dynamic.stats.dynamicNamespaces).toBe(1);
  });

  it("createTranslator({ ..., namespace }) from lefine/strings", () => {
    expect(keys(`const t = createTranslator({ ...props, namespace: "example" }); t("intro");`)).toEqual(["example.intro:bound-scoped"]);
    expect(analyzeSourceText(`const t = createTranslator({ locale, messages }); t("a.b");`, "test.tsx").stats.rootScopedTranslators).toBe(1);
  });

  it("a getStrings with no arguments is not lefine's and binds nothing", () => {
    const r = analyzeSourceText(`const t = getStrings(); t("title");`, "test.tsx");
    expect(r.stats.rootScopedTranslators).toBe(0);
  });
});

describe("the keys one t() call can name", () => {
  const found = (body: string) =>
    analyzeSourceText(`function C({ item, a, id }) {\n  const t = useTranslations("nav");\n  return ${body};\n}`, "test.tsx")
      .issues.filter((i) => i.type === "string-variable")
      .map((i) => (i.anyKey ? `any of ${i.namespace}` : i.isDynamic ? `~${i.pattern}` : i.key));

  it("a condition and a fallback name both keys", () => {
    expect(found('t(a ? "on" : "off")')).toEqual(["nav.on", "nav.off"]);
    expect(found('t(a ?? "off")')).toEqual(["nav.off", "any of nav"]);
    expect(found('t((a && "on") as string)')).toEqual(["nav.on"]);
  });

  it("text put together is a pattern; a template without a run-time part is a plain key", () => {
    expect(found('t("plan." + id + ".name")')).toEqual(["~nav.plan.${x}.name"]);
    expect(found("t(`home`)")).toEqual(["nav.home"]);
  });

  it("a name worked out at run time is reported once, without a key", () => {
    expect(found("t(item.key)")).toEqual(["any of nav"]);
    expect(found("t(a + id)")).toEqual(["any of nav"]);
  });

  it("a t() that is not a translator is left alone", () => {
    const all = (source: string) => analyzeSourceText(source, "ease.ts").issues;
    expect(all("const t = (x) => x * x;\nexport const y = (v) => t(v);")).toEqual([]);
    expect(all("export const y = t(5);")).toEqual([]);
    expect(all("function C({ a }) {\n  const t = useStrings();\n  return [t(a > 1), t(!a), t({ a }), t([a]), t(null), t(() => a)];\n}")).toEqual([]);
  });

  it("what can be a text is never passed over", () => {
    for (const call of ["t((0, id))", "t(a = id)", "t(a ??= id)", "t(String.raw`x`)", "t(...item)", "t(KEYS[id])", "t(id!)", "t(typeof id)"]) {
      expect(found(call)).toEqual(["any of nav"]);
    }
    expect(found('t((0, "on"))')).toEqual(["nav.on"]);
  });

  it("the same translator under another name, and a function of the file that hands the name on", () => {
    const keys = (source: string) => analyzeSourceText(source, "test.tsx").issues.filter((i) => i.type === "string-variable").map((i) => (i.anyKey ? "any" : i.key));
    expect(keys('function C({ id }) {\n  const t = useStrings("nav");\n  const say = t;\n  return [say("on"), say(id)];\n}')).toEqual(["nav.on", "any"]);
    expect(keys("const t = (key) => lefine.translate(key);\nexport const y = (v) => t(v);")).toEqual(["any"]);
    // The file has a t() of its own, but this one came in as a prop.
    expect(keys("const t = (x) => x * x;\nexport const Row = ({ t, id }) => t(id);")).toEqual(["any"]);
  });
});
