export function resolve(specifier, context, nextResolve) {
  if (specifier === 'sdk') return { url: new URL('./sdk-mock.mjs', import.meta.url).href, shortCircuit: true };
  return nextResolve(specifier, context);
}
