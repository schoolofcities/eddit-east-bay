import * as universal from '../entries/pages/_layout.js';

export const index = 0;
let component_cache;
export const component = async () => component_cache ??= (await import('../entries/fallbacks/layout.svelte.js')).default;
export { universal };
export const universal_id = "src/routes/+layout.js";
export const imports = ["_app/immutable/nodes/0.BWdzbvOt.js","_app/immutable/chunks/DB06Ae2S.js","_app/immutable/chunks/NZTpNUN0.js","_app/immutable/chunks/BC-klciW.js"];
export const stylesheets = [];
export const fonts = [];
