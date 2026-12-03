// Los modelos de agy cambian de nombre cuando Google los renueva (gemini-3.8-flash-high paso a ser
// gemini-4-hydrogen-high de un dia para otro). En vez de tenerlos escritos, se leen de la cuenta con `agy models`
// y se agrupan por familia: "gemini-4-hydrogen" con sus esfuerzos low, medium, high, xhigh...
// Lo usan bichi agy (agy.mjs) y bichi work (engines.mjs), cada uno con su cuenta y su lanzador.
import { spawn } from 'node:child_process';

const LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const FRESH = 10 * 60_000; // la lista se vuelve a pedir pasado este tiempo
// Si la cuenta no contesta y nunca se pudo leer, se prueba con la ultima familia conocida.
const KNOWN = ['gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh'];

// Salida de `agy models` ("id<tab>Nombre" por linea) -> ids.
export const parseModels = (text) =>
  String(text)
    .split('\n')
    .map((line) => line.split('\t')[0].trim())
    .filter((id) => /^[a-z0-9][a-z0-9.-]{2,60}$/.test(id));

// ids -> familias en el orden de la cuenta: [{ base, efforts: {low: id, ...}, ids }].
export function families(ids) {
  const byBase = new Map();
  for (const id of ids) {
    const match = new RegExp(`^(.+)-(${LEVELS.join('|')})$`).exec(id);
    const base = match ? match[1] : id;
    const family = byBase.get(base) ?? { base, efforts: {}, ids: [] };
    if (match) family.efforts[match[2]] = id;
    family.ids.push(id);
    byBase.set(base, family);
  }
  return [...byBase.values()];
}

// El modelo de una familia para un esfuerzo: el exacto o, si no lo tiene, el nivel mas cercano.
export function modelFor(family, effort) {
  if (family.efforts[effort]) return family.efforts[effort];
  const wanted = LEVELS.indexOf(effort);
  const near = Object.keys(family.efforts).sort((a, b) => Math.abs(LEVELS.indexOf(a) - wanted) - Math.abs(LEVELS.indexOf(b) - wanted))[0];
  return near ? family.efforts[near] : family.ids[0];
}

// Principal: la primera familia gemini (las flash antes, que son las rapidas); si no hay, la primera que haya.
// Respaldo: gpt-oss si existe, si no otra familia distinta; puede no haber ninguno.
export function pick(list) {
  const main = list.find((family) => /flash/.test(family.base)) ?? list.find((family) => /gemini/.test(family.base)) ?? list[0] ?? null;
  const others = list.filter((family) => family !== main);
  const backup = others.find((family) => /gpt-oss/.test(family.base)) ?? others[0] ?? null;
  return { main, backup };
}

// Catalogo con cache: load() devuelve la salida de `agy models`. Nunca lanza; sin datos usa lo ultimo bueno.
export function catalog(load) {
  let ids = null;
  let at = 0;
  let pending = null;
  const refresh = () =>
    (pending ??= load()
      .then((text) => {
        const found = parseModels(text);
        if (found.length) {
          if (ids && found.join() !== ids.join()) console.warn(`[agy] modelos de la cuenta: ${found.join(', ')}`);
          ids = found;
        }
        at = Date.now();
      })
      .catch((error) => {
        console.warn(`[agy] no pude leer los modelos: ${String(error.message ?? error).slice(0, 200)}`);
        at = Date.now() - FRESH + 60_000; // se reintenta en un minuto
      })
      .finally(() => (pending = null)));
  const current = () => pick(families(ids ?? KNOWN));
  return {
    // La eleccion de ahora mismo, refrescando en segundo plano si toca.
    now() {
      if (Date.now() - at > FRESH) refresh();
      return current();
    },
    // Igual, pero esperando a la lista si nunca se leyo o caduco.
    async fresh() {
      if (!ids || Date.now() - at > FRESH) await refresh();
      return current();
    },
    // Tras un "modelo no reconocido": se vuelve a pedir la lista ya.
    stale() {
      at = 0;
    },
  };
}

// Ejecuta un lanzador (sudo bichi-*-run models) y devuelve su salida.
export function runList(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err = (err + chunk).slice(-500)));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err || `salida ${code}`))));
  });
}

// El error de agy cuando se le pide un modelo que ya no tiene.
export const UNKNOWN_MODEL = /not recognized as a known model|invalid model selection/i;
