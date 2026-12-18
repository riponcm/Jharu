import { modelKey } from "./modelIdentity.ts";
const first = { provider: "Whisper", name: "base", paths: ["/whisper/base.pt"] };
const second = { provider: "PyTorch", name: "base", paths: ["/torch/base.pt"] };
const third = { ...first, paths: ["/another/base.pt"] };
const selected = new Set([modelKey(first)]);
if (selected.has(modelKey(second)) || selected.has(modelKey(third))) {
  throw new Error("Model selection must distinguish providers and storage locations");
}
if (!selected.has(modelKey({ ...first }))) throw new Error("Model identity must be stable");
console.log("model identity: all checks passed");
