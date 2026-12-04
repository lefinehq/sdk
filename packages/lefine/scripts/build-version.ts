import pkg from "../package.json" with { type: "json" };

const dist = new URL("../dist/", import.meta.url);
await Bun.write(new URL("version.js", dist), `export const SDK_VERSION = ${JSON.stringify(pkg.version)};\n`);
