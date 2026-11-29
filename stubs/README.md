# Stand-ins

The natural voices use `kokoro-js`, which depends on `@huggingface/transformers`. That package
lists two Node-only dependencies, `sharp` (image processing) and `onnxruntime-node` (the native
ONNX runtime). Golden Bots only ever uses transformers in the browser, inside the voice worker,
where it runs on `onnxruntime-web` instead, so neither is needed.

Rather than download them (both include large native binaries, and `npm audit` flags `sharp`),
`package.json` overrides them with the empty packages here. Each one throws if anything ever
tries to load it.
