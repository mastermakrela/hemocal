import { readFileSync } from "node:fs";

export default new WebAssembly.Module(readFileSync(new URL("./caldav.wasm", import.meta.url)));
