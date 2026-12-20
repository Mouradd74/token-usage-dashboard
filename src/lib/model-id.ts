/** Gateways can add multiple prefixes. Keep the original model spelling for labels and overrides. */
export function splitModelId(model: string) {
  const prefixes = model.split('/');
  const name = prefixes.pop()!;
  return { name, prefixes };
}
