export default await WebAssembly.compileStreaming(fetch(new URL("./caldav.wasm", import.meta.url)));
