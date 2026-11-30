const stub = new URL('./astro-middleware-stub.mjs', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'astro:middleware') {
    return { url: stub, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
