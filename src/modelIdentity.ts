export const modelKey = (model: { provider: string; paths: string[] }) =>
  JSON.stringify([model.provider, model.paths[0]]);
